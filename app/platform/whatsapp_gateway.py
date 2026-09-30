"""WhatsApp Cloud API (Meta) — sending messages and parsing/verifying the
inbound webhook. Pure I/O + parsing here; the actual "what do we say back"
logic (running the trip-planning graph) lives in
app/platform/routers/whatsapp.py, the same separation chat.py keeps
between the HTTP layer and app/agents/runner.py.
"""
import hashlib
import hmac
import logging
import re
from typing import Any

import httpx

from app.config import settings

logger = logging.getLogger("trip_planner.platform.whatsapp")

_GRAPH_BASE = "https://graph.facebook.com"


class WhatsAppSendError(Exception):
    """Wraps a failed Graph API send call — network error or a non-2xx
    response — so callers don't need to know httpx's exception types."""


async def send_text_message(*, phone_number_id: str, access_token: str, to: str, text: str) -> None:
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
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                url, json=body, headers={"Authorization": f"Bearer {access_token}"}
            )
        if resp.status_code >= 400:
            logger.error("WhatsApp send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e


async def send_button_menu(
    *, phone_number_id: str, access_token: str, to: str, body_text: str, buttons: list[tuple[str, str]],
) -> None:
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
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=body, headers={"Authorization": f"Bearer {access_token}"})
        if resp.status_code >= 400:
            logger.error("WhatsApp button send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp button send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e


async def send_list_menu(
    *, phone_number_id: str, access_token: str, to: str, body_text: str,
    button_label: str, rows: list[tuple[str, str, str]],
) -> None:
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
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=body, headers={"Authorization": f"Bearer {access_token}"})
        if resp.status_code >= 400:
            logger.error("WhatsApp list send failed (%s): %s", resp.status_code, resp.text[:500])
            raise WhatsAppSendError(f"WhatsApp API returned {resp.status_code}")
    except httpx.HTTPError as e:
        logger.error("WhatsApp list send request failed: %s", e)
        raise WhatsAppSendError(str(e)) from e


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
    silently skipped here, not errors. Other message types (image,
    location, ...) are skipped for now rather than guessed at.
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
                base = {"phone_number_id": phone_number_id, "wa_id": wa_id, "contact_name": contact_name}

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
    return out


_AFFIRMATIVE_RE = re.compile(
    r"\b(yes|yeah|yep|yup|approve[d]?|confirm(?:ed)?|good|great|perfect|sounds good|looks good|ok(?:ay)?|sure|go ahead)\b",
    re.IGNORECASE,
)
_NUMBER_RE = re.compile(r"\d+")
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


def format_interrupt_message(payload: dict[str, Any]) -> str:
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
        lines.append("\nReply with the number of your choice.")
        return "\n".join(lines)

    if kind == "approval":
        itinerary = str(payload.get("itinerary") or "Your itinerary is ready.")
        lines.append(itinerary[:3000])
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
_CUSTOM_PROPOSAL_RE = re.compile(r"\b(custom|agent|human|person|bespoke|tailor)\b", re.IGNORECASE)
_CONFIRM_RE = re.compile(r"\b(confirm|yes|approve|approved|good|great|perfect|looks good|sounds good|proceed|ok(?:ay)?)\b", re.IGNORECASE)


def parse_itinerary_review_choice(text: str) -> str | None:
    """Reads a traveler's reply to the post-itinerary review menu (see
    routers/whatsapp._build_approval_reply): "1"/"confirm this trip",
    "2"/"change flight", "3"/"change hotel", "4"/"custom proposal". Returns
    None when nothing matches — the caller then treats the raw text as
    free-form revise feedback instead of forcing a choice that wasn't made."""
    lower = text.strip().lower()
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


def reply_text_from_turn_result(result: dict[str, Any], continue_url: str) -> str:
    """WhatsApp only gets plain text — no flight/hotel selection cards, no
    approve/reject buttons, so any interrupt is rendered as a numbered list
    or yes/no prompt via format_interrupt_message instead of handing off to
    the full web app."""
    if result.get("status") == "interrupted":
        return format_interrupt_message(result.get("interrupt") or {})
    reply = result.get("reply") or "Something went wrong — please try again."
    if len(reply) > 3500:
        return (
            reply[:1500].rstrip()
            + f"\n\n… your full itinerary is easier to read in the full planner: {continue_url}"
        )
    return reply
