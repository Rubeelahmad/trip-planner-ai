"""WhatsApp Cloud API webhook — the public endpoint every connected
agency's Meta App is configured to call. Turns an inbound WhatsApp text
message into the same LangGraph turn the web widget runs (see
app/agents/runner.run_turn) and replies over WhatsApp with the result.

Entirely inert until an admin sets WHATSAPP_WEBHOOK_VERIFY_TOKEN and
WHATSAPP_TOKEN_ENCRYPTION_KEY (settings.whatsapp_webhook_enabled /
whatsapp_encryption_configured) — same "blank = disabled" convention as
Stripe elsewhere in this app.
"""
import json
import logging
import re

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response

from app.agents.graph import get_graph
from app.agents.runner import run_turn
from app.config import settings
from app.db import repository
from app.platform import crypto, proposal_pdf, repo, storage, stripe_gateway, ws_manager
from app.platform.whatsapp_gateway import (
    BOOKING_OFFER_TEXT,
    WhatsAppSendError,
    parse_booking_choice,
    parse_inbound_messages,
    parse_itinerary_review_choice,
    parse_resume_value,
    reply_text_from_turn_result,
    send_list_menu,
    send_text_message,
    verify_signature,
)

logger = logging.getLogger("trip_planner.platform.whatsapp")

router = APIRouter(prefix="/api/whatsapp", tags=["whatsapp"])

# The greeting menu on a brand-new conversation, and what each option
# steers the AI graph toward once tapped — the graph itself still decides
# how to actually plan the trip; this only sets its initial focus. "Plan a
# trip" needs no steering hint since a traveler's first message is already
# a trip-planning request. A WhatsApp "list" message (not "reply buttons",
# which hard-cap at 3) so there's room for more than 3 options here.
_MENU_GREETING = "I can help you plan your next trip! Choose an option below, or just tell me more about your trip."
_MENU_BUTTON_LABEL = "See options"
_MENU_ROWS = [
    ("plan_ai", "Plan a trip", "Flights, hotels and a full day-by-day itinerary"),
    ("search_flights", "Book flights", "Search and compare flight options"),
    ("search_hotels", "Book hotels", "Search and compare hotel options"),
    ("talk_to_agent", "Talk to an agent", "Skip the AI and chat with our team directly"),
]
_BUTTON_STEERING = {
    "search_hotels": "Please focus on searching hotels for this trip.",
    "search_flights": "Please focus on searching flights for this trip.",
}


@router.get("/webhook")
async def verify_webhook(
    hub_mode: str = Query(default="", alias="hub.mode"),
    hub_verify_token: str = Query(default="", alias="hub.verify_token"),
    hub_challenge: str = Query(default="", alias="hub.challenge"),
):
    """Meta calls this once when an agency's Meta App is pointed at this
    URL — echo back hub.challenge if hub.verify_token matches, or the
    subscription is refused. One shared token for every agency (it proves
    "this callback belongs to Plan To Travel," not a per-tenant secret —
    per-agency identity is resolved later, per message, by phone_number_id)."""
    if not settings.whatsapp_webhook_enabled:
        raise HTTPException(status_code=404, detail="Not found")
    if hub_mode != "subscribe" or hub_verify_token != settings.whatsapp_webhook_verify_token:
        raise HTTPException(status_code=403, detail="Verification token mismatch")
    return Response(content=hub_challenge, media_type="text/plain")


def _display_text(msg: dict) -> str:
    if msg["kind"] == "button":
        return f"Selected: {msg['button_title']}"
    return msg["text"].strip()[:4000]


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


async def _handle_message(msg: dict) -> None:
    channel = await repo.get_whatsapp_channel_by_phone_number_id(msg["phone_number_id"])
    if channel is None:
        logger.info("WhatsApp message for unrecognized/inactive phone_number_id=%s ignored", msg["phone_number_id"])
        return

    try:
        await _handle_message_for_channel(msg, channel)
    finally:
        # Broadcast unconditionally, whichever branch below actually ran
        # (new conversation, human-takeover, AI turn, ...) — every one of
        # them ends with at least one new message in the thread, which is
        # all the dashboard needs to know to refetch. Best-effort: a
        # dropped/failed push just means the agency sees it on next
        # refresh instead of instantly, same as before this existed.
        try:
            await ws_manager.manager.broadcast(
                channel["agency_id"], {"type": "whatsapp_message", "wa_id": msg["wa_id"]},
            )
        except Exception:  # noqa: BLE001
            logger.exception("failed to broadcast whatsapp_message event")


