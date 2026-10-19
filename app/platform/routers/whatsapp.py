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
from app.platform import crypto, notifications, proposal_pdf, proposals, repo, storage, stripe_gateway, ws_manager
from app.platform.whatsapp_gateway import (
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
    reply_text_from_turn_result,
    selection_list_rows,
    send_button_menu,
    send_list_menu,
    send_text_message,
    transcribe_voice_note,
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
_SURPRISE_RE = re.compile(r"^\s*(surprise( me)?|anything|any|you choose|you decide|suggest( something)?)\s*[.!?]?\s*$", re.IGNORECASE)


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
    ("custom", "Request a custom proposal", "Have an agent tailor this for you"),
]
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
        idle_minutes = (
            await repo.whatsapp_takeover_idle_minutes(conversation["id"]) if auto_release_minutes > 0 else None
        )
        if idle_minutes is None or idle_minutes < auto_release_minutes:
            await repository.add_message(conversation["thread_id"], "user", display_text)
            return
        logger.info(
            "Auto-releasing human takeover for agency_id=%s wa_id=%s after %.1fmin idle",
            agency_id, wa_id, idle_minutes,
        )
        await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], False)
        conversation = {**conversation, "human_takeover": False}

    if msg["kind"] == "text" and _MENU_KEYWORDS_RE.match(display_text):
        # A bare "hi"/"hey"/"menu" etc. — checked before any gate below gets
        # a chance to misread it as an answer to whatever it's specifically
        # waiting for (this is what used to make "hi" get fed into the
        # itinerary-approval graph as revise feedback, which regenerated
        # the same itinerary and re-sent the same PDF-link message forever).
        # Clear every gate unconditionally and start fresh from the menu —
        # cheap no-ops for whichever ones weren't actually set.
        await repo.set_whatsapp_conversation_email_gate(conversation["id"], awaiting=False, pending_message=None)
        await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], False)
        await repo.set_whatsapp_conversation_awaiting_packages(conversation["id"], False)
        await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], False)
        await repo.set_whatsapp_conversation_booking_offer(conversation["id"], False)
        await repo.set_whatsapp_conversation_proposal_selection(conversation["id"], False)
        await repo.set_whatsapp_conversation_awaiting_feedback(conversation["id"], False)
        await repo.set_whatsapp_conversation_style_stage(conversation["id"], None)
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], True)
        await _send_reply_via_channel(channel, wa_id, kind="menu")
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
        # as it gets — ask for feedback right away instead of waiting for
        # them to also type a closing phrase.
        await _start_feedback_request(conversation, channel, wa_id)
        return

    if (
        msg["kind"] == "text" and is_closing_message(display_text)
        and not conversation["feedback_requested"] and not conversation["menu_pending"]
    ):
        await _start_feedback_request(conversation, channel, wa_id)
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
        elif style_stage in _STYLES:
            title, _desc, example = _STYLES[style_stage]
            message_for_ai = (
                example if _SURPRISE_RE.match(display_text)
                else f"{display_text}\n\n(This is a {title.lower()} trip — tailor the plan to that style.)"
            )
    elif conversation["menu_pending"]:
        await repo.set_whatsapp_conversation_menu_pending(conversation["id"], False)
        if msg["kind"] == "button":
            if msg["button_id"] == "talk_to_agent":
                await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
                await _send_reply_via_channel(
                    channel, wa_id, kind="text",
                    text="Of course — one of our travel agents will be with you shortly. 🙌",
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
            first_user_text = next((m["content"] for m in history if m["role"] == "user"), display_text)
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
            if len(display_text.split()) <= 6:
                history = await repository.list_messages(conversation["thread_id"])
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


async def _start_edit_booking_flow(conversation: dict, channel: dict, wa_id: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], True)
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text="No problem! What's your trip reference number? You'll find it at the top of your itinerary PDF — something like #42.",
    )


