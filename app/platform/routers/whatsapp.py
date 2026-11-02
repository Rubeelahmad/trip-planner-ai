"""WhatsApp Cloud API webhook — the public endpoint every connected
agency's Meta App is configured to call. Turns an inbound WhatsApp text
message into the same LangGraph turn the web widget runs (see
app/agents/runner.run_turn) and replies over WhatsApp with the result.

Entirely inert until an admin sets WHATSAPP_WEBHOOK_VERIFY_TOKEN and
WHATSAPP_TOKEN_ENCRYPTION_KEY (settings.whatsapp_webhook_enabled /
whatsapp_encryption_configured) — same "blank = disabled" convention as
Stripe elsewhere in this app.
"""
import asyncio
import hmac
import json
import logging
import re

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response

from app.agents.graph import get_graph
from app.agents.runner import run_turn
from app.config import settings
from app.db import repository
from app.agents.errors import describe
from app.platform import booking_records, intent_router, lifecycle, wa_booking, wa_text
from app.platform.deps import service_paused
import dataclasses
import json
from datetime import datetime, timedelta, timezone

from app.platform.booking_pricing import quote_for_agency
from app.platform.payment_guards import booking_attempts, validated_amount_cents
from app.tools import flights as flights_tool
from app.tools import hotels as hotels_tool
from app.agents.graph import reset_thread_state, restore_trip_state
from app.agents.selection import flight_offers_from_result, hotel_offers_from_result
from app.platform import cache, crypto, payments, ratelimit, notifications, proposal_pdf, proposals, repo, storage, wa_format, ws_manager
from app.platform.whatsapp_gateway import (
    send_read_receipt,
    send_document_bytes as _raw_send_document_bytes,
    FEEDBACK_PROMPT,
    FEEDBACK_THANKS,
    SKIP_ROW_ID,
    WhatsAppSendError,
    download_whatsapp_media,
    format_interrupt_message,
    is_closing_message,
    parse_booking_choice,
    parse_feedback_reply,
    parse_inbound_messages,
    parse_itinerary_review_choice,
    parse_resume_value,
    parse_status_updates,
    reply_text_from_turn_result,
    selection_list_rows,
    send_button_menu as _raw_send_button_menu,
    send_list_menu as _raw_send_list_menu,
    send_text_message as _raw_send_text_message,
    transcribe_voice_note,
    verify_signature,
)

logger = logging.getLogger("trip_planner.platform.whatsapp")


# Every outbound message passes through these wrappers, which localise it into
# the customer's language (wa_text) — the rest of this module writes English.
async def _log_outbound(wamid: str | None, kw: dict) -> None:
    """Remember what we sent so Meta's delivered/read receipts can be matched to it
    (best-effort: a logging failure must never stop or repeat a customer message)."""
    if not wamid:
        return
    try:
        await repo.record_whatsapp_outbound(wamid, str(kw.get("phone_number_id")), str(kw.get("to")))
    except Exception:  # noqa: BLE001
        logger.warning("could not log an outbound WhatsApp message", exc_info=True)


async def send_text_message(*, text: str, **kw):
    wamid = await _raw_send_text_message(text=wa_text.localize(text) or text, **kw)
    await _log_outbound(wamid, kw)
    return wamid


async def send_list_menu(*, body_text: str, button_label: str, rows, **kw):
    wamid = await _raw_send_list_menu(
        body_text=wa_text.localize(body_text) or body_text,
        button_label=(wa_text.localize(button_label) or button_label)[:20],
        rows=wa_text.localize_rows(rows), **kw,
    )
    await _log_outbound(wamid, kw)
    return wamid


async def send_button_menu(*, body_text: str, buttons, **kw):
    wamid = await _raw_send_button_menu(
        body_text=wa_text.localize(body_text) or body_text, buttons=wa_text.localize_buttons(buttons), **kw,
    )
    await _log_outbound(wamid, kw)
    return wamid


async def send_document_bytes(*, caption: str | None = None, **kw):
    wamid = await _raw_send_document_bytes(caption=wa_text.localize(caption) if caption else caption, **kw)
    await _log_outbound(wamid, kw)
    return wamid

router = APIRouter(prefix="/api/whatsapp", tags=["whatsapp"])

# The greeting menu on a brand-new conversation, and what each option
# steers the AI graph toward once tapped — the graph itself still decides
# how to actually plan the trip; this only sets its initial focus. "Plan a
# trip" needs no steering hint since a traveler's first message is already
# a trip-planning request. A WhatsApp "list" message (not "reply buttons",
# which hard-cap at 3) so there's room for more than 3 options here.
_MENU_GREETING = (
    "Hi! 👋 I'm your personal trip planner. I can find live flights and hotels, check the "
    "weather and build a day-by-day itinerary for you — what would you like to do?"
)
_MENU_BUTTON_LABEL = "See options"
_MENU_ROWS = [
    ("plan_ai", "Plan a new trip", "Flights, hotels & a full day-by-day plan"),
    ("edit_booking", "Edit an existing trip", "Pick up where you left off"),
    ("search_flights", "Book a flight", "Search and compare flight options"),
    ("search_hotels", "Book a hotel", "Search and compare hotel options"),
    ("offers_packages", "Offers & packages", "See our curated holiday deals"),
    ("request_proposal", "Request a proposal", "Get a priced plan to review"),
    ("talk_to_agent", "Talk to a person", "Skip the AI, chat with our team"),
]
# Same eight trip styles as the web planner's "Choose a trip style" cards.
# Tapping "Plan a new trip" with no trip details yet sends this second menu,
# then asks for destination / dates / travellers, and tailors the plan to the
# style — instead of the AI having to guess from a bare "hi".
_STYLE_PROMPT = "What kind of trip are you planning? Pick a style and I'll tailor the plan to it."
_STYLE_BUTTON_LABEL = "Trip styles"
_STYLES = {
    "style_honeymoon": ("Honeymoon", "Romantic escapes for two", "Plan a 7-night honeymoon for 2 in the Maldives with a private villa"),
    "style_family": ("Family vacation", "Kid-friendly, stress-free", "Plan a 5-day family holiday for 2 adults and 2 kids in Dubai"),
    "style_corporate": ("Corporate tour", "Company trips and retreats", "Plan a 4-day corporate retreat for 25 employees in Istanbul"),
    "style_group": ("Groups & organisations", "Schools, clubs and communities", "Organise a 6-day group tour for 30 people from a community organisation to Turkey"),
    "style_solo": ("Solo adventure", "Travel your own way", "Plan a 10-day solo trip to Japan on a mid-range budget"),
    "style_friends": ("Friends getaway", "Weekends away together", "Plan a long weekend in Barcelona for 4 friends"),
    "style_luxury": ("Luxury escape", "5-star stays and fine dining", "Plan a 7-day luxury trip to Paris with 5-star hotels for 2 people"),
    "style_adventure": ("Adventure & nature", "Hikes, wildlife, the outdoors", "Plan an 8-day adventure trip in Switzerland with hiking and scenic train rides"),
}
_STYLE_ROWS = [(key, title, desc) for key, (title, desc, _example) in _STYLES.items()] + [
    ("style_other", "Something else", "Describe your own trip idea"),
]
_SURPRISE_RE = re.compile(r"^\s*(surprise( me)?|anything|any|you choose|you decide|suggest( something)?|فاجئني|أي شيء|اقترح(?: علي)?)\s*[.!?؟]?\s*$", re.IGNORECASE)


# "I want to change city", "different destination", "somewhere else": the traveller is rejecting the destination, not
# answering the flight / hotel question on screen. (Hotel and flight changes have their own wording, not matched here.)
_CHANGE_DEST_RE = re.compile(
    r"\b(?:change|switch|pick|choose|select|try)\b[^.?!]{0,20}\b(?:city|cities|destination|place|country|location)\b"
    r"|\b(?:different|another|other|new)\s+(?:city|destination|place|country|location)\b"
    r"|\bsomewhere\s+else\b|\bnot\s+(?:this|that)\s+(?:city|destination|place)\b",
    re.IGNORECASE,
)


def _trip_context_line(trip_request: dict, *, keep_dates: bool = True, keep_destination: bool = False) -> str:
    """What to carry over when the traveller changes the destination (keep_dates) or the dates (keep_destination):
    where they fly from, the part that isn't changing, and for how many."""
    parts = []
    if keep_destination and trip_request.get("destination"):
        parts.append(f"to {trip_request['destination']}")
    if trip_request.get("origin"):
        parts.append(f"flying from {trip_request['origin']}")
    if keep_dates:
        if trip_request.get("start_date"):
            parts.append(f"departing {trip_request['start_date']}")
        if trip_request.get("end_date"):
            parts.append(f"returning {trip_request['end_date']}")
        elif trip_request.get("duration_days"):
            parts.append(f"for {trip_request['duration_days']} days")
    elif trip_request.get("duration_days"):
        parts.append(f"for {trip_request['duration_days']} days")
    if trip_request.get("adults"):
        parts.append(f"{trip_request['adults']} traveller(s)")
    return ", ".join(parts)


async def _restart_with_change(conversation: dict, channel: dict, wa_id: str, kind: str, trip_request: dict | None = None) -> None:
    """The traveller wants a different destination ("destination") or different dates ("dates"). Drop the paused
    planner step, remember the parts of the trip that stay the same, and ask only for the new value."""
    thread_id = str(conversation["thread_id"])
    if trip_request is None:
        try:
            snap = await get_graph().aget_state({"configurable": {"thread_id": thread_id}})
            trip_request = (snap.values or {}).get("trip_request") or {}
        except Exception:  # noqa: BLE001 — unreadable state: just ask without the carried details
            trip_request = {}
    dest = kind == "destination"
    carried = _trip_context_line(trip_request, keep_dates=dest, keep_destination=not dest)
    await reset_thread_state(thread_id)
    await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=False, pending_message=carried or None)
    await repo.set_whatsapp_conversation_style_stage(conversation["id"], "change_destination" if dest else "change_dates")
    if dest:
        text = "Of course! Which city or destination would you like instead?"
        text += " I'll keep your travel dates and group size." if carried else ""
    else:
        text = "Sure! What dates would you like instead? Tell me when you'd like to leave and come back (for example, 20 to 27 Dec)."
    await _send_reply_via_channel(channel, wa_id, kind="text", text=text)


def _itinerary_pdf_name(destination: str, ref: str | None) -> str:
    """"Switzerland_TRP-RCJ7J.pdf": the destination and the trip reference, so the file is recognisable in a chat
    full of attachments and on the customer's phone."""
    place = re.sub(r"[^A-Za-z0-9]+", "-", destination or "").strip("-")[:40] or "Trip"
    return f"{place}_{ref}.pdf" if ref else f"{place}.pdf"


def _planner_has_run(history: list[dict]) -> bool:
    """True once the planner has answered in this thread, i.e. it holds saved
    trip state. Recovering "the first message" is only valid before that."""
    return any(m["role"] == "assistant" for m in history)


def _has_trip_details(text: str) -> bool:
    """A real trip request ('plan 5 days in Rome'), as opposed to a bare
    greeting or filler that carries nothing to plan from."""
    return len(text.split()) >= 4 and not _MENU_KEYWORDS_RE.match(text)


_BUTTON_STEERING = {
    "search_hotels": "Please focus on searching hotels for this trip.",
    "search_flights": "Please focus on searching flights for this trip.",
    "request_proposal": "Please prepare this as a priced proposal I can review and share with whoever I'm travelling with.",
}
_REFERENCE_RE = re.compile(r"\d+")
_BARE_NUMBER_RE = re.compile(r"^\s*(\d+)\s*[.)]?\s*$")

# Tap-to-pick menus replacing the old "reply 1/2/3/4" text prompts — the
# resulting "Selected: <title>" display text (see _display_text) already
# matches parse_itinerary_review_choice/parse_booking_choice's existing
# keyword regexes unchanged, so no parsing logic needed updating.
_ITINERARY_REVIEW_PROMPT = "What would you like to do with this itinerary?"
_ITINERARY_REVIEW_ROWS = [
    ("confirm", "Confirm this trip", "Lock in this flight, hotel and plan"),
    ("change_flight", "Change flight", "See different flight options"),
    ("change_hotel", "Change hotel", "See different hotel options"),
    ("change_dates", "Change dates", "Same trip, different dates"),
    ("change_destination", "Change destination", "Pick a different city or country"),
    ("custom", "Custom proposal", "Have an agent tailor this for you"),
    ("new_trip", "Plan another trip", "Start a fresh plan"),
    ("not_interested", "Not interested", "No thanks, maybe another time"),
]
def _has_bookable_selection(data: dict) -> bool:
    """True when the traveler picked a flight and/or a hotel. A skipped one is simply not part of the booking, so one pick is
    enough to offer booking (it used to need both, leaving a flight-only or hotel-only plan with no way to book)."""
    return bool(data.get("selected_flight") or data.get("selected_hotel"))


_BOOKING_OFFER_PROMPT = "Ready to lock this in?"
_BOOKING_OFFER_BUTTONS = [
    ("book_now", "Book now"),
    ("talk_to_agent", "Talk to an agent"),
]


def _match_proposal_selection(reply_text: str, pending_proposals: list[dict] | None) -> dict | None:
    """Matches a traveler's reply to one of the options an agent just sent
    via send-all/send proposal (see agency.py) — either a bare number
    ("1", "2.") against its 1-based position, or its tier label spelled out
    ("budget", "the comfort one"). Returns None for anything else (a
    question, "yes", free text) so it falls through to a normal AI turn
    instead of being misread as a pick."""
    if not pending_proposals:
        return None
    text = reply_text.strip()
    number_match = _BARE_NUMBER_RE.match(text)
    if number_match:
        index = int(number_match.group(1)) - 1
        if 0 <= index < len(pending_proposals):
            return pending_proposals[index]
        return None
    lowered = text.lower()
    for proposal in pending_proposals:
        if proposal.get("label", "").lower() in lowered:
            return proposal
    return None