async def _handle_message_for_channel(msg: dict, channel: dict) -> None:
    agency_id = channel["agency_id"]
    wa_id = msg["wa_id"]
    visitor_id = f"wa-{wa_id}"
    display_text = _display_text(msg)

    conversation = await repo.get_whatsapp_conversation(agency_id, wa_id)
    if conversation is None:
        thread = await repository.create_thread(
            f"WhatsApp — {msg['contact_name'] or wa_id}", agency_id=agency_id, visitor_id=visitor_id,
        )
        lead = await repository.upsert_lead(
            msg["contact_name"] or wa_id, "", wa_id, agency_id=agency_id, source="whatsapp",
            note=f"First WhatsApp message: {display_text[:500]}",
        )
        try:
            # lead_id in the metadata is what the Visitors/Leads pages use
            # to identify who this browser/number actually is (see
            # analytics.list_visitors/get_visitor) — without it, a
            # WhatsApp conversation shows up as a permanently "Anonymous"
            # visitor even though the lead itself has a real name and phone.
            await repo.record_event(
                "session_started", agency_id=agency_id, thread_id=thread["id"], visitor_id=visitor_id,
                metadata={"lead_id": lead["id"]},
            )
        except Exception:  # noqa: BLE001 — analytics must not block the conversation
            logger.exception("failed to record session_started for whatsapp thread")
        conversation = await repo.create_whatsapp_conversation(
            agency_id, wa_id, thread["id"], lead["id"], msg["contact_name"], menu_pending=True,
        )
        # Keep their first message in the transcript, but don't run the AI
        # on it yet — greet with the menu first and let a button tap (or
        # them just typing again) decide how to proceed, handled below the
        # next time this conversation's branch runs.
        await repository.add_message(thread["id"], "user", display_text)
        await _send_reply_via_channel(channel, wa_id, kind="menu")
        return
    else:
        await repo.touch_whatsapp_conversation(conversation["id"])

    if conversation["human_takeover"]:
        # An agency has already stepped in on this conversation (see
        # agency.py's whatsapp reply endpoint) — record the traveler's
        # message so it shows up in the dashboard, but don't let the AI
        # answer over the top of a human agent who's already engaged.
        await repository.add_message(conversation["thread_id"], "user", display_text)
        return

    if conversation["awaiting_email"]:
        await _resolve_email_gate(conversation, channel, agency_id, wa_id, visitor_id, display_text)
        return

    if conversation["itinerary_review_pending"]:
        await _resolve_itinerary_review(conversation, channel, agency_id, wa_id, visitor_id, display_text)
        return

    if conversation["booking_offer_pending"]:
        await _resolve_booking_offer(conversation, channel, agency_id, wa_id, visitor_id, display_text)
        return

    message_for_ai = display_text
    if conversation["menu_pending"]:
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], False)
        if msg["kind"] == "button":
            if msg["button_id"] == "talk_to_agent":
                await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
                await _send_reply_via_channel(
                    channel, wa_id, kind="text",
                    text="Sure thing — one of our travel agents will be with you shortly.",
                )
                return
            # The graph hasn't run yet for this thread — recover the
            # traveler's original first message (already in the transcript,
            # see above) and steer it with what they tapped. A little
            # duplication in the visible transcript (the original message,
            # then this combined one) is an acceptable trade-off for not
            # losing the trip details they already typed.
            history = await repository.list_messages(conversation["thread_id"])
            first_user_text = next((m["content"] for m in history if m["role"] == "user"), display_text)
            steer = _BUTTON_STEERING.get(msg["button_id"])
            message_for_ai = f"{first_user_text}\n\n({steer})" if steer else first_user_text
        # else: they typed instead of tapping a button — just proceed with
        # what they typed, same as any other message.

    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"]) if conversation["lead_id"] else None
    if lead is not None and not lead.get("email"):
        # Ask once, before the graph runs — same moment we already have
        # their name and phone from WhatsApp itself. Skippable: whatever
        # they reply with next either looks like an email (saved) or
        # doesn't (treated as "no thanks," and message_for_ai proceeds).
        await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=True, pending_message=message_for_ai)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="Before I get started — what's your email? I'll send your itinerary there too (reply \"skip\" to continue without it).",
        )
        return

    await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, message_for_ai)


