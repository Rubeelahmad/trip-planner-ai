"""WhatsApp Cloud API (Meta) — sending messages and parsing/verifying the
inbound webhook. Pure I/O + parsing here; the actual "what do we say back"
logic (running the trip-planning graph) lives in
app/platform/routers/whatsapp.py, the same separation chat.py keeps
between the HTTP layer and app/agents/runner.py.
"""
import hashlib
import hmac
import functools
import logging
import re
from typing import Any

import httpx
from app.tools.http import new_client

from app.config import settings

logger = logging.getLogger("trip_planner.platform.whatsapp")

_GRAPH_BASE = "https://graph.facebook.com"


class WhatsAppSendError(Exception):
    """Wraps a failed Graph API send call — network error or a non-2xx
    response — so callers don't need to know httpx's exception types."""


def _recorded(kind: str):
    """After Meta accepts a send, record what was sent (see wa_outbox) so the agency dashboard shows exactly what the
    customer received. Every send function takes keyword arguments only, so the arguments are the record."""
    def decorate(fn):
        @functools.wraps(fn)
        async def wrapper(*args, **kw):
            wamid = await fn(*args, **kw)
            try:
                from app.platform import wa_outbox

                await wa_outbox.record_sent(kind, wamid, kw)
            except Exception:  # noqa: BLE001 — bookkeeping must never affect the send
                logger.debug("outbound record failed", exc_info=True)
            return wamid
        return wrapper
    return decorate