# A bare greeting or generic filler — "hi", "hey", "menu", "ok" — carries no
# real answer to whatever we're mid-flow waiting for (an email, a trip
# reference, a destination, a reply to the itinerary/booking menu). Forcing
# it through that state's own parser is what used to misread "hi" as
# itinerary revise feedback and re-send the same PDF link forever (see the
# reset block in _handle_message_for_channel below) — matched up front, this
# always wins and starts the conversation fresh from the menu instead.
_MENU_KEYWORDS_RE = re.compile(
    r"^\s*(menu|options|help|main menu|start over|hi+|hello+|hey+|yo|hiya|howdy|sup|"
    r"good\s*(morning|afternoon|evening)|ok(?:ay)?|"
    r"مرحبا|مرحباً|اهلا|أهلا|اهلين|أهلين|السلام عليكم|هاي|هلا)\s*[.!?]?\s*$",
    re.IGNORECASE,
)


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
    # Constant-time compare — this token is static shared infra config (not
    # a per-request secret), so the practical timing-attack value is low,
    # but comparing any secret-shaped string with `==` is worth avoiding on
    # principle when hmac.compare_digest is this cheap to use instead.
    if hub_mode != "subscribe" or not hmac.compare_digest(hub_verify_token, settings.whatsapp_webhook_verify_token):
        raise HTTPException(status_code=403, detail="Verification token mismatch")
    return Response(content=hub_challenge, media_type="text/plain")


def _display_text(msg: dict) -> str:
    if msg["kind"] == "button":
        return f"Selected: {msg['button_title']}"
    return msg["text"].strip()[:4000]


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


async def _transcribe_voice_note_message(msg: dict, channel: dict) -> dict | None:
    """Downloads and transcribes a WhatsApp voice note, turning it into an
    ordinary `kind: "text"` message so the rest of the pipeline (menu/
    email-gate/graph run) never needs to know voice notes exist. Returns
    None — after telling the traveler what went wrong — if the note
    couldn't be downloaded or transcribed, instead of the old behavior of
    silently dropping any message type this webhook doesn't recognize."""
    access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
    media = await download_whatsapp_media(media_id=msg["audio_id"], access_token=access_token)
    if media is None:
        await _send_reply_via_channel(
            channel, msg["wa_id"], kind="text",
            text="Sorry, I couldn't download your voice note — could you try typing your message instead?",
        )
        return None
    audio_bytes, mime_type = media
    text = await transcribe_voice_note(audio_bytes=audio_bytes, mime_type=mime_type)
    if not text:
        await _send_reply_via_channel(
            channel, msg["wa_id"], kind="text",
            text="Sorry, I couldn't understand that voice note — could you try again, or type your message instead?",
        )
        return None
    return {**msg, "kind": "text", "text": text}


async def _handle_message(msg: dict) -> None:
    channel = await repo.get_whatsapp_channel_by_phone_number_id(msg["phone_number_id"])
    if channel is None:
        logger.info("WhatsApp message for unrecognized/inactive phone_number_id=%s ignored", msg["phone_number_id"])
        return

    if msg["kind"] == "audio":
        msg = await _transcribe_voice_note_message(msg, channel)
        if msg is None:
            return

    try:
        # Tell open agency inboxes right away: the customer's message is saved
        # within milliseconds of this point, long before the (slow) AI reply,
        # and the inbox must not wait for that reply to show it.
        await ws_manager.manager.broadcast(channel["agency_id"], await _received_event(channel["agency_id"], msg))
    except Exception:  # noqa: BLE001
        logger.warning("early inbox broadcast failed", exc_info=True)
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


_FOLLOW_UP_DELAY_HOURS = 24
_PAUSED_NOTICE_TTL = 6 * 3600


async def _service_paused_reply(conversation: dict, channel: dict, agency_id: int, wa_id: str, text: str) -> bool:
    """An agency with no credits does no automated work, on WhatsApp either: no plans, searches or bookings.
    The customer's message is still saved (the agency sees it in its inbox and can reply personally), and the
    customer is told once, not on every message. Returns True when the message was handled here."""
    agency = await repo.get_agency(agency_id)
    if not service_paused(agency):
        return False
    await repository.add_message(conversation["thread_id"], "user", text)
    await repo.record_missed_activity(agency_id, "message")
    key = f"wa_paused_notice:{conversation['id']}"
    if await cache.get_json(key) is None:
        await cache.set_json(key, 1, ttl_seconds=_PAUSED_NOTICE_TTL)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="Thanks for your message! Our automated assistant isn't available right now, so a travel agent will reply to you personally.",
        )
    return True

_QUESTION_RE = re.compile(
    r"\?|^\s*(?:can|could|would|will|how|what|when|where|why|which|is|are|do|does|did|i\s+(?:need|want|would\s+like)\s+to\s+(?:add|know|ask))\b|\bquestion\b",
    re.IGNORECASE,
)


async def _booked_followup(conversation: dict, channel: dict, agency_id: int, wa_id: str, text: str) -> bool:
    """Once the trip is booked, a question about it ("can I add baggage?", "one more question") is
    for a person: the planner would answer by drafting the itinerary all over again. A request
    for a new trip is not caught here. Returns True when handed to an agent."""
    if not conversation.get("lead_id") or not _QUESTION_RE.search(text) or intent_router._NEW_TRIP_RE.search(text):
        return False
    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"])
    if not lead or lead.get("status") != "booked":
        return False
    await _hand_off(
        conversation, channel, agency_id, wa_id, "booking_change",
        "Thanks — this trip is already booked, so I've passed your question to a travel agent who can help with "
        "baggage, seats, changes and anything else. They'll be in touch shortly.",
    )
    return True


async def _apply_lifecycle(conversation: dict, channel: dict, agency_id: int, wa_id: str, text: str, *, quiet: bool = False) -> bool:
    """Records what the customer's message says about the conversation (opt-out,
    goodbye, "I'll decide later", back again) and answers the ones that need an
    answer. Returns True when the message was fully handled here. This only
    records eligibility for follow-up — nothing is ever sent from this function
    except the one-line reply to what the customer just said."""
    cid = conversation["id"]
    signal = lifecycle.classify(text, in_booking=bool(conversation.get("booking_stage")))
    if signal == "opt_out":
        await repo.set_whatsapp_marketing_opt_out(agency_id, cid, True, reason="customer_message", actor="customer")
        await repo.set_whatsapp_lifecycle(agency_id, cid, "closed", reason="opted_out", actor="customer", intent="opt_out")
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="Understood — I won't send you any follow-up messages. You can still message me any time to plan or change a trip. 🙂",
        )
        return True
    if signal is not None:
        _root, ref = await _active_trip(conversation)
        lead = await repo.get_agency_lead(agency_id, conversation["lead_id"]) if conversation.get("lead_id") else None
        has_unbooked_trip = ref is not None and (lead or {}).get("status") not in ("booked", "lost")
        state = "paused" if signal == "pause" else lifecycle.closing_state(
            has_unbooked_trip=has_unbooked_trip, opted_out=bool(conversation.get("marketing_opt_out")),
        )
        await repo.set_whatsapp_lifecycle(
            agency_id, cid, state, reason=signal, actor="customer",
            follow_up_delay_hours=_FOLLOW_UP_DELAY_HOURS, intent=signal,
        )
        if signal == "wrap_up":
            return False  # the existing wrap-up flow (feedback request) still answers
        saved = f" Your trip {ref} is saved —" if ref else ""
        if signal == "pause":
            text_out = (
                f"No problem — take your time. 😊 Your trip {ref} stays saved; message me whenever you're ready."
                if ref else "No problem — take your time. 😊 Message me whenever you're ready."
            )
        else:
            text_out = (
                f"Goodbye! 👋{saved} message me any time and we'll pick up where we left off."
                if ref else "Goodbye! 👋 Message me any time and we'll pick up where we left off."
            )
        if not quiet:  # while a person has the chat, only the state is recorded
            await _send_reply_via_channel(channel, wa_id, kind="text", text=text_out)
        return True
    if conversation.get("lifecycle", "active") != "active":
        # They're back. (Consent is separate: an opt-out stays until they opt in.)
        await repo.set_whatsapp_lifecycle(agency_id, cid, "active", reason="customer_returned", actor="customer")
        conversation["lifecycle"] = "active"
    return False


async def _record_delivery_status(update: dict, raw_body: bytes, signature: str | None) -> None:
    """Stores a delivery receipt (sent/delivered/read/failed) for a message we
    sent, after the same signature check as inbound messages. Never raises:
    a bad receipt must not make Meta retry the whole webhook."""
    try:
        channel = await repo.get_whatsapp_channel_by_phone_number_id(update["phone_number_id"])
        if channel is None:
            return
        if channel["app_secret_encrypted"]:
            if not verify_signature(crypto.decrypt_secret(channel["app_secret_encrypted"]), raw_body, signature):
                logger.warning("WhatsApp status signature mismatch — ignored")
                return
        elif settings.environment == "production":
            return
        await repo.record_whatsapp_message_status(channel["agency_id"], update["wamid"], update["status"], update.get("error"))
        try:
            await repo.update_whatsapp_outbound_status(update["wamid"], update["status"])    # a failure here must not hide the update from the dashboard
        except Exception:  # noqa: BLE001
            logger.warning("could not update the outbound delivery status", exc_info=True)
        await ws_manager.manager.broadcast(channel["agency_id"], {"type": "whatsapp_message", "wa_id": "", "phase": "status"})
    except Exception:  # noqa: BLE001
        logger.warning("could not record a WhatsApp delivery status", exc_info=True)


async def _received_event(agency_id: int, msg: dict) -> dict:
    """The "a customer just wrote" realtime event. Carries who it is (name,
    masked phone, email — this agency's own customer, sent only on its own
    socket) and a short preview, so the notification can say who wrote."""
    conversation = await repo.get_whatsapp_conversation(agency_id, msg["wa_id"])
    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"]) if conversation and conversation["lead_id"] else None
    wa = msg["wa_id"]
    return {
        "type": "whatsapp_message", "wa_id": wa, "phase": "received", "message_id": msg.get("message_id"),
        "conversation_id": conversation["id"] if conversation else None,
        # the AI will answer unless a person has the chat: the inbox shows "AI is typing…" meanwhile
        "ai_will_reply": not bool((conversation or {}).get("human_takeover")),
        "name": (lead or {}).get("name") or (conversation or {}).get("contact_name") or msg.get("contact_name"),
        "phone": f"+{wa}",
        "email": (lead or {}).get("email") or None,
        "preview": _display_text(msg)[:90],
    }