async def _resolve_email_gate(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, reply_text: str) -> None:
    pending_message = conversation["pending_ai_message"] or reply_text
    email_candidate = reply_text.strip()
    if _EMAIL_RE.match(email_candidate) and len(email_candidate) <= 254 and conversation["lead_id"]:
        await repo.set_lead_email(agency_id, conversation["lead_id"], email_candidate.lower())
    # Whether they gave a real email or just replied with something else
    # (including "skip") — either way, move on to what they actually asked
    # for; we only ask once, never block on a bad answer.
    await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=False, pending_message=None)
    await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, pending_message)


async def _run_ai_and_reply(
    conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str,
    message: str | None = None, *, resume_value: dict | None = None,
) -> None:
    thread_id = str(conversation["thread_id"])
    try:
        if resume_value is None:
            # The graph may already be paused on a flight/hotel-selection,
            # approval or clarify interrupt from a previous WhatsApp turn —
            # in that case the traveler's free text is their ANSWER to that
            # pending question, not a new top-level message, and must go
            # back in as a Command(resume=...) or the graph never actually
            # advances (see parse_resume_value's docstring for the resume
            # contracts). A caller that already knows the exact resume
            # decision (see _resolve_itinerary_review) passes resume_value
            # directly instead, skipping this auto-detection.
            graph = get_graph()
            snapshot = await graph.aget_state({"configurable": {"thread_id": thread_id}})
            pending_interrupt = snapshot.interrupts[0].value if snapshot.interrupts else None
            if pending_interrupt is not None:
                resume_value = parse_resume_value(pending_interrupt, message or "")

        if resume_value is not None:
            result = await run_turn(thread_id, resume_value=resume_value, agency_id=agency_id, visitor_id=visitor_id)
        else:
            result = await run_turn(thread_id, message=message, agency_id=agency_id, visitor_id=visitor_id)
    except Exception:  # noqa: BLE001 — never let a graph failure crash the webhook
        logger.exception("WhatsApp turn failed for agency_id=%s wa_id=%s", agency_id, wa_id)
        result = {"status": "completed", "reply": "Something went wrong — please try again in a moment."}

    if conversation["lead_id"]:
        # A WhatsApp lead already exists before the graph ever runs (see
        # _handle_message_for_channel), unlike the web widget where a lead
        # is only created at PDF-download time and immediately linked via
        # link_lead_to_search — so trip_searches created over WhatsApp
        # never got their lead_id set at all. That's what left "Plans"
        # empty and "Generate proposals" failing on the agency dashboard
        # for a WhatsApp lead with real, completed itineraries. Reading
        # trip_search_id straight from graph state (not the result event,
        # which only carries it on a "completed" turn) covers every status.
        try:
            graph = get_graph()
            snapshot = await graph.aget_state({"configurable": {"thread_id": thread_id}})
            search_id = (snapshot.values or {}).get("trip_search_id")
            if search_id is not None:
                await repository.link_lead_to_search(search_id, conversation["lead_id"])
        except Exception:  # noqa: BLE001 — never let this best-effort linkage break the reply
            logger.exception("failed to link trip_search to lead_id=%s", conversation["lead_id"])

    agency = await repo.get_agency(agency_id)
    continue_url = f"{settings.frontend_base_url.rstrip('/')}/?agency={agency['public_key']}" if agency else settings.frontend_base_url

    # The approval interrupt is the one type that never gets its generic
    # text rendering — the itinerary is turned into a PDF link + a review
    # menu instead of dumping the whole day-by-day plan as a WhatsApp
    # message (see _build_approval_reply).
    if result.get("status") == "interrupted" and (result.get("interrupt") or {}).get("type") == "approval":
        try:
            reply = await _build_approval_reply(conversation, agency, result["interrupt"])
            await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], True)
        except Exception:  # noqa: BLE001 — a PDF/upload failure must still let the traveler see *something*
            logger.exception("failed to build approval PDF for agency_id=%s wa_id=%s", agency_id, wa_id)
            reply = reply_text_from_turn_result(result, continue_url)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=reply)
        return

    reply = reply_text_from_turn_result(result, continue_url)

    # A "completed" (non-interrupted) turn with both a selected flight and
    # hotel only happens right after the traveler approves the itinerary
    # (see approval.py) — the itinerary was already sent as a PDF link at
    # the approval step above, so this confirmation is short on purpose
    # rather than re-dumping the same day-by-day plan as text again.
    data = result.get("data") or {}
    if (
        result.get("status") == "completed" and data.get("selected_flight") and data.get("selected_hotel")
        and conversation["lead_id"]
    ):
        lead = await repo.get_agency_lead(agency_id, conversation["lead_id"])
        if lead is not None and lead.get("status") != "booked":
            destination = (result.get("trip_request") or {}).get("destination") or "your trip"
            reply = f"Your trip to {destination} is confirmed!" + BOOKING_OFFER_TEXT
            await repo.set_whatsapp_conversation_booking_offer(conversation["id"], True)

    await _send_reply_via_channel(channel, wa_id, kind="text", text=reply)