@_recorded("text")
async def send_text_message(*, phone_number_id: str, access_token: str, to: str, text: str) -> str | None:
    """`to` is the recipient's `wa_id` (digits only, no leading +) exactly
    as Meta sends it in the inbound webhook. Only plain text is sent —
    WhatsApp's interactive list/button messages (for rendering flight or
    hotel options as tappable choices) aren't implemented yet; see the
    fallback-to-web-link handling in routers/whatsapp.py for how a
    selection-type turn degrades to text instead."""
    url = f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{phone_number_id}/messages"
    body = {
        "messaging_product": "whatsapp",
        "to": to,
        "type": "text",
        # preview_url off by default: an agency's itinerary text can
        # legitimately mention a URL (e.g. a package link) without Meta
        # unfurling it into a distracting link-preview card.
        "text": {"body": text[:4096], "preview_url": False},
    }
    try:
        async with new_client(timeout=10.0) as client:
            resp = await client.post(
                url, json=body, headers={"Authorization": f"Bearer {access_token}"}
            )
        if resp.status_code >= 400:
            logger.error("WhatsApp send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}: {_meta_error_message(resp)}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e
    try:
        return resp.json()["messages"][0]["id"]  # the id later delivery receipts refer to
    except (ValueError, KeyError, IndexError, TypeError):
        return None


@_recorded("template")
async def send_template_message(
    *, phone_number_id: str, access_token: str, to: str, template_name: str, language_code: str = "en",
    body_params: list[str] | None = None,
) -> str | None:
    """Sends an approved message template. This is the only kind of message WhatsApp lets a
    business send to someone who hasn't written in the last 24 hours (or ever). `body_params`
    fill the template's {{1}}, {{2}}… in order. Raises WhatsAppSendError with Meta's own reason
    (unknown template, not approved, wrong parameter count…)."""
    url = f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{phone_number_id}/messages"
    template: dict = {"name": template_name, "language": {"code": language_code}}
    if body_params:
        template["components"] = [{"type": "body", "parameters": [{"type": "text", "text": p[:1000]} for p in body_params]}]
    body = {"messaging_product": "whatsapp", "to": to, "type": "template", "template": template}
    try:
        async with new_client(timeout=10.0) as client:
            resp = await client.post(url, json=body, headers={"Authorization": f"Bearer {access_token}"})
        if resp.status_code >= 400:
            logger.error("WhatsApp template send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}: {_meta_error_message(resp)}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp template send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e
    return _wamid(resp)


def _wamid(resp) -> str | None:
    """The message id Meta returns for an accepted send (receipts refer to it)."""
    try:
        return resp.json()["messages"][0]["id"]
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        return None


def parse_status_updates(payload: dict) -> list[dict]:
    """Delivery receipts from a Meta webhook body: one dict per status with the
    sent message's id ('wamid'), its status (sent|delivered|read|failed), the
    channel's phone_number_id and, for a failure, Meta's reason."""
    out: list[dict] = []
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            phone_number_id = (value.get("metadata") or {}).get("phone_number_id")
            for st in value.get("statuses", []) or []:
                if not phone_number_id or not st.get("id") or not st.get("status"):
                    continue
                errors = st.get("errors") or [{}]
                out.append({
                    "phone_number_id": phone_number_id, "wamid": st["id"], "status": st["status"],
                    "error": (errors[0].get("title") or errors[0].get("message")) if st["status"] == "failed" else None,
                })
    return out


def _meta_error_message(resp: httpx.Response) -> str:
    """Meta's own human-readable reason (e.g. "Re-engagement message"
    outside the 24h customer-service window, or an invalid/expired
    token) — surfaced to whoever's debugging a failed send (notably the
    settings-page "Send test message" button, see routers/agency.py's
    test_whatsapp_channel) instead of just a bare status code."""
    try:
        detail = resp.json().get("error", {})
        return detail.get("error_user_msg") or detail.get("message") or resp.text[:200]
    except (ValueError, AttributeError):
        return resp.text[:200]


@_recorded("buttons")
async def send_button_menu(
    *, phone_number_id: str, access_token: str, to: str, body_text: str, buttons: list[tuple[str, str]],
) -> str | None:
    """Sends a WhatsApp "reply buttons" interactive message — up to 3
    tappable options (`buttons` is a list of (id, title), title capped at
    WhatsApp's 20-character button limit by the caller). Used for the
    greeting menu on a brand-new conversation (see routers/whatsapp.py);
    the traveler's tap comes back through the webhook as an
    `interactive`-type message, parsed by parse_inbound_messages below."""
    url = f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{phone_number_id}/messages"
    body = {
        "messaging_product": "whatsapp",
        "to": to,
        "type": "interactive",
        "interactive": {
            "type": "button",
            "body": {"text": body_text},
            "action": {
                "buttons": [
                    {"type": "reply", "reply": {"id": bid, "title": title[:20]}} for bid, title in buttons
                ]
            },
        },
    }
    try:
        async with new_client(timeout=10.0) as client:
            resp = await client.post(url, json=body, headers={"Authorization": f"Bearer {access_token}"})
        if resp.status_code >= 400:
            logger.error("WhatsApp button send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp button send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e
    return _wamid(resp)


@_recorded("list")
async def send_list_menu(
    *, phone_number_id: str, access_token: str, to: str, body_text: str,
    button_label: str, rows: list[tuple[str, str, str]],
) -> str | None:
    """Sends a WhatsApp "list" interactive message — up to 10 tappable rows
    (`rows` is a list of (id, title, description); title capped at 24
    chars and description at 72, WhatsApp's own limits, enforced here by
    truncation rather than a caller-side check). Used for the greeting
    menu instead of send_button_menu when there are more than 3 options —
    WhatsApp's "reply buttons" type hard-caps at 3, so any richer menu
    needs the list format. The traveler's tap comes back through the
    webhook as a `list_reply` (see parse_inbound_messages below, which
    treats it identically to a button tap — same `kind: "button"` shape —
    so callers don't need to know which menu style produced it)."""
    url = f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{phone_number_id}/messages"
    body = {
        "messaging_product": "whatsapp",
        "to": to,
        "type": "interactive",
        "interactive": {
            "type": "list",
            "body": {"text": body_text},
            "action": {
                "button": button_label[:20],
                "sections": [
                    {
                        "rows": [
                            {"id": rid, "title": title[:24], "description": desc[:72]}
                            for rid, title, desc in rows
                        ]
                    }
                ],
            },
        },
    }
    try:
        async with new_client(timeout=10.0) as client:
            resp = await client.post(url, json=body, headers={"Authorization": f"Bearer {access_token}"})
        if resp.status_code >= 400:
            logger.error("WhatsApp list send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp list send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e
    return _wamid(resp)


async def send_read_receipt(*, phone_number_id: str, access_token: str, message_id: str, typing: bool = True) -> None:
    """Marks the customer's message as read and shows the "typing…"
    indicator, so a slow AI turn feels like someone is working on it.
    Purely cosmetic: failures are logged at debug level and never raised."""
    body: dict = {"messaging_product": "whatsapp", "status": "read", "message_id": message_id}
    if typing:
        body["typing_indicator"] = {"type": "text"}
    try:
        async with new_client(timeout=5.0) as client:
            resp = await client.post(
                f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{phone_number_id}/messages",
                json=body, headers={"Authorization": f"Bearer {access_token}"},
            )
        if resp.status_code >= 400:
            logger.debug("WhatsApp read receipt not accepted (%s): %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError:
        logger.debug("WhatsApp read receipt request failed", exc_info=True)


@_recorded("document")
async def send_document_bytes(
    *, phone_number_id: str, access_token: str, to: str, data: bytes, filename: str,
    caption: str | None = None, mime_type: str = "application/pdf",
) -> str | None:
    """Uploads a file to WhatsApp's media store and sends it as a document
    message. Works without any public URL, so the itinerary reaches the
    customer even when this server isn't reachable from the internet."""
    headers = {"Authorization": f"Bearer {access_token}"}
    base = f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{phone_number_id}"
    try:
        async with new_client(timeout=30.0) as client:
            up = await client.post(
                f"{base}/media", headers=headers,
                data={"messaging_product": "whatsapp", "type": mime_type},
                files={"file": (filename, data, mime_type)},
            )
            if up.status_code >= 400:
                logger.error("WhatsApp media upload failed (%s): %s", up.status_code, up.text[:300])
                raise WhatsAppSendError(f"WhatsApp media upload returned {up.status_code}")
            media_id = up.json().get("id")
            if not media_id:
                raise WhatsAppSendError("WhatsApp media upload returned no id")
            document: dict = {"id": media_id, "filename": filename}
            if caption:
                document["caption"] = caption[:1000]
            sent = await client.post(
                f"{base}/messages", headers=headers,
                json={"messaging_product": "whatsapp", "to": to, "type": "document", "document": document},
            )
            if sent.status_code >= 400:
                logger.error("WhatsApp document send failed (%s): %s", sent.status_code, sent.text[:300])
                raise WhatsAppSendError(f"WhatsApp API returned {sent.status_code}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp document send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e
    return _wamid(sent)


_POST_BOOKING_PROMPT = "Anything else I can help you with?"
_POST_BOOKING_BUTTONS = [("plan_new_trip", "Plan a new trip"), ("all_set", "I'm all set, thanks")]


async def send_post_booking_menu(*, phone_number_id: str, access_token: str, to: str, lang: str | None = None) -> None:
    """Sent right after a booking is confirmed — either the Stripe
    self-serve "Book now" flow (see stripe_webhook.py) or an agent marking
    a lead "booked" from the dashboard (see agency.py's update_lead).
    Deliberately *doesn't* set menu_pending or any other gate: a tap just
    becomes an ordinary "Selected: ..." message (see _display_text), which
    falls straight through to a normal AI turn — open-ended enough that the
    graph can run with "plan a new trip" or just acknowledge "I'm all set"
    without this module needing to know anything about booking state."""
    from app.platform import wa_text

    await send_button_menu(
        phone_number_id=phone_number_id, access_token=access_token, to=to,
        body_text=wa_text.localize(_POST_BOOKING_PROMPT, lang) or _POST_BOOKING_PROMPT,
        buttons=wa_text.localize_buttons(_POST_BOOKING_BUTTONS, lang),
    )


async def download_whatsapp_media(*, media_id: str, access_token: str) -> tuple[bytes, str] | None:
    """Two-step Graph API fetch: a webhook only ever hands us a media *id*
    (see parse_inbound_messages' "audio" kind), never the file itself —
    resolve that id to a short-lived signed URL + mime type, then download
    the actual bytes from that URL. Both requests need the same bearer
    token. Returns None (logged, not raised) on any failure so a flaky
    download degrades to "please try again" rather than crashing the
    webhook."""
    lookup_url = f"{_GRAPH_BASE}/{settings.whatsapp_api_version}/{media_id}"
    headers = {"Authorization": f"Bearer {access_token}"}
    try:
        async with new_client(timeout=20.0) as client:
            resp = await client.get(lookup_url, headers=headers)
            if resp.status_code >= 400:
                logger.error("WhatsApp media lookup failed (%s): %s", resp.status_code, resp.text[:500])
                return None
            info = resp.json()
            media_url = info.get("url")
            mime_type = info.get("mime_type") or "audio/ogg"
            if not media_url:
                return None
            media_resp = await client.get(media_url, headers=headers)
            if media_resp.status_code >= 400:
                logger.error("WhatsApp media download failed (%s)", media_resp.status_code)
                return None
            return media_resp.content, mime_type
    except httpx.HTTPError as e:
        logger.error("WhatsApp media fetch request failed: %s", e)
        return None


async def transcribe_voice_note(*, audio_bytes: bytes, mime_type: str, language: str | None = None) -> str | None:
    """Transcribes a WhatsApp voice note via Groq's hosted Whisper endpoint
    — reuses GROQ_API_KEY (already required for the free LLM tier) rather
    than needing a separate transcription provider/key. Returns None (not
    raises) on any failure — no key configured, a network error, or Groq
    rejecting the request — so a transcription hiccup degrades to "please
    type instead" rather than crashing the webhook."""
    if not settings.groq_api_key:
        logger.warning("Voice note received but GROQ_API_KEY is not set — cannot transcribe")
        return None
    ext = (mime_type.split("/")[-1].split(";")[0] or "ogg").strip() or "ogg"
    try:
        async with new_client(timeout=30.0) as client:
            resp = await client.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                data={"model": "whisper-large-v3-turbo", **({"language": language} if language else {})},
                files={"file": (f"voice.{ext}", audio_bytes, mime_type)},
            )
        if resp.status_code >= 400:
            logger.error("Groq transcription failed (%s): %s", resp.status_code, resp.text[:500])
            return None
        text = (resp.json().get("text") or "").strip()
        return text or None
    except httpx.HTTPError as e:
        logger.error("Groq transcription request failed: %s", e)
        return None


def verify_signature(app_secret: str, payload: bytes, signature_header: str | None) -> bool:
    """Checks Meta's `X-Hub-Signature-256` header (`sha256=<hexdigest>`)
    against an HMAC of the raw request body, keyed by the agency's Meta
    App secret. Only meaningful when the agency has provided an
    app_secret (see the column's docstring in schema.sql) — callers skip
    this check entirely rather than call it with an empty secret."""
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode(), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header.removeprefix("sha256="))


def parse_inbound_messages(payload: dict) -> list[dict]:
    """Flattens a Meta webhook POST body into one dict per inbound message:
    {phone_number_id, wa_id, kind, text, contact_name} for a typed message,
    or {..., kind: "button", button_id, button_title} for a tap on the
    greeting menu's reply buttons (see send_button_menu) OR a tap on a list
    menu's row (see send_list_menu) — both collapse to the same "button"
    shape since callers only care about which option id was picked, not
    which WhatsApp message type produced it. Meta's payload can batch
    multiple entries/changes/messages per request and also delivers
    non-message events (delivery/read receipts, which have a "statuses"
    key instead of "messages") through the same webhook — those are
    silently skipped here, not errors. A voice note collapses to
    {..., kind: "audio", audio_id} — the id of a Graph API media object,
    downloaded and transcribed by the caller (see
    routers/whatsapp.py's _transcribe_voice_note_message) rather than
    here, since that needs the channel's access token this function
    doesn't have. Other message types (image, location, ...) are still
    skipped for now rather than guessed at.
    """
    out: list[dict] = []
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            phone_number_id = (value.get("metadata") or {}).get("phone_number_id")
            if not phone_number_id:
                continue
            contacts = {c.get("wa_id"): c for c in value.get("contacts", [])}
            for msg in value.get("messages", []):
                wa_id = msg.get("from")
                if not wa_id:
                    continue
                contact_name = ((contacts.get(wa_id) or {}).get("profile") or {}).get("name")
                base = {
                    "phone_number_id": phone_number_id, "wa_id": wa_id, "contact_name": contact_name,
                    "message_id": msg.get("id"),
                }

                if msg.get("type") == "text":
                    text = (msg.get("text") or {}).get("body")
                    if not text:
                        continue
                    out.append({**base, "kind": "text", "text": text})
                elif msg.get("type") == "interactive":
                    interactive = msg.get("interactive") or {}
                    button_reply = interactive.get("button_reply") or interactive.get("list_reply")
                    if not button_reply or not button_reply.get("id"):
                        continue
                    out.append({
                        **base, "kind": "button",
                        "button_id": button_reply["id"], "button_title": button_reply.get("title") or button_reply["id"],
                    })
                elif msg.get("type") == "audio":
                    audio = msg.get("audio") or {}
                    if not audio.get("id"):
                        continue
                    out.append({**base, "kind": "audio", "audio_id": audio["id"]})
    return out


_AFFIRMATIVE_RE = re.compile(
    r"\b(yes|yeah|yep|yup|approve[d]?|confirm(?:ed)?|good|great|perfect|sounds good|looks good|ok(?:ay)?|sure|go ahead)\b",
    re.IGNORECASE,
)
_NUMBER_RE = re.compile(r"\d+")
# A traveler declining to pick a flight/hotel at all (e.g. already booked
# their own) — matched against free text; the interactive list menu's own
# "skip" row (see selection_list_rows/SKIP_ROW_ID) is handled separately
# in routers/whatsapp.py via raw_option_id, never through this regex.
_SKIP_RE = re.compile(r"\b(skip|no thanks|none|not now|i'?ll (?:sort|book|handle) (?:my own|it myself))\b", re.IGNORECASE)
SKIP_ROW_ID = "skip"
_SELECTION_LABEL_KEYWORDS = {
    "cheapest": "Cheapest", "cheap": "Cheapest", "budget": "Cheapest", "lowest": "Cheapest",
    "fastest": "Fastest", "fast": "Fastest", "quick": "Fastest", "quickest": "Fastest",
    "best": "Top rated", "top": "Top rated", "rated": "Top rated", "luxury": "Top rated", "premium": "Top rated",
}


def parse_resume_value(payload: dict[str, Any], text: str) -> dict[str, Any]:
    """Turns a traveler's free-text WhatsApp reply into the resume value the
    LangGraph interrupt is actually waiting for (see app/agents/selection.py
    and app/agents/approval.py for the exact contracts). WhatsApp has no
    tappable cards or buttons, so this best-effort-parses plain text instead:
    a leading number against the displayed (1-indexed) option list, or a
    superlative keyword ("cheapest", "fastest", ...) matched against each
    option's `labels`. A selection guess that doesn't resolve to a real
    option_id is intentionally passed through anyway — the graph's own
    retry loop (`_find_option` in selection.py) re-interrupts with an
    "error" key and the same option list rather than silently mishandling
    it, so this function doesn't need to validate its own guess."""
    kind = payload.get("type")
    text_stripped = text.strip()
    text_lower = text_stripped.lower()

    if kind in ("flight_selection", "hotel_selection"):
        if _SKIP_RE.search(text_lower):
            return {"skip": True}
        options = payload.get("options") or []
        m = _NUMBER_RE.search(text_stripped)
        if m:
            idx = int(m.group()) - 1
            if 0 <= idx < len(options):
                return {"option_id": options[idx]["option_id"]}
        for word, label in _SELECTION_LABEL_KEYWORDS.items():
            if word in text_lower:
                match = next((o for o in options if label in (o.get("labels") or [])), None)
                if match:
                    return {"option_id": match["option_id"]}
        return {"option_id": text_stripped[:40] or "?"}

    if kind == "approval":
        if _AFFIRMATIVE_RE.search(text_lower):
            return {"decision": "approve"}
        return {"decision": "revise", "feedback": text_stripped[:1000]}

    # clarify (or an untyped interrupt) — a plain free-text answer.
    return {"answer": text_stripped[:1000]}


def _flight_option_line(opt: dict[str, Any]) -> str:
    price = f"{opt.get('currency', '')} {opt.get('price', '?')}".strip()
    labels = opt.get("labels") or []
    tag = f" ({', '.join(labels)})" if labels else ""
    carrier = None
    itineraries = opt.get("itineraries") or []
    if itineraries:
        segments = itineraries[0].get("segments") or []
        if segments:
            carrier = segments[0].get("carrier")
    carrier_bit = f"{carrier} — " if carrier else ""
    return f"{carrier_bit}{price}{tag}"


def _hotel_option_line(opt: dict[str, Any]) -> str:
    name = opt.get("name", "Hotel")
    price = f"{opt.get('currency', '')} {opt.get('price', '?')}".strip()
    labels = opt.get("labels") or []
    tag = f" ({', '.join(labels)})" if labels else ""
    return f"{name} — {price}{tag}"


def selection_list_rows(payload: dict[str, Any]) -> list[tuple[str, str, str]]:
    """Builds WhatsApp list-menu rows (id, title, description) from a
    flight_selection/hotel_selection interrupt payload, for send_list_menu
    — lets the traveler tap their choice like a real WhatsApp menu instead
    of typing a number. Row id is the option's own option_id verbatim, so
    the tap comes back as an exact match (see routers/whatsapp.py's
    _run_ai_and_reply raw_option_id handling) rather than needing to
    re-parse free text."""
    kind = payload.get("type")
    rows: list[tuple[str, str, str]] = []
    for opt in payload.get("options") or []:
        option_id = opt.get("option_id")
        if option_id is None:
            continue
        from app.platform import wa_format

        title, desc = wa_format.flight_row(opt) if kind == "flight_selection" else wa_format.hotel_row(opt)
        rows.append((str(option_id), title or "Option", desc or "Option"))
    # Always offered — a traveler may want to decline this step entirely
    # (e.g. they already booked their own flight/hotel). Tapping this row
    # comes back with raw_option_id == SKIP_ROW_ID (see routers/
    # whatsapp.py's _run_ai_and_reply), translated to {"skip": True}
    # there rather than treated as a real option_id.
    domain = "flight" if kind == "flight_selection" else "hotel"
    rows.append((SKIP_ROW_ID, "Skip this step", f"I'll sort my own {domain}"))
    return rows


def _itinerary_preview(itinerary: str) -> str:
    """A one-line teaser (the intro sentence before the first `## Day`
    heading, or the first ~160 characters if that heading is missing) —
    never the full day-by-day text. Pairs with a link to the real thing
    (a PDF when one was generated, otherwise the live planner) rather than
    ever pasting the whole itinerary into a WhatsApp message."""
    if not itinerary:
        return "Your itinerary is ready!"
    head = itinerary.strip().split("\n## ", 1)[0].strip()
    return (head[:160].rstrip() + "…") if len(head) > 160 else (head or "Your itinerary is ready!")


def format_interrupt_message(payload: dict[str, Any], continue_url: str | None = None) -> str:
    """Renders a LangGraph interrupt as WhatsApp-native plain text — the
    same information the web widget shows as tappable flight/hotel cards or
    approve/reject buttons, degraded to a numbered list or a yes/no prompt.
    Used both when an interrupt is freshly reached and when the graph
    re-interrupts after an unparseable resume (payload then carries an
    "error" key, prefixed onto the message)."""
    kind = payload.get("type")
    lines: list[str] = []
    if payload.get("error"):
        lines.append(str(payload["error"]))

    if kind in ("flight_selection", "hotel_selection"):
        line_fn = _flight_option_line if kind == "flight_selection" else _hotel_option_line
        lines.append(str(payload.get("question") or "Please choose one:"))
        for opt in payload.get("options") or []:
            try:
                number = int(opt["option_id"]) + 1
            except (KeyError, ValueError, TypeError):
                continue
            lines.append(f"{number}. {line_fn(opt)}")
        lines.append("\nReply with the number of your choice, or “skip” if you'd rather sort this yourself.")
        return "\n".join(lines)

    if kind == "approval":
        # Never paste the full day-by-day plan into a WhatsApp message —
        # a short preview plus a link to the real thing (ideally the PDF
        # from _build_approval_reply, but this is also the fallback when
        # that fails, so the link may be the live planner instead).
        lines.append(_itinerary_preview(str(payload.get("itinerary") or "")))
        if continue_url:
            lines.append(f"\nView your full day-by-day plan: {continue_url}")
        lines.append("\nReply “yes” to confirm, or tell me what you'd like to change.")
        return "\n".join(lines)

    if payload.get("question"):
        lines.append(str(payload["question"]))
        return "\n".join(lines)

    return "I need a bit more information to continue — could you tell me more?"


_AGENT_KEYWORDS_RE = re.compile(r"\b(agent|human|person|talk to (?:an?|the) agent|call me)\b", re.IGNORECASE)
_BOOK_KEYWORDS_RE = re.compile(r"\b(book|pay|purchase|confirm|checkout|proceed)\b", re.IGNORECASE)

BOOKING_OFFER_TEXT = (
    "\n\nReady to lock this in? Reply “book” to pay securely by card, "
    "or “agent” to have one of our travel agents complete your booking with you."
)


_CHANGE_FLIGHT_RE = re.compile(r"\b(flight|flights|fly|airfare|airline)\b.*\b(change|different|another|swap|other)\b|\b(change|different|another|swap|other)\b.*\b(flight|flights|fly|airfare|airline)\b", re.IGNORECASE)
_CHANGE_HOTEL_RE = re.compile(r"\b(hotel|hotels|stay|room|resort)\b.*\b(change|different|another|swap|other)\b|\b(change|different|another|swap|other)\b.*\b(hotel|hotels|stay|room|resort)\b", re.IGNORECASE)
_NOT_INTERESTED_RE = re.compile(r"\b(not interested|no thanks|no thank you|not now|maybe later|another time|never ?mind)\b", re.IGNORECASE)
_NEW_TRIP_RE = re.compile(r"\b(plan|start|book)\b.{0,15}\b(another|a new|new|different|fresh)\b.{0,10}\btrip\b|\banother trip\b|\bnew trip\b", re.IGNORECASE)
_CHANGE_DATES_RE = re.compile(r"\b(change|different|another|new|switch|move|shift)\b.{0,20}\bdates?\b|\bdates?\b.{0,15}\b(change|different)\b", re.IGNORECASE)
_CHANGE_DESTINATION_RE = re.compile(r"\b(change|different|another|new|switch)\b.{0,20}\b(destination|city|cities|place|country|location)\b|\bsomewhere else\b", re.IGNORECASE)
_CUSTOM_PROPOSAL_RE = re.compile(r"\b(custom|agent|human|person|bespoke|tailor)\b", re.IGNORECASE)
_CONFIRM_RE = re.compile(r"\b(confirm|yes|approve|approved|good|great|perfect|looks good|sounds good|proceed|ok(?:ay)?)\b", re.IGNORECASE)


def parse_itinerary_review_choice(text: str) -> str | None:
    """Reads a traveler's reply to the post-itinerary review menu (see
    routers/whatsapp._build_approval_reply): "1"/"confirm this trip",
    "2"/"change flight", "3"/"change hotel", "4"/"custom proposal". Returns
    None when nothing matches — the caller then treats the raw text as
    free-form revise feedback instead of forcing a choice that wasn't made."""
    lower = text.strip().lower()
    # The newer menu rows first: their titles must not be caught by the broader patterns below.
    if _NOT_INTERESTED_RE.search(lower):
        return "not_interested"
    if _NEW_TRIP_RE.search(lower):
        return "new_trip"
    if _CHANGE_DATES_RE.search(lower):
        return "change_dates"
    if _CHANGE_DESTINATION_RE.search(lower):
        return "change_destination"
    if lower == "1" or _CONFIRM_RE.search(lower):
        return "confirm"
    if lower == "2" or _CHANGE_FLIGHT_RE.search(lower):
        return "change_flight"
    if lower == "3" or _CHANGE_HOTEL_RE.search(lower):
        return "change_hotel"
    if lower == "4" or _CUSTOM_PROPOSAL_RE.search(lower):
        return "custom"
    return None


def parse_booking_choice(text: str) -> str | None:
    """Reads a traveler's reply to the post-itinerary booking offer.
    Returns "book", "agent", or None if the reply doesn't match either —
    the caller then clears the offer and treats the message as an ordinary
    follow-up (e.g. "can you change the hotel?") instead of forcing a
    choice that wasn't actually made."""
    lower = text.strip().lower()
    if lower in ("1", "book now"):
        return "book"
    if lower in ("2",):
        return "agent"
    if _AGENT_KEYWORDS_RE.search(lower):
        return "agent"
    if _BOOK_KEYWORDS_RE.search(lower):
        return "book"
    return None


# A deliberate, unambiguous sign-off — not just "thanks" on its own (too
# common mid-conversation, e.g. "thanks, what about hotels?") but a short
# message that's ONLY a sign-off, nothing else being asked. Kept
# conservative on purpose: a false positive interrupts someone mid-task
# with "how was your experience", which is worse than occasionally missing
# a real goodbye and just letting the conversation go idle instead.
_CLOSING_RE = re.compile(
    r"^\s*(?:(?:thanks?( you)?|thank you( so much)?|that'?s all( for now)?|nothing else|"
    r"i'?m (good|all set|all done)|all set|bye|goodbye|see ya|cheers)[,.!\s]*)+$",
    re.IGNORECASE,
)

FEEDBACK_PROMPT = (
    "Before you go — on a scale of 1-5, how was your experience with us today? "
    "Just reply with a number (feel free to add a comment too)!"
)
FEEDBACK_THANKS = "Thanks so much for the feedback — it really helps us improve! 🙏"

_FEEDBACK_RATING_RE = re.compile(r"\b([1-5])\b")


def is_closing_message(text: str) -> bool:
    return bool(_CLOSING_RE.match(text.strip()))


def parse_feedback_reply(text: str) -> tuple[int | None, str]:
    """Reads a traveler's reply to FEEDBACK_PROMPT: a leading/standalone
    1-5 rating, plus whatever's left over as a free-text comment. Neither
    is required — "5" alone, "meh, hotel pick was off" alone, or both
    together ("4, great service but slow replies") all store something
    rather than being dropped for not matching a strict format."""
    match = _FEEDBACK_RATING_RE.search(text)
    rating = int(match.group(1)) if match else None
    comment = (text[: match.start()] + text[match.end() :]).strip(" ,.!-") if match else text.strip()
    return rating, comment[:1000]


def reply_text_from_turn_result(result: dict[str, Any], continue_url: str | None) -> str:
    """WhatsApp only gets plain text — no flight/hotel selection cards, no
    approve/reject buttons, so any interrupt is rendered as a numbered list
    or yes/no prompt via format_interrupt_message instead of handing off to
    the full web app."""
    if result.get("status") == "interrupted":
        return format_interrupt_message(result.get("interrupt") or {}, continue_url)
    reply = result.get("reply") or "Something went wrong — please try again."
    if len(reply) > 600:
        # No link at all when the site isn't publicly reachable: a localhost
        # address opens the customer's own phone, not our website.
        return _itinerary_preview(reply) + (f"\n\nView the full details here: {continue_url}" if continue_url else "")
    return reply