async def _handle_message_for_channel(msg: dict, channel: dict) -> None:
    agency_id = channel["agency_id"]
    wa_id = msg["wa_id"]
    visitor_id = f"wa-{wa_id}"
    display_text = _display_text(msg)

    conversation = await repo.get_whatsapp_conversation(agency_id, wa_id)
    known_lang = (conversation or {}).get("language") or "en"
    lang = wa_text.detect(display_text if msg["kind"] == "text" else "", known_lang)
    wa_text.set_lang(lang)
    if conversation is None:
        thread = await repository.create_thread(
            f"WhatsApp — {msg['contact_name'] or wa_id}", agency_id=agency_id, visitor_id=visitor_id,
        )
        lead = await repository.upsert_lead(
            msg["contact_name"] or wa_id, "", wa_id, agency_id=agency_id, source="whatsapp",
            note=f"First WhatsApp message: {display_text[:500]}",
        )
        await repo.bill_new_lead(agency_id, lead)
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
        if lead["is_new"]:
            try:
                agency = await repo.get_agency(agency_id)
                if agency:
                    await notifications.notify_new_lead(lead, agency)
            except Exception:  # noqa: BLE001 — the lead/conversation is already saved; a notification failure must not block it
                logger.exception("new lead email notification failed for lead_id=%s", lead["id"])
        conversation = await repo.create_whatsapp_conversation(
            agency_id, wa_id, thread["id"], lead["id"], msg["contact_name"], menu_pending=True,
        )
        if lang != "en":  # a customer who opens in Arabic stays in Arabic for every later message
            await repo.set_whatsapp_conversation_language(conversation["id"], lang)
            conversation["language"] = lang
        # Keep their first message in the transcript, but don't run the AI
        # on it yet — greet with the menu first and let a button tap (or
        # them just typing again) decide how to proceed, handled below the
        # next time this conversation's branch runs.
        await repository.add_message(thread["id"], "user", display_text)
        await _send_reply_via_channel(channel, wa_id, kind="menu")
        return
    else:
        await repo.touch_whatsapp_conversation(conversation["id"])

    if conversation["awaiting_proposal_selection"] and msg["kind"] == "text":
        # A reply that's clearly just picking one of the proposals an agent
        # sent (see agency.py's send_lead_proposal/send_all_lead_proposals)
        # is handled by the AI right away, even while human_takeover is on
        # for this conversation — "1" or "the comfort one" doesn't need a
        # human to interpret it, and making the traveler wait for an agent
        # to notice just to confirm their own pick is the opposite of
        # seamless. Anything else here (a question, "yes", free text)
        # doesn't match and falls through to the normal human-takeover gate
        # below, unchanged.
        selected = _match_proposal_selection(display_text, conversation["pending_proposals"])
        if selected is not None:
            await repo.set_whatsapp_conversation_proposal_selection(conversation["id"], False)
            await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], False)
            conversation = {**conversation, "human_takeover": False, "awaiting_proposal_selection": False}
            message_for_ai = (
                f"I'd like to go with the {selected.get('label')} option: {selected.get('title')} "
                f"({selected.get('currency')} {selected.get('total_price')})."
            )
            await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, message_for_ai)
            return

    if conversation["human_takeover"] and msg["kind"] == "text":
        # Consent and the state of the chat are the customer's to change even while a person is
        # handling it: STOP is honoured, goodbye/"later" are recorded, and writing again reopens it.
        await _apply_lifecycle(conversation, channel, agency_id, wa_id, display_text, quiet=True)

    if conversation["human_takeover"]:
        # An agency has already stepped in on this conversation (see
        # agency.py's whatsapp reply endpoint) — normally just record the
        # traveler's message so it shows up in the dashboard, without
        # letting the AI answer over the top of a human agent who's
        # already engaged. But if that agent never actually follows up,
        # the traveler would otherwise be stuck talking to permanent
        # silence with no way back to the AI — so once their *previous*
        # message has gone unanswered for too long, this new message
        # automatically hands the conversation back to the AI instead of
        # falling through to another silent record-only reply.
        auto_release_minutes = settings.whatsapp_takeover_auto_release_minutes
        # If an agent has been talking to this customer, the clock is the agent's own
        # silence (5 minutes without a reply and the AI takes the chat back, so a
        # customer who writes later is never left unanswered). If nobody has answered
        # since the AI handed over, it is how long the customer's message has waited.
        agent_idle = await repo.whatsapp_agent_idle_minutes(conversation["id"]) if auto_release_minutes > 0 else None
        idle_minutes = (
            agent_idle if agent_idle is not None
            else await repo.whatsapp_takeover_idle_minutes(conversation["id"]) if auto_release_minutes > 0 else None
        )
        if idle_minutes is None or idle_minutes < auto_release_minutes:
            await repository.add_message(conversation["thread_id"], "user", display_text)
            return
        await _log_auto_release(conversation, agency_id, "agent_inactive" if agent_idle is not None else "no_agent_reply")
        logger.info(
            "Auto-releasing human takeover for agency_id=%s wa_id=%s after %.1fmin idle",
            agency_id, wa_id, idle_minutes,
        )
        await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], False)
        conversation = {**conversation, "human_takeover": False}

    if lang != known_lang:
        await repo.set_whatsapp_conversation_language(conversation["id"], lang)
        conversation["language"] = lang

    if msg["kind"] == "text" and await _apply_lifecycle(conversation, channel, agency_id, wa_id, display_text):
        return

    if await _service_paused_reply(conversation, channel, agency_id, wa_id, display_text):
        return

    if msg["kind"] == "text" and _MENU_KEYWORDS_RE.match(display_text):
        # A bare "hi"/"hey"/"menu" etc. — checked before any gate below gets
        # a chance to misread it as an answer to whatever it's specifically
        # waiting for (this is what used to make "hi" get fed into the
        # itinerary-approval graph as revise feedback, which regenerated
        # the same itinerary and re-sent the same PDF-link message forever).
        # Clear every gate unconditionally and start fresh from the menu —
        # cheap no-ops for whichever ones weren't actually set.
        if conversation["menu_pending"]:
            # The menu is already waiting for them — a second "hi" gets a nudge,
            # not another copy of the same greeting.
            await _send_reply_via_channel(
                channel, wa_id, kind="text",
                text="I'm here! 👋 Tap *See options* above, or just tell me where you'd like to go.",
            )
            return
        await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=False, pending_message=None)
        await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], False)
        await repo.set_whatsapp_conversation_awaiting_packages(conversation["id"], False)
        await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], False)
        await repo.set_whatsapp_conversation_booking_offer(conversation["id"], False)
        await repo.set_whatsapp_conversation_proposal_selection(conversation["id"], False)
        await repo.set_whatsapp_conversation_awaiting_feedback(conversation["id"], False)
        await repo.set_whatsapp_conversation_style_stage(conversation["id"], None)
        await repo.set_whatsapp_booking_draft(conversation["id"], stage=None, sealed_draft=None)
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], True)
        await _send_reply_via_channel(channel, wa_id, kind="menu")
        return

    if msg["kind"] == "button" and await _handle_stale_tap(conversation, channel, wa_id, msg["button_id"]):
        return

    if conversation.get("booking_stage"):
        await _continue_booking(conversation, channel, agency_id, wa_id, visitor_id, msg, display_text)
        return

    if conversation["awaiting_email"]:
        await _resolve_email_gate(conversation, channel, agency_id, wa_id, visitor_id, display_text)
        return

    if conversation["awaiting_reference"]:
        await _resolve_edit_reference(conversation, channel, agency_id, wa_id, display_text)
        return

    if conversation["awaiting_packages_destination"]:
        await _resolve_offers_packages(conversation, channel, agency_id, wa_id, display_text)
        return

    if (
        msg["kind"] == "text" and is_closing_message(display_text)
        and (conversation["itinerary_review_pending"] or conversation["booking_offer_pending"])
    ):
        # A "thanks" after the itinerary is a courtesy, not feedback to revise
        # it with (that used to regenerate and re-send the same PDF). Keep the
        # trip and its pending step exactly as they are.
        _root, ref = await _active_trip(conversation)
        saved = f" Your trip reference {ref} is saved." if ref else ""
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text=f"You're welcome! 😊{saved} Whenever you're ready, tell me what to change, reply *book* to continue, or type *menu*.",
        )
        return

    if (
        msg["kind"] == "text" and (conversation["itinerary_review_pending"] or conversation["booking_offer_pending"])
        and await _route_intent(conversation, channel, agency_id, wa_id, visitor_id, display_text)
    ):
        return

    if conversation["itinerary_review_pending"]:
        await _resolve_itinerary_review(conversation, channel, agency_id, wa_id, visitor_id, display_text)
        return

    if conversation["booking_offer_pending"]:
        await _resolve_booking_offer(conversation, channel, agency_id, wa_id, visitor_id, display_text)
        return

    if conversation["awaiting_feedback"]:
        await _resolve_feedback(conversation, channel, agency_id, wa_id, display_text)
        return

    if msg["kind"] == "button" and msg["button_id"] == "all_set" and not conversation["feedback_requested"]:
        # Tapping "I'm all set" on the post-booking follow-up (see
        # whatsapp_gateway.send_post_booking_menu) is as clear a sign-off
        # as it gets — the feedback request goes out a few minutes from now (see _schedule_feedback).
        await _schedule_feedback(conversation)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=_SIGN_OFF_TEXT)
        return

    if (
        msg["kind"] == "text" and is_closing_message(display_text)
        and not conversation["feedback_requested"] and not conversation["menu_pending"]
    ):
        await _schedule_feedback(conversation)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=_SIGN_OFF_TEXT)
        return

    if (
        msg["kind"] == "text" and not conversation.get("style_stage")
        and await _route_intent(conversation, channel, agency_id, wa_id, visitor_id, display_text)
    ):
        return

    if msg["kind"] == "text" and not conversation.get("style_stage") and await _booked_followup(
        conversation, channel, agency_id, wa_id, display_text,
    ):
        return

    message_for_ai = display_text
    style_stage = conversation.get("style_stage")
    if style_stage:
        await repo.set_whatsapp_conversation_style_stage(conversation["id"], None)
        if style_stage == "ask":
            if msg["kind"] == "button" and msg["button_id"] in _STYLES:
                title, _desc, _example = _STYLES[msg["button_id"]]
                await repo.set_whatsapp_conversation_style_stage(conversation["id"], msg["button_id"])
                await _send_reply_via_channel(
                    channel, wa_id, kind="text",
                    text=(
                        f"Lovely — a {title.lower()} trip! ✨ Tell me where you'd like to go, roughly when, "
                        "and how many of you are travelling. Not sure yet? Reply *surprise me* and I'll suggest a plan."
                    ),
                )
                return
            if msg["kind"] == "button" and msg["button_id"] == "style_other":
                await _send_reply_via_channel(
                    channel, wa_id, kind="text",
                    text="Of course! Describe your trip in your own words — where, when, who's coming and any budget in mind.",
                )
                return
            # They typed instead of tapping — treat it as their trip request.
        elif style_stage == "confirm_trip":
            pending = conversation.get("pending_ai_message")
            if msg["kind"] == "button" and msg["button_id"] == "trip_yes" and pending:
                await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, pending)
                return
            if msg["kind"] == "button" and msg["button_id"] == "trip_other":
                await _start_edit_booking_flow(conversation, channel, wa_id)
                return
            # They typed something else — treat it as a fresh message.
        elif style_stage == "confirm_surprise":
            pending = conversation.get("pending_ai_message")
            if msg["kind"] == "button" and msg["button_id"] == "surprise_yes" and pending:
                await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, pending)
                return
            if msg["kind"] == "button" and msg["button_id"] == "surprise_other":
                await _send_reply_via_channel(
                    channel, wa_id, kind="text",
                    text="No problem! Tell me where you'd like to go, roughly when, and how many of you are travelling.",
                )
                return
            # They typed something else: treat it as their own trip request.
        elif style_stage in ("change_destination", "change_dates"):
            carried = conversation.get("pending_ai_message")
            what = "trip destination" if style_stage == "change_destination" else "travel dates"
            message_for_ai = (
                f"Change the {what} to: {display_text}. Keep the rest of the trip as it was ({carried})."
                if carried else (f"Plan a trip to: {display_text}." if style_stage == "change_destination" else f"Change the travel dates to: {display_text}.")
            )
        elif style_stage in _STYLES:
            title, _desc, example = _STYLES[style_stage]
            if _SURPRISE_RE.match(display_text):
                # Never pick the destination silently: say what is being suggested and let them accept or choose.
                await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=False, pending_message=example)
                await repo.set_whatsapp_conversation_style_stage(conversation["id"], "confirm_surprise")
                await _send_buttons(
                    channel, wa_id,
                    f"How about this? ✨\n\n_{example}_\n\nShall I plan it, or would you rather choose your own destination?",
                    [("surprise_yes", "Yes, plan it"), ("surprise_other", "I'll choose")],
                )
                return
            message_for_ai = f"{display_text}\n\n(This is a {title.lower()} trip — tailor the plan to that style.)"
    elif conversation["menu_pending"]:
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], False)
        if msg["kind"] == "button":
            if msg["button_id"] == "talk_to_agent":
                await _hand_off(
                    conversation, channel, agency_id, wa_id, "customer_requested",
                    "Of course — one of our travel agents will be with you shortly. 🙌",
                )
                return
            if msg["button_id"] == "edit_booking":
                await _start_edit_booking_flow(conversation, channel, wa_id)
                return
            if msg["button_id"] == "offers_packages":
                await _start_offers_packages_flow(conversation, channel, agency_id, wa_id)
                return
            if msg["button_id"] == "plan_ai":
                history = await repository.list_messages(conversation["thread_id"])
                if _planner_has_run(history):
                    # "Plan a new trip" on a conversation that already planned one
                    # means exactly that: start clean. Recovering the thread's
                    # first-ever message here is what used to resurrect an old
                    # test trip (Indonesia/Jakarta) the customer never asked for.
                    await reset_thread_state(conversation["thread_id"])
                    await repo.set_whatsapp_conversation_style_stage(conversation["id"], "ask")
                    await _send_reply_via_channel(channel, wa_id, kind="styles")
                    return
                first_user_text = next((m["content"] for m in history if m["role"] == "user"), "")
                if not _has_trip_details(first_user_text):
                    await repo.set_whatsapp_conversation_style_stage(conversation["id"], "ask")
                    await _send_reply_via_channel(channel, wa_id, kind="styles")
                    return
            # The graph hasn't run yet for this thread — recover the
            # traveler's original first message (already in the transcript,
            # see above) and steer it with what they tapped. A little
            # duplication in the visible transcript (the original message,
            # then this combined one) is an acceptable trade-off for not
            # losing the trip details they already typed.
            history = await repository.list_messages(conversation["thread_id"])
            first_user_text = (
                display_text if _planner_has_run(history)
                else next((m["content"] for m in history if m["role"] == "user"), display_text)
            )
            steer = _BUTTON_STEERING.get(msg["button_id"])
            message_for_ai = f"{first_user_text}\n\n({steer})" if steer else first_user_text
        else:
            # They typed instead of tapping a button. If their first message
            # already described a real trip ("plan a 7 day trip to Dubai...")
            # and this reply is just a short affirmation/filler ("yes that
            # looks good", "sure", "ok") rather than a menu tap, using ONLY
            # this reply as message_for_ai would silently throw away
            # everything they already said — the graph hasn't run yet for
            # this thread, so it has no other memory of it. Recovering the
            # original first message (same trick as the button-tap branch
            # above) and prepending it fixes that. Gated on word count so a
            # reply that's already a complete, self-sufficient request on
            # its own (e.g. they said "hi" to reset the menu, then described
            # a brand new trip) isn't confusingly glued to a stale, possibly
            # contradictory earlier one — a short reply is almost always
            # filler, a longer one is almost always new substance.
            history = await repository.list_messages(conversation["thread_id"]) if len(display_text.split()) <= 6 else []
            if history and not _planner_has_run(history):
                first_user_text = next((m["content"] for m in history if m["role"] == "user"), display_text)
                if first_user_text != display_text:
                    message_for_ai = f"{first_user_text}\n\n{display_text}"

    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"]) if conversation["lead_id"] else None
    if lead is not None and not lead.get("email") and not conversation["email_asked"]:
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

    await _run_ai_and_reply(
        conversation, channel, agency_id, wa_id, visitor_id, message_for_ai,
        raw_option_id=msg["button_id"] if msg["kind"] == "button" else None,
    )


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


def _trip_summary_bits(trip: dict, status: str) -> str:
    destination = trip.get("destination") or "Trip"
    if trip.get("start_date") and trip.get("end_date"):
        dates = f"{str(trip['start_date'])[5:]} to {str(trip['end_date'])[5:]}"
    elif trip.get("duration_days"):
        dates = f"{trip['duration_days']} days"
    else:
        dates = ""
    state = {"completed": "ready", "awaiting_human": "in progress"}.get(status, status)
    return " · ".join(b for b in (destination, dates, state) if b)