async def _build_approval_reply(conversation: dict, agency: dict | None, payload: dict) -> str:
    """Renders the approval-stage itinerary as a PDF (same template as an
    agency-sent proposal — see proposal_pdf.py) and returns a short
    WhatsApp message with the link plus a review menu, instead of the
    itinerary's full Markdown text. `agency` may be None (e.g. a channel
    somehow left without its owning agency) — falls back to generic
    branding rather than failing the whole reply."""
    trip = payload.get("trip_request") or {}
    data = payload.get("data") or {}
    flight = data.get("selected_flight")
    hotel = data.get("selected_hotel")
    flight_price = float((flight or {}).get("price") or 0)
    hotel_price = float((hotel or {}).get("price") or 0)
    currency = (flight or {}).get("currency") or (hotel or {}).get("currency") or "USD"
    destination = trip.get("destination") or "your trip"

    proposal = {
        "label": "Trip", "title": f"Your trip to {destination}", "pitch": "",
        "total_price": flight_price + hotel_price, "currency": currency,
        "flight": flight, "hotel": hotel, "itinerary_text": payload.get("itinerary") or "",
    }
    agency_row = agency or {"name": "Your Travel Agency"}
    logo_bytes = await storage.fetch_bytes(agency_row.get("logo_url")) if agency else None
    pdf_bytes = proposal_pdf.build_proposal_pdf(
        agency=agency_row, destination=destination, proposal=proposal, logo_bytes=logo_bytes,
    )
    url = storage.save_bytes(
        pdf_bytes, content_type="application/pdf",
        category=f"itinerary-wa-{conversation['lead_id'] or conversation['id']}", filename_hint="itinerary.pdf",
    )
    return (
        f"Your itinerary is ready! View your flight, hotel and full day-by-day plan here:\n{url}\n\n"
        "1. Confirm this trip\n2. Change flight\n3. Change hotel\n4. Request a custom proposal\n\n"
        "Reply with a number, or tell me what you'd like to change."
    )


async def _resolve_itinerary_review(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, reply_text: str) -> None:
    choice = parse_itinerary_review_choice(reply_text)
    await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], False)

    if choice == "custom":
        await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="Of course — one of our travel agents will put together a custom proposal and be with you shortly.",
        )
        return

    resume_value = {
        "confirm": {"decision": "approve"},
        "change_flight": {"decision": "revise", "feedback": "I'd like to see a different flight option."},
        "change_hotel": {"decision": "revise", "feedback": "I'd like to see a different hotel option."},
    }.get(choice)
    if resume_value is None:
        # Unrecognized reply — treat their own words as revise feedback
        # rather than forcing them to pick from the menu.
        resume_value = {"decision": "revise", "feedback": reply_text.strip()[:1000]}

    await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, resume_value=resume_value)