async def _resolve_edit_reference(conversation: dict, channel: dict, agency_id: int, wa_id: str, reply_text: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_reference(conversation["id"], False)
    match = _REFERENCE_RE.search(reply_text)
    if not match:
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I couldn't spot a reference number in that — could you send just the number, like 42? "
                 "Or tell me about the trip you'd like to plan instead.",
        )
        return

    search = await repository.get_trip_search(int(match.group()))
    # Ownership check: a trip reference only means anything within the
    # traveler's own WhatsApp thread — never let one traveler peek at or
    # edit another's trip just by guessing a number.
    if search is None or str(search["thread_id"]) != str(conversation["thread_id"]):
        await _send_reply_via_channel(
            channel, wa_id, kind="text",
            text="I couldn't find a trip with that reference number on this chat — mind double-checking it? "
                 "Or just tell me about the trip you'd like to plan or change.",
        )
        return

    trip = search.get("trip_request") or {}
    destination = trip.get("destination") or "your trip"
    if trip.get("start_date") and trip.get("end_date"):
        dates = f"{trip['start_date']} to {trip['end_date']}"
    elif trip.get("duration_days"):
        dates = f"{trip['duration_days']} days"
    else:
        dates = "dates not set yet"
    status_word = {
        "completed": "completed", "awaiting_human": "in progress",
        "pending": "in progress", "failed": "needs another look",
    }.get(search["status"], search["status"])
    await _send_reply_via_channel(
        channel, wa_id, kind="text",
        text=(
            f"Found it — trip #{search['id']}: {destination}, {dates} ({status_word}). "
            "Just tell me what you'd like to change — new dates, a different hotel, extra days, "
            "anything — and I'll take it from there."
        ),
    )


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
            result = await run_turn(thread_id, resume_value=resume_value, agency_id=agency_id, visitor_id=visitor_id)
        else:
            result = await run_turn(
                thread_id, message=message, agency_id=agency_id, visitor_id=visitor_id,
                skip_user_message_record=skip_user_message_record,
            )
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
            await repo.set_whatsapp_conversation_booking_offer(conversation["id"], True)
            await _send_reply_via_channel(channel, wa_id, kind="text", text=f"Your trip to {destination} is confirmed!")
            await _send_reply_via_channel(channel, wa_id, kind="booking_offer")
            return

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
    # Without this, a WhatsApp-originated plan never gets an "Open PDF" link
    # in the dashboard's Plans section — that button only ever checks
    # trip_searches.pdf_url, which otherwise only gets set by the web
    # widget's own download flow (see routers/public.py). Best-effort: a
    # failure here must never stop the traveler's reply from being sent.
    trip_search_id = payload.get("trip_search_id")
    if trip_search_id is not None:
        try:
            await repository.update_trip_search(trip_search_id, pdf_url=url)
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
    return f"Your itinerary is ready! View your flight, hotel and full day-by-day plan here:\n{url}"


async def _resolve_itinerary_review(conversation: dict, channel: dict, agency_id: int, wa_id: str, visitor_id: str, reply_text: str) -> None:
    choice = parse_itinerary_review_choice(reply_text)
    await repo.set_whatsapp_conversation_itinerary_review(conversation["id"], False)

    if choice == "custom":
        await repo.set_whatsapp_conversation_takeover(agency_id, conversation["lead_id"], True)
        await repo.set_whatsapp_conversation_awaiting_custom_proposal(conversation["id"], True)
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


async def _start_feedback_request(conversation: dict, channel: dict, wa_id: str) -> None:
    await repo.set_whatsapp_conversation_awaiting_feedback(conversation["id"], True)
    await _send_reply_via_channel(channel, wa_id, kind="text", text=FEEDBACK_PROMPT)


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
    await _send_reply_via_channel(channel, wa_id, kind="text", text=FEEDBACK_THANKS)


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
        _session_id, url = await stripe_gateway.create_lead_booking_checkout_session(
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
            await send_list_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id,
                body_text=question, button_label=button_label, rows=rows,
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
        await asyncio.sleep(interval_seconds)