async def _start_edit_booking_flow(conversation: dict, channel: dict, wa_id: str) -> None:
    """Shows the customer their own recent trips to pick from — nobody
    remembers a reference number, so asking for one first was a dead end."""
    await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], True)
    trips = await repository.list_thread_trip_searches(conversation["thread_id"], limit=9)
    if not trips:
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I don't see a saved trip on this chat yet. Tell me about the trip you'd like to plan, "
                 "or send a trip reference like TRP-7K42M if you have one.",
        )
        await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], False)
        return
    rows = [
        (
            f"trip_{t['id']}", t.get("public_ref") or f"Trip {t['id']}",
            _trip_summary_bits(t.get("trip_request") or {}, t["status"]) + (f" · v{t['versions']}" if (t.get("versions") or 0) > 1 else ""),
        )
        for t in trips
    ]
    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        await send_list_menu(
            phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
            body_text="Here are your recent trips — pick the one you'd like to change. "
                      "You can also type a trip reference like TRP-7K42M.",
            button_label="My trips", rows=rows,
        )
    except (WhatsAppSendError, ValueError):
        logger.exception("failed to send My trips list to agency_id=%s", channel["agency_id"])
        lines = "\n".join(f"{r[1]} — {r[2]}" for r in rows)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=f"Your recent trips:\n{lines}\n\nReply with a trip reference.")


async def _resolve_edit_reference(conversation: dict, channel: dict, agency_id: int, wa_id: str, reply_text: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], False)
    parsed = repository.parse_trip_ref(reply_text)
    if parsed is None:
        routed = intent_router.classify_rules(reply_text)
        if routed is not None and routed.intent in intent_router.CHANGE_INTENTS:
            # "I want to change the hotel", typed instead of picking a trip: act on it.
            if await _route_intent(conversation, channel, agency_id, wa_id, f"wa-{wa_id}", reply_text):
                return
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I couldn't spot a trip reference in that — it looks like TRP-7K42M. "
                 "Type *menu* and choose \"Edit an existing trip\" to pick from your trips, or tell me about a new trip.",
        )
        return

    kind, value = parsed
    search = await repository.get_trip_search_by_ref(str(value)) if kind == "ref" else await repository.get_trip_search(int(value))
    # Ownership check: a trip reference only means anything within the
    # traveler's own WhatsApp thread — never let one traveler peek at or
    # edit another's trip just by guessing a reference.
    if search is None or str(search["thread_id"]) != str(conversation["thread_id"]):
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I couldn't find that trip on this chat — mind double-checking the reference? "
                 "Type *menu* to pick from your own trips, or tell me about a new one.",
        )
        return

    trip = search.get("trip_request") or {}
    ref = search.get("public_ref") or f"#{search['id']}"
    root_id = await repository.trip_root_id(search["id"])
    versions = await repository.list_trip_versions(root_id)
    switched = await _make_trip_active(conversation, root_id, versions)
    lines = [f"Found it — {ref}: {_trip_summary_bits(trip, search['status'])}."]
    if versions:
        latest = versions[-1]
        lines.append(f"This is version {latest['version']}" + (f" — last change: {latest['change_summary']}." if latest["version"] > 1 else "."))
        for note in latest.get("notes") or []:
            lines.append(f"⚠️ {note}")
        if len(versions) > 1:
            earlier = "; ".join(f"v{v['version']}: {v['change_summary']}" for v in versions[-4:-1][::-1])
            if earlier:
                lines.append(f"Earlier: {earlier}")
    lines.append(
        "I've loaded this trip, so anything you tell me now changes it — new dates, a different hotel or flight, "
        "extra days — and I'll keep a record of what changed."
        if switched else
        "Just tell me what you'd like to change — new dates, a different hotel, extra days, anything — and I'll take it from there."
    )
    await _send_reply_via_channel(channel, wa_id, kind="text", text="\n".join(lines))


async def _make_trip_active(conversation: dict, root_id: int, versions: list[dict]) -> bool:
    """Makes `root_id` the trip the thread's planner is working on. A no-op
    when it already is. Otherwise the saved trip (its dates, flight and
    hotel choices and search results) is loaded back into the planner, so a
    customer who switches from a December trip back to an October one edits
    the October trip — never the wrong one."""
    thread_id = str(conversation["thread_id"])
    try:
        snapshot_state = await get_graph().aget_state({"configurable": {"thread_id": thread_id}})
        active_id = (snapshot_state.values or {}).get("trip_search_id")
        if active_id is not None and await repository.trip_root_id(active_id) == root_id:
            return False
    except Exception:  # noqa: BLE001 — treat an unreadable state like "not active" and restore cleanly
        logger.warning("could not read the active trip for thread %s", thread_id, exc_info=True)
    saved = await repository.latest_search_in_trip(root_id)
    if saved is None or not versions:
        return False
    snap = versions[-1].get("snapshot") or {}
    flights, hotels = saved.get("flights_result"), saved.get("hotels_result")
    picked_flight = _find_by(flight_offers_from_result(flights), "offer_id", (snap.get("flight") or {}).get("offer_id"))
    picked_hotel = _find_by(hotel_offers_from_result(hotels), "hotel_id", (snap.get("hotel") or {}).get("hotel_id"))
    done = ["weather_agent"] if saved.get("weather_result") else []
    if flights:
        done.append("flights_agent")
    if hotels:
        done.append("hotels_agent")
    values = {
        "trip_request": saved.get("trip_request") or {}, "flights_result": flights, "hotels_result": hotels,
        "weather_result": saved.get("weather_result"), "selected_flight": picked_flight, "selected_hotel": picked_hotel,
        "completed_agents": done, "trip_search_id": saved["id"], "itinerary_draft": None, "final_response": None,
        "supervisor_hops": 0, "output_retries": 0, "awaiting_human": False, "guardrail_notes": [],
        "language": "en", "messages": [],
    }
    await restore_trip_state(thread_id, values)
    return True


def _find_by(items: list[dict], key: str, wanted) -> dict | None:
    return next((i for i in items if wanted is not None and i.get(key) == wanted), None)


async def _start_offers_packages_flow(conversation: dict, channel: dict, agency_id: int, wa_id: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_packages(conversation["id"], True)
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text="Great choice! Which destination are you thinking of? (Or just say \"anything\" to see what's trending right now.)",
    )


_ANY_DESTINATION_RE = re.compile(r"^\s*(anything|any|surprise me|skip|not sure)\s*[.!?]?\s*$", re.IGNORECASE)


async def _resolve_offers_packages(conversation: dict, channel: dict, agency_id: int, wa_id: str, reply_text: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_packages(conversation["id"], False)
    destination = reply_text.strip()
    anything = bool(_ANY_DESTINATION_RE.match(destination))

    packages = await repo.list_live_packages(agency_id=agency_id, destination=None if anything else destination)
    if not packages and not anything:
        # Nothing for that exact destination — show what's available
        # rather than a dead end.
        packages = await repo.list_live_packages(agency_id=agency_id)

    if not packages:
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="We don't have any packages live right now — but I'd be happy to plan a custom trip for you "
                 "instead. Just tell me where you'd like to go!",
        )
        return

    heading = "Here's what we've got:" if anything else f"Here's what we've got for {destination}:"
    lines = [heading, ""]
    for pkg in packages[:5]:
        price = f"{pkg['currency']} {pkg['price']:,.0f}"
        lines.append(f"✨ *{pkg['title']}* — {pkg['destination']}, {pkg['duration_days']} days, from {price}")
    lines.append("\nWant more detail on any of these, or a custom plan instead — just let me know!")
    await _send_reply_via_channel(channel, wa_id, kind="text", text="\n".join(lines))


async def _run_ai_and_reply(
    conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str,
    message: str | None = None, *, resume_value: dict | None = None,
    skip_user_message_record: bool = False, raw_option_id: str | None = None,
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
            if pending_interrupt is not None and raw_option_id is None and message and _CHANGE_DEST_RE.search(message):
                # "I want to change city" is not an answer to the flight / hotel question on screen (it used to be
                # taken as an unknown option and the same hotels were shown again). Drop the paused step, keep the
                # dates and group size, and ask for the new destination.
                await _restart_with_change(conversation, channel, wa_id, "destination", (snapshot.values or {}).get("trip_request") or {})
                return
            if pending_interrupt is not None:
                if raw_option_id is not None and pending_interrupt.get("type") in ("flight_selection", "hotel_selection"):
                    if raw_option_id == SKIP_ROW_ID:
                        # The list menu's always-present "Skip this step"
                        # row (see selection_list_rows) — not a real
                        # option_id, so resume with the skip sentinel
                        # select_flight/select_hotel actually check for.
                        resume_value = {"skip": True}
                    else:
                        # A tap on the interactive list menu (see
                        # selection_list_rows) — the exact option_id the
                        # traveler picked, not a guess from free text.
                        resume_value = {"option_id": raw_option_id}
                else:
                    resume_value = parse_resume_value(pending_interrupt, message or "")

        if resume_value is not None:
            result = await run_turn(
                thread_id, resume_value=resume_value, agency_id=agency_id, visitor_id=visitor_id,
                language=conversation.get("language") or "en",
            )
        else:
            result = await run_turn(
                thread_id, message=message, agency_id=agency_id, visitor_id=visitor_id,
                skip_user_message_record=skip_user_message_record, language=conversation.get("language") or "en",
            )
    except Exception as exc:  # noqa: BLE001 — never let a graph failure crash the webhook
        reply_text, _cid, _info = describe(exc, "en")
        if _info.code == "STATE_RESET":
            try:
                await reset_thread_state(thread_id)
            except Exception:  # noqa: BLE001
                logger.exception("could not reset thread %s", thread_id)
        result = {"status": "completed", "reply": reply_text, "error": True}

    # Three failed AI turns in a row means this customer is stuck: stop
    # retrying, bring in a person (with a full summary), and say so honestly.
    failed = bool(result.get("error"))
    try:
        failures = await repo.record_whatsapp_turn_outcome(conversation["id"], failed=failed)
    except Exception:  # noqa: BLE001 — bookkeeping must never block the reply
        failures = 0
    if failed and failures >= 3:
        await _hand_off(
            {**conversation, "failure_count": failures}, channel, agency_id, wa_id, "repeated_failures",
            "I'm sorry — I keep running into trouble on my side. I've asked one of our travel agents to take over, "
            "and they'll have your whole conversation so you won't need to repeat anything. 🙏",
        )
        return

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
    web_base = _public_web_base()  # None while the site is only reachable on this machine
    continue_url = (f"{web_base}/?agency={agency['public_key']}" if agency else web_base) if web_base else None

    # The approval interrupt is the one type that never gets its generic
    # text rendering — the itinerary is turned into a PDF link + a review
    # menu instead of dumping the whole day-by-day plan as a WhatsApp
    # message (see _build_approval_reply).
    if result.get("status") == "interrupted" and (result.get("interrupt") or {}).get("type") == "approval":
        try:
            reply = await _build_approval_reply(conversation, agency, result["interrupt"], channel, wa_id)
            await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], True)
            await _send_reply_via_channel(channel, wa_id, kind="text", text=reply)
            # A tappable menu instead of "reply 1/2/3/4" — one less thing
            # for the traveler to get wrong, same reasoning as the
            # flight/hotel selection list below.
            await _send_reply_via_channel(channel, wa_id, kind="itinerary_review")
        except Exception:  # noqa: BLE001 — a PDF/upload failure must still let the traveler see *something*
            logger.exception("failed to build approval PDF for agency_id=%s wa_id=%s", agency_id, wa_id)
            reply = reply_text_from_turn_result(result, continue_url)
            await _send_reply_via_channel(channel, wa_id, kind="text", text=reply)
        return

    # Flight/hotel selection: a tappable list menu instead of "reply with
    # the number of your choice" plain text (see selection_list_rows).
    interrupt_type = (result.get("interrupt") or {}).get("type") if result.get("status") == "interrupted" else None
    if interrupt_type in ("flight_selection", "hotel_selection"):
        await _send_reply_via_channel(channel, wa_id, kind="selection", payload=result["interrupt"])
        return

    reply = reply_text_from_turn_result(result, continue_url)

    # A "completed" (non-interrupted) turn with a selected flight and/or hotel
    # (a skipped one is simply not part of the booking) only happens right
    # after the traveler approves the itinerary
    # (see approval.py) — the itinerary was already sent as a PDF link at
    # the approval step above, so this confirmation is short on purpose
    # rather than re-dumping the same day-by-day plan as text again.
    data = result.get("data") or {}
    if (
        result.get("status") == "completed" and _has_bookable_selection(data)
        and conversation["lead_id"]
    ):
        lead = await repo.get_agency_lead(agency_id, conversation["lead_id"])
        if lead is not None and lead.get("status") != "booked":
            destination = (result.get("trip_request") or {}).get("destination") or "your trip"
            await repo.set_whatsapp_conversation_booking_offer(conversation["id"], True)
            await _send_reply_via_channel(channel, wa_id, kind="text", text=f"Great — your {destination} itinerary is locked in as your plan. Nothing is booked or charged yet.")
            await _send_reply_via_channel(channel, wa_id, kind="booking_offer")
            return

    await _send_reply_via_channel(channel, wa_id, kind="text", text=reply)