async def _resolve_booking_offer(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, reply_text: str) -> None:
    choice = parse_booking_choice(reply_text)
    await repo.set_whatsapp_conversation_booking_offer(conversation["id"], False)

    if choice is None:
        # Not a clear yes/no to the offer — treat it as an ordinary
        # follow-up turn instead of forcing a choice that wasn't made.
        await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, reply_text)
        return

    if choice == "agent" or not settings.stripe_enabled or not conversation["lead_id"]:
        await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="Perfect — one of our travel agents will reach out shortly to complete your booking and take payment.",
        )
        return

    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"])
    graph = get_graph()
    snapshot = await graph.aget_state({"configurable": {"thread_id": str(conversation["thread_id"])}})
    values = snapshot.values or {}
    flight = values.get("selected_flight") or {}
    hotel = values.get("selected_hotel") or {}
    total = float(flight.get("price") or 0) + float(hotel.get("price") or 0)
    currency = flight.get("currency") or hotel.get("currency") or "USD"

    if lead is None or total <= 0:
        await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I couldn't work out a final price for this trip — let me connect you with an agent instead.",
        )
        return

    agency = await repo.get_agency(agency_id)
    destination = (values.get("trip_request") or {}).get("destination") or "your trip"
    try:
        url = await stripe_gateway.create_lead_booking_checkout_session(
            lead, agency, amount_cents=round(total * 100), currency=currency,
            description=f"Trip to {destination}",
        )
    except stripe_gateway.StripeGatewayError:
        logger.exception("failed to create booking checkout session for lead_id=%s", conversation["lead_id"])
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="Sorry, something went wrong starting checkout — please try again in a moment.",
        )
        return

    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text=f"Great! Complete your payment here to confirm your trip: {url}",
    )


async def _send_reply_via_channel(channel: dict, wa_id: str, *, kind: str, text: str | None = None) -> None:
    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        if kind == "menu":
            await send_list_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=_MENU_GREETING, button_label=_MENU_BUTTON_LABEL, rows=_MENU_ROWS,
            )
        else:
            await send_text_message(phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id, text=text or "")
    except (WhatsAppSendError, ValueError):
        logger.exception("failed to send WhatsApp %s to agency_id=%s wa_id=%s", kind, channel["agency_id"], wa_id)


@router.post("/webhook")
async def receive_webhook(request: Request, x_hub_signature_256: str | None = Header(default=None)):
    if not settings.whatsapp_webhook_enabled:
        raise HTTPException(status_code=404, detail="Not found")

    raw_body = await request.body()
    try:
        payload = json.loads(raw_body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        # A malformed body should never reach here from Meta itself (its
        # payloads are always valid UTF-8 JSON) — this guards against a
        # forged/corrupt request still returning 200 rather than a raw 500,
        # so Meta doesn't retry-storm a request that will never parse.
        logger.warning("WhatsApp webhook received a body that isn't valid JSON — ignored")
        return {"status": "ok"}
    messages = parse_inbound_messages(payload)
    if not messages:
        # Delivery/read/failed status updates and other event types Meta
        # sends through this same webhook arrive here — not acted on (no
        # lead/thread is tied to a status update), but logged in full so a
        # "why didn't my message arrive" question can be answered from
        # this app's own logs instead of guessing.
        logger.info("WhatsApp webhook received a non-message event: %s", json.dumps(payload)[:2000])

    for msg in messages:
        channel = await repo.get_whatsapp_channel_by_phone_number_id(msg["phone_number_id"])
        if channel is None:
            continue
        if channel["app_secret_encrypted"]:
            app_secret = crypto.decrypt_secret(channel["app_secret_encrypted"])
            if not verify_signature(app_secret, raw_body, x_hub_signature_256):
                logger.warning("WhatsApp signature mismatch for phone_number_id=%s — message dropped", msg["phone_number_id"])
                continue
        # One at a time, not gathered concurrently: astream_turn already
        # serializes per thread_id via its own lock, and a webhook batch is
        # small (Meta typically sends one message per POST) — no need for
        # the added complexity of a task group here.
        await _handle_message(msg)

    # Meta only cares about 2xx vs. not — it retries on anything else,
    # which would re-run an already-handled message. Always 200 once
    # parsing itself succeeded; per-message failures are logged, not
    # surfaced as a webhook-level error.
    return {"status": "ok"}