async def _build_approval_reply(conversation: dict, agency: dict | None, payload: dict, channel: dict | None = None, wa_id: str | None = None) -> str:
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
    trip_search_id = payload.get("trip_search_id")
    ref = None
    if trip_search_id is not None:
        try:
            found = await repository.get_trip_search(await repository.trip_root_id(trip_search_id))
            ref = (found or {}).get("public_ref")
        except Exception:  # noqa: BLE001
            logger.exception("could not load trip reference for trip_search_id=%s", trip_search_id)
    pdf_name = _itinerary_pdf_name(destination, ref)
    url = storage.save_bytes(
        pdf_bytes, content_type="application/pdf",
        category=f"itinerary-wa-{conversation['lead_id'] or conversation['id']}", filename_hint=pdf_name,
    )
    # Without this, a WhatsApp-originated plan never gets an "Open PDF" link
    # in the dashboard's Plans section — that button only ever checks
    # trip_searches.pdf_url, which otherwise only gets set by the web
    # widget's own download flow (see routers/public.py). Best-effort: a
    # failure here must never stop the traveler's reply from being sent.
    if trip_search_id is not None:
        try:
            await repository.update_trip_search(trip_search_id, pdf_url=url)
            await repository.attach_version_pdf(trip_search_id, url)
        except Exception:  # noqa: BLE001
            logger.exception("failed to save WhatsApp itinerary pdf_url for trip_search_id=%s", trip_search_id)
    # A second delivery channel for the same link, same as the web widget's
    # download flow (routers/chat.py's submit_lead) — best-effort and only
    # if this lead has an email on file (not guaranteed for a WhatsApp-only
    # contact, since wa_id alone doesn't imply one).
    if agency and conversation.get("lead_id"):
        try:
            lead = await repo.get_lead_admin(conversation["lead_id"])
            if lead and lead.get("email"):
                await notifications.notify_itinerary_ready(lead, agency, pdf_url=url)
        except Exception:  # noqa: BLE001
            logger.exception("itinerary-ready email failed for lead_id=%s", conversation.get("lead_id"))
    # Never hand a customer a link that only works on this machine (a
    # 127.0.0.1 URL opens their OWN phone's loopback, not our server).
    url = storage.public_url(url) or url
    attached = False
    if channel is not None and wa_id is not None:
        try:
            token = crypto.decrypt_secret(channel["access_token_encrypted"])
            await send_document_bytes(
                phone_number_id=channel["phone_number_id"], access_token=token, to=wa_id, data=pdf_bytes,
                filename=pdf_name, caption=f"Your trip to {destination}" + (f" · {ref}" if ref else ""),
            )
            attached = True
        except (WhatsAppSendError, ValueError):
            logger.exception("could not attach itinerary PDF for agency_id=%s", conversation.get("agency_id"))
    await _schedule_feedback(conversation)      # the planning flow has reached its end: ask how it went in a few minutes
    lines = ["Your trip plan is ready! ✈️"]
    if ref:
        lines.append(f"Trip reference: *{ref}* (keep this to find your trip later)")
    if attached:
        chosen = " and ".join(name for name, present in (("flight", flight), ("hotel", hotel)) if present)
        lines.append(f"I've attached your itinerary PDF above with {'your ' + chosen + ' and ' if chosen else ''}your day-by-day plan.")
    if storage.is_publicly_reachable(url):
        lines.append(f"You can also open it here:\n{url}")
    elif not attached:
        lines.append("I couldn't attach the PDF just now — your agent can send it to you, or ask me again in a moment.")
    return "\n\n".join(lines)


_REVIEW_IDS = {r[0] for r in _ITINERARY_REVIEW_ROWS}
_MENU_IDS = {r[0] for r in _MENU_ROWS}


async def _send_buttons(channel: dict, wa_id: str, body: str, buttons: list[tuple[str, str]]) -> None:
    try:
        await send_button_menu(
            phone_number_id=channel["phone_number_id"], access_token=crypto.decrypt_secret(channel["access_token_encrypted"]),
            to=wa_id, body_text=body, buttons=buttons,
        )
    except (WhatsAppSendError, ValueError):
        logger.exception("failed to send buttons to agency_id=%s", channel["agency_id"])
        await _send_reply_via_channel(channel, wa_id, kind="text", text=body + "\n" + " / ".join(b[1] for b in buttons))


async def _handle_stale_tap(conversation: dict, channel: dict, wa_id: str, button_id: str) -> bool:
    """A tap on a menu that is no longer current (an old message, a menu from
    before the trip changed) must never be guessed at or fed to the planner.
    Returns True when it was stale and has been answered with a fresh menu."""
    stale = False
    if button_id in _REVIEW_IDS and not conversation["itinerary_review_pending"]:
        stale = True
    elif button_id == "book_now" and not conversation["booking_offer_pending"]:
        stale = True
    elif button_id in ("bk_confirm", "bk_edit", "bk_cancel") and conversation.get("booking_stage") != "confirm":
        stale = True
    elif button_id == "skip" or button_id.isdigit():
        try:
            snap = await get_graph().aget_state({"configurable": {"thread_id": str(conversation["thread_id"])}})
            pending = snap.interrupts[0].value.get("type") if snap.interrupts else None
        except Exception:  # noqa: BLE001 — unreadable state: don't strand the customer on a stale list
            pending = None
        stale = pending not in ("flight_selection", "hotel_selection")
    elif button_id in _MENU_IDS and not conversation["menu_pending"]:
        # An old copy of the main menu is still a valid way to start something.
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], True)
        conversation["menu_pending"] = True
        return False
    if not stale:
        return False
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text="That menu is out of date — things have moved on since it was sent. Here's what you can do now:",
    )
    if conversation["itinerary_review_pending"]:
        await _send_reply_via_channel(channel, wa_id, kind="itinerary_review")
    elif conversation["booking_offer_pending"]:
        await _send_reply_via_channel(channel, wa_id, kind="booking_offer")
    else:
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], True)
        await _send_reply_via_channel(channel, wa_id, kind="menu")
    return True


async def _active_trip(conversation: dict) -> tuple[int | None, str | None]:
    """(root trip id, its TRP- reference) of the trip the planner is on."""
    try:
        snap = await get_graph().aget_state({"configurable": {"thread_id": str(conversation["thread_id"])}})
        search_id = (snap.values or {}).get("trip_search_id")
        if search_id is None:
            return None, None
        root = await repository.trip_root_id(search_id)
        found = await repository.get_trip_search(root)
        return root, (found or {}).get("public_ref")
    except Exception:  # noqa: BLE001
        logger.warning("could not determine the active trip", exc_info=True)
        return None, None


async def _route_intent(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, text: str) -> bool:
    """Handles messages that are operations on stored state rather than
    planning requests. Returns True when handled (the planner must not also
    run), False to continue to the planner."""
    llm = None
    if settings.intent_llm_enabled:
        from app.llm import get_llm

        llm = get_llm()
    routed = await intent_router.classify(text, llm)
    intent = routed.intent
    if intent in (intent_router.Intent.UNKNOWN, intent_router.Intent.NEW_TRIP):
        return False
    logger.info("intent=%s source=%s confidence=%.2f risk=%s", intent.value, routed.source, routed.confidence, routed.risk)

    # While the itinerary-review or booking-offer step is waiting for its own
    # answer, its replies (change X, agent, book) belong to that step — only
    # operations on stored state are taken here, so a message like "send the
    # PDF again" is never mistaken for edit feedback and re-run through the AI.
    in_review, in_offer = conversation["itinerary_review_pending"], conversation["booking_offer_pending"]
    if (in_review or in_offer) and intent in (*intent_router.CHANGE_INTENTS, intent_router.Intent.HUMAN_HANDOFF):
        return False
    if intent == intent_router.Intent.BOOK_TRIP and in_offer:
        return False
    if intent == intent_router.Intent.BOOK_TRIP and in_review:
        await _resolve_itinerary_review(conversation, channel, agency_id, wa_id, visitor_id, "confirm this trip")
        return True

    if intent == intent_router.Intent.MY_TRIPS:
        await _start_edit_booking_flow(conversation, channel, wa_id)
        return True
    if intent == intent_router.Intent.HUMAN_HANDOFF:
        await _hand_off(conversation, channel, agency_id, wa_id, "customer_requested",
                        "Of course — one of our travel agents will be with you shortly. 🙌")
        return True
    if intent == intent_router.Intent.CANCEL_OR_REFUND:
        await _hand_off(conversation, channel, agency_id, wa_id, "booking_change",
                        "I can't cancel, change or refund a booking myself, so I've passed this to a travel agent who can. "
                        "They'll have your trip details and will be in touch shortly.")
        return True
    if intent == intent_router.Intent.PAYMENT_ISSUE:
        await _hand_off(conversation, channel, agency_id, wa_id, "payment_issue",
                        "I'm sorry about the payment trouble. I've asked a travel agent to look into it right away — "
                        "please don't pay again until they've confirmed.")
        return True
    if intent == intent_router.Intent.VERSION_HISTORY:
        await _send_version_history(conversation, channel, wa_id)
        return True
    if intent == intent_router.Intent.RESEND_ITINERARY:
        await _resend_itinerary(conversation, channel, wa_id)
        return True
    root, ref = await _active_trip(conversation)
    if intent == intent_router.Intent.BOOK_TRIP:
        if root is None:
            return False  # nothing to book yet — let the planner help plan one
        # Money never moves from free text: show the explicit confirmation tap.
        await repo.set_whatsapp_conversation_booking_offer(conversation["id"], True)
        await _send_reply_via_channel(channel, wa_id, kind="booking_offer")
        return True
    if intent in intent_router.CHANGE_INTENTS:
        trips = await repository.list_thread_trip_searches(conversation["thread_id"], limit=9)
        if len(trips) >= 2 and ref:
            # More than one trip on this chat: never silently edit the wrong one.
            await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=False, pending_message=text)
            await repo.set_whatsapp_conversation_style_stage(conversation["id"], "confirm_trip")
            active = next((t for t in trips if t["id"] == root), None)
            label = (active or {}).get("trip_request", {}).get("destination") or "your current trip"
            await _send_buttons(
                channel, wa_id,
                f"You have more than one trip with me. I'll make this change to your *{label}* trip ({ref}) — is that the one?",
                [("trip_yes", "Yes, that trip"), ("trip_other", "Choose another")],
            )
            return True
    return False


async def _send_version_history(conversation: dict, channel: dict, wa_id: str) -> None:
    root, ref = await _active_trip(conversation)
    versions = await repository.list_trip_versions(root) if root else []
    if not versions:
        await _send_reply_via_channel(channel, wa_id, kind="text",
                                      text="I don't have any saved versions yet — once I've put a plan together I'll keep a record of every change.")
        return
    lines = [f"Here's the history of your trip {ref or ''}:".replace(" :", ":")]
    for v in versions[-6:]:
        lines.append(f"• v{v['version']}: {v['change_summary']}")
    for note in versions[-1].get("notes") or []:
        lines.append(f"⚠️ {note}")
    lines.append("\nTell me if you'd like to go back to an earlier version and I'll bring in an agent to help.")
    await _send_reply_via_channel(channel, wa_id, kind="text", text="\n".join(lines))


async def _resend_itinerary(conversation: dict, channel: dict, wa_id: str) -> None:
    root, ref = await _active_trip(conversation)
    destination = ""
    if root:
        try:
            destination = ((await repository.get_trip_search(root)) or {}).get("trip_request", {}).get("destination") or ""
        except Exception:  # noqa: BLE001 — the file name just falls back to the reference
            destination = ""
    url = None
    if root:
        versions = await repository.list_trip_versions(root)
        url = next((v["pdf_url"] for v in reversed(versions) if v.get("pdf_url")), None)
        if not url:
            found = await repository.latest_search_in_trip(root)
            url = (await repository.get_trip_search(found["id"]) or {}).get("pdf_url") if found else None
    if not url:
        await _send_reply_via_channel(channel, wa_id, kind="text",
                                      text="I can't find a saved itinerary PDF for your trip yet. Let me know if you'd like me to put the plan together again.")
        return
    data = await storage.fetch_bytes(url)
    if data:
        try:
            await send_document_bytes(
                phone_number_id=channel["phone_number_id"], access_token=crypto.decrypt_secret(channel["access_token_encrypted"]),
                to=wa_id, data=data, filename=_itinerary_pdf_name(destination, ref), caption=f"Your itinerary{(' · ' + ref) if ref else ''}",
            )
            return
        except (WhatsAppSendError, ValueError):
            logger.exception("could not resend the itinerary PDF")
    link = storage.public_url(url)
    if storage.is_publicly_reachable(link):
        await _send_reply_via_channel(channel, wa_id, kind="text", text=f"Here's your itinerary again:\n{link}")
    else:
        await _send_reply_via_channel(channel, wa_id, kind="text",
                                      text="I couldn't send the PDF just now — please try again in a moment, or say *agent* and a travel agent will send it.")


async def _hand_off(conversation: dict, channel: dict, agency_id: int, wa_id: str, reason: str, customer_text: str) -> None:
    """Passes the conversation to a person: pauses the AI, stores a summary
    for the agent, tells the agency (email + live dashboard event) and
    answers the customer."""
    from app.platform import handoff

    values: dict = {}
    try:
        snap = await get_graph().aget_state({"configurable": {"thread_id": str(conversation["thread_id"])}})
        values = snap.values or {}
    except Exception:  # noqa: BLE001 — a handoff must still go through with a thinner summary
        logger.warning("handoff: could not read planner state", exc_info=True)
    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"]) if conversation.get("lead_id") else None
    summary = await handoff.build_summary(conversation, lead, reason=reason, values=values)
    await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
    await repo.set_whatsapp_conversation_handoff(conversation["id"], summary, reason)
    await _send_reply_via_channel(channel, wa_id, kind="text", text=customer_text)
    try:
        agency = await repo.get_agency(agency_id)
        if agency:
            await notifications.notify_handoff(agency, summary)
        await ws_manager.manager.broadcast(agency_id, {"type": "whatsapp_message", "wa_id": wa_id})
    except Exception:  # noqa: BLE001 — the customer already has their answer
        logger.exception("handoff notification failed for agency_id=%s", agency_id)


async def _resolve_itinerary_review(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, reply_text: str) -> None:
    choice = parse_itinerary_review_choice(reply_text)
    await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], False)

    if choice == "custom":
        await repo.set_whatsapp_conversation_awaiting_custom_proposal(conversation["id"], True)
        await _hand_off(
            conversation, channel, agency_id, wa_id, "custom_proposal",
            "Of course — one of our travel agents will put together a custom proposal and be with you shortly.",
        )
        return

    if choice in ("change_dates", "change_destination"):
        await _restart_with_change(conversation, channel, wa_id, "dates" if choice == "change_dates" else "destination")
        return

    if choice == "new_trip":
        # A genuinely fresh plan: drop the old planner state and offer the trip styles again.
        await reset_thread_state(str(conversation["thread_id"]))
        await repo.set_whatsapp_conversation_style_stage(conversation["id"], "ask")
        await _send_reply_via_channel(channel, wa_id, kind="styles")
        return

    if choice == "not_interested":
        # Respect it: no pushing, nothing more is sent. The itinerary stays saved and they can come back any time.
        await reset_thread_state(str(conversation["thread_id"]))     # no half-finished approval left waiting; the trip itself is saved
        await _schedule_feedback(conversation)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="No problem at all, thank you for your time! 🙏 Your itinerary stays saved. "
                 "Message us any time to pick it up, or say *menu* to see what else I can help with.",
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


_SIGN_OFF_TEXT = "You're very welcome! 🙌 If you need anything else, just message me any time."


async def _schedule_feedback(conversation: dict) -> None:
    """The trip flow just ended (itinerary delivered, customer declined, or said goodbye): ask how it went in
    settings.whatsapp_feedback_delay_minutes, unless they write again first. Never blocks the reply."""
    try:
        await repo.schedule_whatsapp_feedback(conversation["id"], settings.whatsapp_feedback_delay_minutes)
    except Exception:  # noqa: BLE001
        logger.exception("could not schedule the feedback request for conversation_id=%s", conversation.get("id"))


async def _start_feedback_request(conversation: dict, channel: dict, wa_id: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_feedback(conversation["id"], True)
    await repo.clear_whatsapp_feedback_due(conversation["id"])
    await _send_reply_via_channel(channel, wa_id, kind="text", text=FEEDBACK_PROMPT)


async def run_whatsapp_feedback_sweep() -> None:
    """Sends the feedback request to every conversation whose quiet period after the trip flow has passed (see
    repo.list_due_whatsapp_feedback_requests). A customer who is still sitting on an unanswered menu has gone quiet,
    so those menus are closed; a later tap on one gets a fresh menu."""
    if settings.whatsapp_feedback_delay_minutes <= 0:
        return
    for row in await repo.list_due_whatsapp_feedback_requests():
        try:
            channel = {"agency_id": row["agency_id"], "phone_number_id": row["phone_number_id"], "access_token_encrypted": row["access_token_encrypted"]}
            if row.get("itinerary_review_pending"):
                await repo.set_whatsapp_conversation_itinerary_review(row["id"], False)
            if row.get("booking_offer_pending"):
                await repo.set_whatsapp_conversation_booking_offer(row["id"], False)
            wa_text.set_lang(row.get("language") or "en")
            await _start_feedback_request(row, channel, row["wa_id"])
            logger.info("Asked for feedback (sweep) agency_id=%s wa_id=%s", row["agency_id"], row["wa_id"])
        except Exception:  # noqa: BLE001 — one stuck conversation must never block the rest
            logger.exception("failed to send the feedback request for conversation_id=%s", row.get("id"))
            try:
                await repo.clear_whatsapp_feedback_due(row["id"])    # don't retry a broken send every minute
            except Exception:  # noqa: BLE001
                pass


async def _notify_agency_of_feedback(conversation: dict, agency_id: int, wa_id: str, rating: int | None, comment: str) -> None:
    """Tells the agency: a live event for the open dashboard (toast) and an email. The feedback itself is already on
    the Feedback page. Best-effort: nothing here may ever break the customer's thank-you."""
    try:
        agency = await repo.get_agency(agency_id)
        lead = await repo.get_lead_admin(conversation["lead_id"]) if conversation.get("lead_id") else None
        _root, ref = await _active_trip(conversation)
        info = {
            "name": (lead or {}).get("name") or conversation.get("contact_name"),
            "phone": (lead or {}).get("phone") or wa_id,
            "rating": rating, "comment": comment, "trip_ref": ref,
        }
        await ws_manager.manager.broadcast(agency_id, {"type": "whatsapp_feedback", "conversation_id": conversation["id"], **info})
        if agency:
            await notifications.notify_feedback_received(agency, info)
    except Exception:  # noqa: BLE001
        logger.exception("could not notify agency_id=%s of new feedback", agency_id)


async def _resolve_feedback(conversation: dict, channel: dict, agency_id: int, wa_id: str, reply_text: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_feedback(conversation["id"], False)
    rating, comment = parse_feedback_reply(reply_text)
    if rating is None and not comment:
        # A reply that's neither a rating nor a comment (e.g. another bare
        # "ok") isn't worth storing as feedback — just let the conversation
        # end quietly instead of a thank-you that doesn't fit what they said.
        return
    try:
        await repo.add_whatsapp_feedback(agency_id, conversation["lead_id"], str(conversation["thread_id"]), rating, comment)
    except Exception:  # noqa: BLE001 — losing one feedback row must never break the reply
        logger.exception("failed to save WhatsApp feedback for agency_id=%s wa_id=%s", agency_id, wa_id)
    else:
        await _notify_agency_of_feedback(conversation, agency_id, wa_id, rating, comment)
    await _send_reply_via_channel(channel, wa_id, kind="text", text=FEEDBACK_THANKS)


async def _resolve_booking_offer(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, reply_text: str) -> None:
    choice = parse_booking_choice(reply_text)
    await repo.set_whatsapp_conversation_booking_offer(conversation["id"], False)

    if choice is None:
        # Not a clear yes/no to the offer — treat it as an ordinary
        # follow-up turn instead of forcing a choice that wasn't made.
        await _run_ai_and_reply(conversation, channel, agency_id, wa_id, visitor_id, reply_text)
        return

    if choice == "agent" or not settings.paddle_enabled or not conversation["lead_id"]:
        await _hand_off(
            conversation, channel, agency_id, wa_id, "booking_request",
            "Perfect — one of our travel agents will reach out shortly to complete your booking and take payment.",
        )
        return

    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"])
    graph = get_graph()
    config = {"configurable": {"thread_id": str(conversation["thread_id"])}}
    snapshot = await graph.aget_state(config)
    values = snapshot.values or {}
    flight = values.get("selected_flight") or {}
    hotel = values.get("selected_hotel") or {}
    agency = await repo.get_agency(agency_id)

    if lead is None or (float(flight.get("price") or 0) + float(hotel.get("price") or 0)) <= 0 or agency is None:
        await _hand_off(
            conversation, channel, agency_id, wa_id, "pricing_unavailable",
            "I couldn't work out a final price for this trip — let me connect you with an agent instead.",
        )
        return

    # Never charge a price that was only true when the options were first
    # shown: fares expire and move. Re-check the live fare with the provider.
    status, live_offer, live = await _check_flight(flight)
    if status == "expired":
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="That fare is no longer available — airlines change prices quickly. Let me find you fresh flight options. 🔄",
        )
        await _resolve_itinerary_review(conversation, channel, agency_id, wa_id, visitor_id, "change flight")
        return
    if status == "unavailable":
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I can't confirm the live fare with the airline right now, so I won't take payment yet. "
                 "Please try again in a few minutes, or reply *agent* and a travel agent will complete this with you.",
        )
        await repo.set_whatsapp_conversation_booking_offer(conversation["id"], True)
        return
    if status == "changed":
        old_price = float(flight.get("price") or 0)
        await graph.aupdate_state(config, {"selected_flight": {**flight, "price": f"{live:.2f}"}})
        flight = {**flight, "price": f"{live:.2f}"}
        await repo.set_whatsapp_conversation_booking_offer(conversation["id"], True)
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text=f"The airline's fare has changed from {flight.get('currency', 'USD')} {old_price:,.2f} to "
                 f"{flight.get('currency', 'USD')} {live:,.2f}. Reply *book* to continue at the new price, "
                 f"or *agent* to talk it over with a travel agent.",
        )
        return

    hotel_note = ""
    if hotel:
        h_status, h_live = await hotels_tool.revalidate_hotel(hotel)
        if h_status == "changed":
            await graph.aupdate_state(config, {"selected_hotel": {**hotel, "price": f"{h_live:.2f}"}})
            hotel = {**hotel, "price": f"{h_live:.2f}"}
            hotel_note = f"Heads up: the hotel's rate is now {hotel.get('currency', 'USD')} {h_live:,.2f}."
        elif h_status == "expired":
            hotel_note = "The hotel rate you were shown is no longer available — your travel agent will find you a replacement."
        elif h_status == "unavailable":
            hotel_note = "I couldn't re-check the hotel rate just now — your travel agent will confirm it."
        elif h_status == "unverified":
            hotel_note = "Your travel agent will confirm the hotel rate with you."
    # A real, live flight: collect the passenger details in chat and book it end
    # to end. (A hotel-only trip, or sample data, falls through to a payment
    # link that an agent completes.)
    if live_offer is not None and live_offer.get("offer_id"):
        await _start_passenger_details(
            conversation, channel, agency_id, wa_id, agency, lead, flight, live_offer, hotel,
            (values.get("trip_request") or {}).get("destination") or "your trip", hotel_note,
        )
        return

    currency = (flight.get("currency") or hotel.get("currency") or "USD").upper()
    quote = await quote_for_agency(agency, product="combined", provider_base=float(flight.get("price") or 0) + float(hotel.get("price") or 0), currency=currency)
    try:
        booking_attempts.check(f"wa:{agency_id}:{wa_id}", (lead or {}).get("email"))
        amount_cents, currency = validated_amount_cents(f"{quote.customer_facing:.2f}", currency)
    except HTTPException as e:  # rate limit or an out-of-bounds amount
        await _send_reply_via_channel(channel, wa_id, kind="text", text=str(e.detail))
        return

    destination = (values.get("trip_request") or {}).get("destination") or "your trip"
    try:
        _gateway, _ref, url = await payments.create_booking_payment(
            lead, agency, amount_cents=amount_cents, currency=currency, description=f"Trip to {destination}",
        )
    except payments.PaymentsUnavailable:
        logger.exception("failed to create the booking payment for lead_id=%s", conversation["lead_id"])
        await _hand_off(conversation, channel, agency_id, wa_id, "booking_request",
                        "I couldn't start the payment just now, so I've asked a travel agent to take payment and finish your booking.")
        return
    if not url:
        await _hand_off(conversation, channel, agency_id, wa_id, "booking_request",
                        "I can't send a payment link from here right now, so I've asked a travel agent to take payment and finish your booking.")
        return
    await booking_records.record_checkout(
        lead=lead, agency=agency, transaction_id=_ref, product="combined", channel="whatsapp", quote=quote,
        details={"description": f"Trip to {destination}", "destination": destination}, total_cents=amount_cents, currency=currency,
    )

    parts = [f"Flight {currency} {float(flight.get('price') or 0):,.2f}"] if flight else []
    if hotel:
        parts.append(f"Hotel {currency} {float(hotel.get('price') or 0):,.2f}")
    if quote.agency_markup:
        parts.append(f"Service fee {currency} {quote.agency_markup:,.2f}")
    note = f"\n{hotel_note}" if hotel_note else ""
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text=(
            f"Here's your total for {destination}: *{currency} {quote.customer_facing:,.2f}*\n"
            f"({' + '.join(parts)})\n{note}\n"
            f"Pay securely by card to confirm: {url}\n\n"
            "This is a payment link only — nothing is booked until payment goes through."
        ).replace("\n\n\n", "\n\n"),
    )


async def _check_flight(flight: dict) -> tuple[str, dict | None, float | None]:
    """Checks the selected flight's CURRENT fare with the provider. Returns
    (status, live offer, live price): 'ok' within BOOKING_PRICE_TOLERANCE_BPS,
    'changed' when it moved more, 'expired' when the offer is gone,
    'unavailable' when the provider can't be reached. Sample offers (no live
    provider) and flights with no offer id are 'ok' as shown, with no offer."""
    offer_id = str(flight.get("offer_id") or "")
    if not offer_id or offer_id.lower().startswith("mock"):
        return "ok", None, float(flight.get("price") or 0)
    try:
        live_offer = await flights_tool.get_offer(offer_id)
    except Exception:  # noqa: BLE001 — provider down: don't guess, don't charge
        logger.exception("could not re-check flight offer %s before payment", offer_id)
        return "unavailable", None, None
    if live_offer is None:
        return "expired", None, None
    live = float(live_offer.get("price") or 0)
    shown = float(flight.get("price") or 0)
    if live <= 0:
        return "unavailable", None, None
    if shown > 0 and abs(live - shown) / shown * 10_000 > settings.booking_price_tolerance_bps:
        return "changed", live_offer, live
    return "ok", live_offer, live


async def _revalidate_flight(flight: dict) -> tuple[str, float | None]:
    status, _offer, live = await _check_flight(flight)
    return status, live


def _public_web_base() -> str | None:
    return payments.public_web_base()


def _sealed(draft: dict) -> str:
    return wa_booking.seal(draft)


async def _save_draft(conversation: dict, stage: str, draft: dict) -> None:
    await repo.set_whatsapp_booking_draft(conversation["id"], stage=stage, sealed_draft=_sealed(draft))
    conversation["booking_stage"] = stage


async def _clear_booking(conversation: dict) -> None:
    await repo.set_whatsapp_booking_draft(conversation["id"], stage=None, sealed_draft=None)
    conversation["booking_stage"] = None


async def _start_passenger_details(
    conversation: dict, channel: dict, agency_id: int, wa_id: str, agency: dict, lead: dict,
    flight: dict, live_offer: dict, hotel: dict, destination: str, hotel_note: str = "",
) -> None:
    currency = (live_offer.get("currency") or flight.get("currency") or "USD").upper()
    quote = await quote_for_agency(agency, product="flight", provider_base=float(live_offer.get("price") or 0), currency=currency, supplier_tax=live_offer.get("tax_price"))
    draft = wa_booking.new_draft(
        offer_id=live_offer["offer_id"], passenger_ids=list(live_offer.get("passenger_ids") or []),
        need_passport=bool(live_offer.get("passport_required")), quote=quote.to_dict(),
        email=(lead or {}).get("email"), phone="+" + "".join(ch for ch in wa_id if ch.isdigit()),
        currency=currency, destination=destination,
    )
    if not draft["passenger_ids"]:
        await _hand_off(conversation, channel, agency_id, wa_id, "booking_request",
                        "I need a travel agent to finish this booking with you — they'll be in touch shortly.")
        return
    await _save_draft(conversation, "details", draft)
    n = len(draft["passenger_ids"])
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text=(
            f"Let's book your flight! ✈️ I need details for {'the traveller' if n == 1 else f'all {n} travellers'}, "
            "exactly as they appear on the passport. Your details are encrypted and used only for this booking. "
            "Type *cancel* at any time to stop.\n"
            + (f"\n{hotel_note}\n" if hotel_note else "") + "\n" + wa_booking.current_prompt(draft)
        ),
    )


async def _continue_booking(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, msg: dict, text: str) -> None:
    stage_at = conversation.get("booking_stage_at")
    if stage_at and stage_at < datetime.now(timezone.utc) - timedelta(hours=2):
        await _clear_booking(conversation)
        await _send_reply_via_channel(channel, wa_id, kind="text",
                                      text="That booking was left open for a while, so I've cleared the details for your privacy. Say *book it* whenever you're ready to start again.")
        return
    draft = wa_booking.unseal(await repo.get_whatsapp_booking_draft(conversation["id"]))
    if draft is None:
        await _clear_booking(conversation)
        await _send_reply_via_channel(channel, wa_id, kind="text", text="I lost track of that booking — let's start it again. Say *book it* when you're ready.")
        return
    stage = conversation["booking_stage"]
    is_button = msg["kind"] == "button"
    bid = msg.get("button_id") if is_button else None

    if (not is_button and wa_booking.CANCEL_RE.match(text)) or bid == "bk_cancel":
        await _clear_booking(conversation)
        await _send_reply_via_channel(channel, wa_id, kind="text", text="No problem — I've cleared those details and nothing has been booked or charged. Type *menu* for options.")
        return

    if stage == "confirm":
        if bid == "bk_confirm" or (not is_button and wa_booking.CONFIRM_RE.match(text)):
            await _finalize_booking(conversation, channel, agency_id, wa_id, draft)
            return
        if bid == "bk_edit" or (not is_button and wa_booking.EDIT_RE.match(text)):
            fresh = wa_booking.new_draft(
                offer_id=draft["offer_id"], passenger_ids=draft["passenger_ids"], need_passport=draft["need_passport"],
                quote=draft["quote"], email=draft["email"], phone=draft["phone"], currency=draft["currency"], destination=draft["destination"],
            )
            await _save_draft(conversation, "details", fresh)
            await _send_reply_via_channel(channel, wa_id, kind="text", text="Okay, let's go through them again.\n\n" + wa_booking.current_prompt(fresh))
            return
        await _send_buttons(channel, wa_id, "Shall I take payment with these details?",
                            [("bk_confirm", "Confirm & pay"), ("bk_edit", "Edit details"), ("bk_cancel", "Cancel")])
        return

    if is_button:  # a menu tap in the middle of details — keep them in the flow
        await _send_reply_via_channel(channel, wa_id, kind="text", text=wa_booking.current_prompt(draft))
        return
    value, error = wa_booking.validate_answer(draft["field"], text)
    if error:
        await _send_reply_via_channel(channel, wa_id, kind="text", text=f"{error}\n\n{wa_booking.current_prompt(draft)}")
        return
    draft = wa_booking.record_answer(draft, value)
    if draft["field"] is not None:
        await _save_draft(conversation, "details", draft)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=wa_booking.current_prompt(draft))
        return
    await _save_draft(conversation, "confirm", draft)
    await _send_buttons(channel, wa_id, wa_booking.summary_text(draft),
                        [("bk_confirm", "Confirm & pay"), ("bk_edit", "Edit details"), ("bk_cancel", "Cancel")])


async def _finalize_booking(conversation: dict, channel: dict, agency_id: int, wa_id: str, draft: dict) -> None:
    from pydantic import ValidationError

    agency = await repo.get_agency(agency_id)
    lead = await repo.get_agency_lead(agency_id, conversation["lead_id"]) if conversation.get("lead_id") else None
    if agency is None or lead is None:
        await _clear_booking(conversation)
        await _hand_off(conversation, channel, agency_id, wa_id, "booking_request",
                        "I couldn't finish setting up the payment, so I've asked a travel agent to complete this with you.")
        return

    # The fare may have moved while the customer typed their details.
    quote = draft["quote"]
    status, live_offer, live = await _check_flight({"offer_id": draft["offer_id"], "price": quote["provider_base"]})
    if status == "expired":
        await _clear_booking(conversation)
        await _send_reply_via_channel(channel, wa_id, kind="text", text="That fare is no longer available — airlines change prices quickly. Let me find you fresh flight options. 🔄")
        await _resolve_itinerary_review(conversation, channel, agency_id, wa_id, "", "change flight")
        return
    if status == "unavailable":
        await _send_reply_via_channel(channel, wa_id, kind="text",
                                      text="I can't confirm the live fare with the airline right now, so I won't take payment yet. Reply *confirm* in a minute to try again, or *cancel*.")
        return
    if status == "changed":
        new_quote = (await quote_for_agency(agency, product="flight", provider_base=live, currency=draft["currency"])).to_dict()
        old_total = quote["customer_facing"]
        draft["quote"] = new_quote
        await _save_draft(conversation, "confirm", draft)
        await _send_buttons(
            channel, wa_id,
            f"The airline's fare changed: your total is now {draft['currency']} {new_quote['customer_facing']:,.2f} (was {old_total:,.2f}). Shall I continue at the new price?",
            [("bk_confirm", "Confirm & pay"), ("bk_edit", "Edit details"), ("bk_cancel", "Cancel")],
        )
        return

    try:
        passengers = wa_booking.build_passengers(draft)
        amount_cents, currency = validated_amount_cents(f"{quote['customer_facing']:.2f}", draft["currency"])
        booking_attempts.check(f"wa:{agency_id}:{wa_id}", draft.get("email"))
    except ValidationError:
        fresh = wa_booking.new_draft(
            offer_id=draft["offer_id"], passenger_ids=draft["passenger_ids"], need_passport=draft["need_passport"], quote=draft["quote"],
            email=draft["email"], phone=draft["phone"], currency=draft["currency"], destination=draft["destination"],
        )
        await _save_draft(conversation, "details", fresh)
        await _send_reply_via_channel(channel, wa_id, kind="text", text="One of those details didn't pass the airline's checks, so let's go through them again.\n\n" + wa_booking.current_prompt(fresh))
        return
    except HTTPException as e:
        await _send_reply_via_channel(channel, wa_id, kind="text", text=str(e.detail))
        return

    if draft.get("email") and not lead.get("email"):
        try:
            await repo.set_lead_email(agency_id, lead["id"], draft["email"])
        except Exception:  # noqa: BLE001 — the email is only a convenience copy
            logger.exception("could not save the customer's email on the lead")

    description = f"Flight to {draft['destination']}"
    gateway, session_ref, url = None, None, None
    try:
        gateway, session_ref, url = await payments.create_booking_payment(
            lead, agency, amount_cents=amount_cents, currency=currency, description=description,
        )
    except payments.PaymentsUnavailable:
        logger.exception("could not create the payment for lead_id=%s", lead["id"])
        await _send_reply_via_channel(channel, wa_id, kind="text", text="I couldn't start the payment just now. Your details are saved — reply *confirm* to try again.")
        return
    if gateway is None or not url:
        await _clear_booking(conversation)
        await _hand_off(conversation, channel, agency_id, wa_id, "booking_request",
                        "I can't send a payment link from here right now, so I've asked a travel agent to take payment and finish your booking.")
        return

    try:
        await repo.create_flight_order_request(
            agency_id, lead["id"], draft["offer_id"], draft["passenger_ids"],
            f"{quote['provider_base']:.2f}", currency, passengers,
            payment_gateway=gateway,
            payment_reference=session_ref,
            revalidated_amount=f"{live:.2f}" if live else None, revalidated_currency=currency,
            customer_facing_amount=f"{quote['customer_facing']:.2f}", agency_markup_amount=f"{quote['agency_markup']:.2f}",
            platform_fee_amount=f"{quote['platform_fee']:.2f}", markup_bps=quote["markup_bps"], platform_fee_bps=quote["platform_fee_bps"],
            tax_amount=f"{quote['tax']:.2f}", payment_fee_amount=f"{quote['payment_fee']:.2f}",
        )
    except Exception:  # noqa: BLE001 — never send a payment link that can't be matched to a booking
        logger.exception("could not save the booking record for lead_id=%s", lead["id"])
        await _send_reply_via_channel(channel, wa_id, kind="text", text="I couldn't save your booking just now, so I haven't taken any payment. Reply *confirm* to try again.")
        return
    await booking_records.sync_booking(session_ref, channel="whatsapp", product="flight", details={"description": description, "destination": draft.get("destination")})

    await _clear_booking(conversation)  # the identity details now live (encrypted) on the booking record only
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text=(
            f"Thank you! Your total is *{currency} {quote['customer_facing']:,.2f}* for the flight.\n"
            f"Pay securely by card here: {url}\n\n"
            "As soon as the payment goes through I'll issue the tickets and send you your booking reference. "
            "Nothing is booked or charged until then. Your travel agent will follow up about the hotel separately."
        ),
    )


async def _send_reply_via_channel(
    channel: dict, wa_id: str, *, kind: str, text: str | None = None, payload: dict | None = None,
) -> None:
    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        if kind == "menu":
            await send_list_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=_MENU_GREETING, button_label=_MENU_BUTTON_LABEL, rows=_MENU_ROWS,
            )
        elif kind == "styles":
            await send_list_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=_STYLE_PROMPT, button_label=_STYLE_BUTTON_LABEL, rows=_STYLE_ROWS,
            )
        elif kind == "itinerary_review":
            await send_list_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=_ITINERARY_REVIEW_PROMPT, button_label="Choose an option", rows=_ITINERARY_REVIEW_ROWS,
            )
        elif kind == "booking_offer":
            await send_button_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=_BOOKING_OFFER_PROMPT, buttons=_BOOKING_OFFER_BUTTONS,
            )
        elif kind == "selection" and payload is not None:
            rows = selection_list_rows(payload)
            if not rows:
                raise WhatsAppSendError("no selectable options in payload")
            question = str(payload.get("question") or "Please choose one:")
            button_label = "Flights" if payload.get("type") == "flight_selection" else "Hotels"
            # The list rows only fit a line of detail each, so the full
            # breakdown (airline, flight number, times, duration, stops,
            # bags, price) goes in a message sent just before the list.
            # One message when it fits: the details and the question together
            # in the list's own body, so nothing is repeated or disconnected.
            combined = wa_format.selection_body(payload, question)
            detail = None if combined else wa_format.options_message(payload)
            if detail:
                await send_text_message(
                    phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id, text=detail,
                )
            await send_list_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=combined or question, button_label=button_label, rows=rows,
            )
        else:
            await send_text_message(phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id, text=text or "")
    except (WhatsAppSendError, ValueError):
        logger.exception("failed to send WhatsApp %s to agency_id=%s wa_id=%s", kind, channel["agency_id"], wa_id)
        if kind == "selection" and payload is not None:
            # The interactive list failed (malformed rows, API hiccup) —
            # fall back to the plain-text numbered-list rendering so the
            # traveler still gets a reply instead of nothing at all.
            try:
                access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
                await send_text_message(
                    phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                    text=format_interrupt_message(payload),
                )
            except (WhatsAppSendError, ValueError):
                logger.exception(
                    "WhatsApp selection fallback text also failed for agency_id=%s wa_id=%s",
                    channel["agency_id"], wa_id,
                )


def _event_kinds(payload: dict) -> str:
    """Field names of a webhook payload's changes, for logging — never the
    payload itself, which carries phone numbers and message text."""
    try:
        return ",".join(sorted({c.get("field", "?") for e in payload.get("entry", []) for c in e.get("changes", [])})) or "none"
    except (AttributeError, TypeError):
        return "unparseable"


_conversation_locks: dict[tuple, asyncio.Lock] = {}
_background_tasks: set[asyncio.Task] = set()


def _conversation_lock(key: tuple) -> asyncio.Lock:
    if len(_conversation_locks) > 5000:  # bounded: drop locks nobody holds
        for k in [k for k, lock in _conversation_locks.items() if not lock.locked()]:
            _conversation_locks.pop(k, None)
    return _conversation_locks.setdefault(key, asyncio.Lock())


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _background_tasks.add(task)  # keep a reference so it isn't garbage-collected mid-run
    task.add_done_callback(_background_tasks.discard)


async def _guarded_handle(msg: dict) -> None:
    # Cross-instance ordering: with Redis this holds across every backend
    # instance; without it, it is the in-process lock (single instance only).
    message_id = msg.get("message_id")
    async with cache.distributed_lock(f"wa:{msg.get('phone_number_id')}:{msg.get('wa_id')}", ttl=300, wait=120):
        if message_id and not await repo.begin_whatsapp_inbox(message_id):
            return  # finished meanwhile (or out of attempts) — never answer twice
        try:
            await _handle_message(msg)
        except Exception as exc:  # noqa: BLE001 — a failed message must never become an unhandled task error
            _reply, cid, _info = describe(exc, "en")
            if message_id:
                await repo.finish_whatsapp_inbox(message_id, error=f"{type(exc).__name__} (ref {cid})")
        else:
            if message_id:
                await repo.finish_whatsapp_inbox(message_id)


async def whatsapp_inbox_recovery_loop(interval_seconds: float = 30.0) -> None:
    """Replays inbound messages that were saved but never finished (a crash
    or restart mid-turn). Runs on every instance; the database hands each
    message to exactly one of them."""
    while True:
        try:
            await asyncio.sleep(interval_seconds)
            for msg in await repo.claim_stale_whatsapp_inbox():
                logger.warning("replaying unfinished WhatsApp message %s", msg.get("message_id"))
                _spawn(_guarded_handle(msg))
            await repo.purge_old_whatsapp_inbox()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 — the loop must survive a bad tick
            logger.exception("WhatsApp inbox recovery tick failed")


async def _acknowledge(msg: dict, channel: dict) -> None:
    """Read receipt + typing indicator the moment a message is accepted."""
    if not msg.get("message_id"):
        return
    try:
        await send_read_receipt(
            phone_number_id=channel["phone_number_id"], access_token=crypto.decrypt_secret(channel["access_token_encrypted"]),
            message_id=msg["message_id"],
        )
    except Exception:  # noqa: BLE001 — cosmetic only
        logger.debug("read receipt failed", exc_info=True)


async def _notify_slow_down(channel: dict, wa_id: str) -> None:
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text="You're sending messages very quickly — give me a moment to catch up and I'll answer them in order. 🙏",
    )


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
    for update in parse_status_updates(payload):
        await _record_delivery_status(update, raw_body, x_hub_signature_256)
    messages = parse_inbound_messages(payload)
    if not messages:
        # Delivery/read/failed status updates and other event types Meta
        # sends through this same webhook arrive here — not acted on (no
        # lead/thread is tied to a status update), but logged in full so a
        # "why didn't my message arrive" question can be answered from
        # this app's own logs instead of guessing.
        # Event types only — status payloads carry the recipient's phone number.
        logger.info("WhatsApp webhook received a non-message event (%s)", _event_kinds(payload))

    for msg in messages:
        channel = await repo.get_whatsapp_channel_by_phone_number_id(msg["phone_number_id"])
        if channel is None:
            continue
        if channel["app_secret_encrypted"]:
            app_secret = crypto.decrypt_secret(channel["app_secret_encrypted"])
            if not verify_signature(app_secret, raw_body, x_hub_signature_256):
                logger.warning("WhatsApp signature mismatch for phone_number_id=%s — message dropped", msg["phone_number_id"])
                continue
        elif settings.environment == "production":
            # Without the app secret the payload can't be authenticated, so
            # anyone who learns the webhook URL could forge a traveler's
            # message. Refuse rather than trust it.
            logger.error(
                "WhatsApp channel %s has no app secret stored — unsigned message dropped. Add it in the channel settings.",
                msg["phone_number_id"],
            )
            continue
        # Meta redelivers a message it didn't get a fast 200 for — claim the
        # provider message id so a retry never runs the turn twice.
        message_id = msg.get("message_id")
        if message_id and not await repo.enqueue_whatsapp_inbox(message_id, msg):
            logger.info("WhatsApp message %s already processed — duplicate delivery ignored", message_id)
            continue
        # One customer can't flood a conversation (cost and abuse control).
        allowed, count = await ratelimit.allow(
            "wa_customer", f"{channel['agency_id']}:{msg['wa_id']}", settings.customer_msgs_per_minute, 60,
        )
        if not allowed:
            logger.warning("WhatsApp customer rate limit hit for agency_id=%s", channel["agency_id"])
            if count == settings.customer_msgs_per_minute + 1:
                _spawn(_notify_slow_down(channel, msg["wa_id"]))
            continue
        _spawn(_acknowledge(msg, channel))
        # Handled in the background so this webhook answers 200 immediately
        # (an AI turn can take many seconds, and a slow reply is exactly what
        # makes Meta retry), serialised per conversation so a customer's
        # rapid-fire messages are processed one at a time, in order.
        _spawn(_guarded_handle(msg))

    # Meta only cares about 2xx vs. not — it retries on anything else,
    # which would re-run an already-handled message. Always 200 once
    # parsing itself succeeded; per-message failures are logged, not
    # surfaced as a webhook-level error.
    return {"status": "ok"}


async def _auto_send_lowest_proposal(conversation: dict, channel: dict, agency_id: int, wa_id: str) -> None:
    """Called when a traveler asked for a custom proposal and no human
    agent actually replied in time (see list_stale_custom_proposal_requests)
    — generates the real budget-tier proposal from whatever flights/hotels
    the AI already found for this thread's most recent trip search and
    sends it as a PDF link, reusing the exact pipeline the dashboard's
    "Generate proposals" / "Send" buttons use (see
    routers/agency.send_lead_proposal), instead of leaving the traveler
    waiting indefinitely for a human who may be unavailable."""
    fallback_text = (
        "Thanks for your patience! I don't have quite enough flight/hotel details yet to put together "
        "a proposal myself — one of our agents will follow up with you personally as soon as they can."
    )
    searches = await repository.list_trip_searches(conversation["thread_id"])
    search = next((s for s in searches if s.get("flights_result") or s.get("hotels_result")), None)
    if search is None:
        await _send_reply_via_channel(channel, wa_id, kind="text", text=fallback_text)
        return

    trip = search.get("trip_request") or {}
    destination = trip.get("destination") or "your trip"
    try:
        tiers = await proposals.generate_proposals(
            destination=destination, duration_days=trip.get("duration_days") or 1,
            start_date=trip.get("start_date"), end_date=trip.get("end_date"), adults=trip.get("adults"),
            flights_result=search.get("flights_result"), hotels_result=search.get("hotels_result"),
        )
    except Exception:  # noqa: BLE001 — never let proposal generation crash the sweep
        logger.exception("auto proposal generation failed for agency_id=%s wa_id=%s", agency_id, wa_id)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=fallback_text)
        return
    if not tiers:
        await _send_reply_via_channel(channel, wa_id, kind="text", text=fallback_text)
        return

    proposal = tiers[0]  # cheapest ("Budget") tier — _build_tiers always puts it first
    agency = await repo.get_agency(agency_id)
    if agency is None:
        await _send_reply_via_channel(channel, wa_id, kind="text", text=fallback_text)
        return

    try:
        logo_bytes = await storage.fetch_bytes(agency.get("logo_url"))
        pdf_bytes = proposal_pdf.build_proposal_pdf(
            agency=agency, destination=destination, proposal=proposal, logo_bytes=logo_bytes,
        )
        url = storage.save_bytes(
            pdf_bytes, content_type="application/pdf", category=f"proposal-{conversation['lead_id']}",
            filename_hint=f"{proposal['label'].lower()}-proposal.pdf",
        )
    except Exception:  # noqa: BLE001 — a PDF/upload failure must still let the traveler see *something*
        logger.exception("auto proposal PDF build/upload failed for agency_id=%s wa_id=%s", agency_id, wa_id)
        await _send_reply_via_channel(channel, wa_id, kind="text", text=fallback_text)
        return

    text = (
        f"Thanks for your patience! Here's your {proposal['label'].lower()} proposal for {destination}: {proposal['title']}\n"
        f"Total: {proposal['currency']} {proposal['total_price']:,.2f}\n\n"
        f"View the full proposal (flights, hotel, day-by-day plan): {url}"
    )
    await _send_reply_via_channel(channel, wa_id, kind="text", text=text)
    await repository.add_message(
        conversation["thread_id"], "assistant", text,
        metadata={"sent_by": "ai_auto_proposal", "proposal_pdf_url": url},
    )
    try:
        await ws_manager.manager.broadcast(agency_id, {"type": "whatsapp_message", "wa_id": wa_id})
    except Exception:  # noqa: BLE001
        logger.exception("failed to broadcast whatsapp_message event for auto proposal")


async def _log_auto_release(conversation: dict, agency_id: int, reason: str) -> None:
    try:
        await repo.record_whatsapp_conversation_event(
            agency_id, conversation["id"], "handoff", "human", "ai", reason, "system",
        )
    except Exception:  # noqa: BLE001 — the audit row must never block the customer's reply
        logger.warning("could not record the takeover release", exc_info=True)


async def run_whatsapp_takeover_sweep() -> None:
    """One pass of the proactive takeover release: every conversation
    stuck in human_takeover with the traveler's last message unanswered
    for settings.whatsapp_takeover_auto_release_minutes gets handed back
    to the AI *right now*, which replies to that same unanswered message —
    unlike the reactive check in _handle_message_for_channel, this doesn't
    need the traveler to send anything new. Separately, any conversation
    where a traveler specifically asked for a custom proposal and no human
    agent has actually replied gets a real auto-generated proposal instead
    (see _auto_send_lowest_proposal) rather than just generic AI chat.
    Called on a timer from app.main's lifespan (see
    whatsapp_takeover_sweep_loop); also callable directly (e.g. from a test
    or an ops script)."""
    minutes = settings.whatsapp_takeover_auto_release_minutes
    if minutes <= 0:
        return

    stale_proposals = await repo.list_stale_custom_proposal_requests(minutes)
    for row in stale_proposals:
        try:
            await repo.set_whatsapp_conversation_awaiting_custom_proposal(row["id"], False)
            await repo.set_whatsapp_conversation_takeover(row["agency_id"], row["lead_id"], False)
            logger.info(
                "Auto-sending proposal (proactive sweep) for agency_id=%s wa_id=%s",
                row["agency_id"], row["wa_id"],
            )
            channel = {
                "agency_id": row["agency_id"],
                "phone_number_id": row["phone_number_id"],
                "access_token_encrypted": row["access_token_encrypted"],
            }
            await _auto_send_lowest_proposal({**row, "human_takeover": False}, channel, row["agency_id"], row["wa_id"])
        except Exception:  # noqa: BLE001 — one stuck conversation must never block the rest of the sweep
            logger.exception(
                "failed to auto-send proposal for agency_id=%s wa_id=%s", row.get("agency_id"), row.get("wa_id"),
            )

    # An agent who replied and then went quiet: the AI takes the chat back, and answers
    # the customer right away if their last message is still waiting.
    for row in await repo.list_agent_inactive_takeovers(minutes):
        try:
            await repo.set_whatsapp_conversation_takeover(row["agency_id"], row["lead_id"], False)
            await _log_auto_release(row, row["agency_id"], "agent_inactive")
            if row["last_message_role"] == "user":
                channel = {
                    "agency_id": row["agency_id"], "phone_number_id": row["phone_number_id"],
                    "access_token_encrypted": row["access_token_encrypted"],
                }
                await _run_ai_and_reply(
                    {**row, "human_takeover": False}, channel, row["agency_id"], row["wa_id"], f"wa-{row['wa_id']}",
                    row["last_message_content"], skip_user_message_record=True,
                )
        except Exception:  # noqa: BLE001
            logger.exception("failed to hand a quiet agent's chat back to the AI for agency_id=%s", row.get("agency_id"))

    stale = await repo.list_stale_whatsapp_takeovers(minutes)
    for row in stale:
        try:
            await repo.set_whatsapp_conversation_takeover(row["agency_id"], row["lead_id"], False)
            logger.info(
                "Auto-releasing human takeover (proactive sweep) for agency_id=%s wa_id=%s",
                row["agency_id"], row["wa_id"],
            )
            channel = {
                "agency_id": row["agency_id"],
                "phone_number_id": row["phone_number_id"],
                "access_token_encrypted": row["access_token_encrypted"],
            }
            conversation = {**row, "human_takeover": False}
            visitor_id = f"wa-{row['wa_id']}"
            await _run_ai_and_reply(
                conversation, channel, row["agency_id"], row["wa_id"], visitor_id,
                row["last_message_content"], skip_user_message_record=True,
            )
        except Exception:  # noqa: BLE001 — one stuck conversation must never block the rest of the sweep
            logger.exception(
                "failed to auto-release WhatsApp takeover for agency_id=%s wa_id=%s",
                row.get("agency_id"), row.get("wa_id"),
            )


_ABANDONMENT_NUDGE_TEXT = (
    "👋 Just checking in — still planning your trip? I'm here whenever you're ready, "
    "just send me a message and we'll pick up right where we left off."
)


async def run_whatsapp_abandonment_sweep() -> None:
    """One pass of the drop-off recovery sweep: every conversation where
    the AI's last reply has gone completely unanswered for
    settings.whatsapp_abandonment_nudge_minutes gets one gentle "still
    there?" message — real outbound re-engagement, unlike
    run_whatsapp_takeover_sweep above (which only ever acts on a
    conversation already stuck waiting on a human). See
    repo.list_abandoned_whatsapp_conversations for exactly which
    conversations qualify and why. Called on the same timer as the
    takeover sweep (see whatsapp_takeover_sweep_loop)."""
    minutes = settings.whatsapp_abandonment_nudge_minutes
    if minutes <= 0:
        return

    abandoned = await repo.list_abandoned_whatsapp_conversations(minutes, settings.whatsapp_abandonment_nudge_max_age_days)
    for row in abandoned:
        try:
            channel = {
                "agency_id": row["agency_id"],
                "phone_number_id": row["phone_number_id"],
                "access_token_encrypted": row["access_token_encrypted"],
            }
            wa_text.set_lang(row.get("language") or "en")
            await _send_reply_via_channel(channel, row["wa_id"], kind="text", text=_ABANDONMENT_NUDGE_TEXT)
            await repo.mark_whatsapp_abandonment_nudge_sent(row["id"])
            logger.info(
                "Sent abandonment nudge (proactive sweep) for agency_id=%s wa_id=%s",
                row["agency_id"], row["wa_id"],
            )
        except Exception:  # noqa: BLE001 — one stuck conversation must never block the rest of the sweep
            logger.exception(
                "failed to send WhatsApp abandonment nudge for agency_id=%s wa_id=%s",
                row.get("agency_id"), row.get("wa_id"),
            )


async def whatsapp_takeover_sweep_loop(interval_seconds: int = 60) -> None:
    """Runs run_whatsapp_takeover_sweep() and run_whatsapp_abandonment_sweep()
    forever, once per interval. Started as a background task in
    app.main's lifespan and cancelled on shutdown — either sweep failing
    is logged and never kills the loop or blocks the other sweep."""
    while True:
        try:
            await run_whatsapp_takeover_sweep()
        except Exception:  # noqa: BLE001
            logger.exception("WhatsApp takeover sweep failed")
        try:
            await run_whatsapp_abandonment_sweep()
        except Exception:  # noqa: BLE001
            logger.exception("WhatsApp abandonment sweep failed")
        try:
            await run_whatsapp_feedback_sweep()
        except Exception:  # noqa: BLE001
            logger.exception("WhatsApp feedback sweep failed")
        await asyncio.sleep(interval_seconds)
