"""The travel agency's own dashboard API. Every query is scoped to the
signed-in user's agency_id (taken from their DB row via the auth
dependency — never from the request), so one agency can never read or
change another's data."""
import csv
import io
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Literal

import asyncpg
import httpx
import jwt
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse

from app.config import settings
from app.db import repository
from app.llm import LLMNotConfigured
from app.platform import (
    analytics, crypto, email_gateway, email_templates, notifications, package_copy, paddle_gateway,
    proposal_pdf, proposals, refunds, repo, storage, stripe_gateway, trip_plans, ws_manager,
)
from app.tools import flights as flights_tool
from app.platform.deps import AGENCY_ROLES, CurrentUser, require_agency_admin, require_agency_user, service_paused
from app.platform.schemas import (
    ActiveToggle,
    AgencySettingsUpdate,
    CheckoutRequest,
    CustomProposalCreate,
    CustomProposalUpdate,
    LeadUpdate,
    PackageAiCopyRequest,
    PackageCreate,
    PackageUpdate,
    ProposalAiAssistRequest,
    ProposalGenerateFromPlannerRequest,
    ProposalSend,
    ProposalSendAll,
    ProposalSendEmail,
    ProposalSendEmailRequest,
    ProposalSendWhatsAppRequest,
    ProposalTierSaveFromLeadRequest,
    ProposalTierSaveRequest,
    RefundRequestCreate,
    TeamMemberCreate,
    TripPlanAiFromTextRequest,
    TripPlanAiGenerateRequest,
    TripPlanCreate,
    TripPlanFromPlannerRequest,
    TripPlanItineraryAssistRequest,
    TripPlanSendEmailRequest,
    TripPlanSendWhatsAppRequest,
    TripPlanUpdate,
    TripSearchFollowUpRequest,
    WhatsAppRequestCreate,
    WhatsAppReplySend,
    WhatsAppTestMessage,
)
from app.platform.paddle_gateway import AlreadyPaidError, PaddleGatewayError
from app.platform.security import decode_access_token, hash_password
from app.platform.stripe_gateway import StripeGatewayError
from app.platform.whatsapp_gateway import WhatsAppSendError, send_post_booking_menu, send_template_message, send_text_message

logger = logging.getLogger("trip_planner.platform.agency")

router = APIRouter(prefix="/api/agency", tags=["agency"])

Days = Query(default=30, ge=1, le=365)


# --- realtime -----------------------------------------------------------------

@router.websocket("/ws")
async def agency_ws(ws: WebSocket, token: str = Query(default="")):
    """Push channel for WhatsApp activity — see ws_manager.py. Browsers
    can't attach an Authorization header to a WebSocket handshake, so the
    same JWT the dashboard already holds is passed as a query param
    instead; everything else about who this token belongs to is resolved
    the same way get_current_user does (DB role/active check, not just the
    token claims)."""
    try:
        claims = decode_access_token(token)
        user_id = int(claims["sub"])
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        await ws.close(code=4401)
        return

    user = await repo.get_user_auth_state(user_id)
    if user is None or not user["is_active"] or user["role"] not in AGENCY_ROLES or user["agency_id"] is None:
        await ws.close(code=4401)
        return

    agency_id = user["agency_id"]
    await ws_manager.manager.connect(agency_id, ws)
    try:
        while True:
            # This channel is server -> client only; any inbound frame is
            # just discarded (a client-side ping/keepalive, if any). The
            # loop's only real job is to block until the client disconnects.
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.manager.disconnect(agency_id, ws)


# --- overview & visitors ----------------------------------------------------------

@router.get("/overview")
async def overview(days: int = Days, user: CurrentUser = Depends(require_agency_user)):
    return {
        "agency": await repo.get_agency(user.agency_id),
        **await analytics.agency_overview(user.agency_id, days),
    }


@router.get("/visitors")
async def visitors(
    days: int = Days,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    rows, total = await analytics.list_visitors(user.agency_id, days=days, limit=limit, offset=offset)
    return {"visitors": rows, "total": total}


@router.get("/visitors/{visitor_id}")
async def visitor_detail(visitor_id: str, user: CurrentUser = Depends(require_agency_user)):
    # `visitor_id` here is the per-agency pseudonym from the visitors list
    # response (see analytics.get_visitor / security.visitor_ref) — never
    # a raw X-Visitor-Id, and there is no way to authenticate as that
    # browser's own threads with it.
    detail = await analytics.get_visitor(user.agency_id, visitor_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Visitor not found")
    return detail


@router.get("/activity")
async def activity(limit: int = Query(default=50, ge=1, le=200), user: CurrentUser = Depends(require_agency_user)):
    return {"events": await analytics.recent_activity(user.agency_id, limit=limit)}


# --- leads ------------------------------------------------------------------

@router.get("/leads")
async def leads(
    status: Literal["new", "contacted", "quoted", "booked", "lost"] | None = None,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    rows, total = await repo.list_agency_leads(user.agency_id, status=status, q=q, limit=limit, offset=offset)
    stale_count = await repo.count_stale_leads(user.agency_id)
    whatsapp_needs_reply_count = await repo.count_whatsapp_needs_reply(user.agency_id)
    return {"leads": rows, "total": total, "stale_count": stale_count, "whatsapp_needs_reply_count": whatsapp_needs_reply_count}


# --- bookings (real flight/hotel purchases) ------------------------------------

@router.get("/bookings")
async def agency_bookings(
    status: Literal["pending", "on_hold", "booked", "failed"] | None = None,
    channel: Literal["flight_booking", "flight_booking_hold", "hotel_booking"] | None = None,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    rows, total = await repo.list_agency_bookings(
        user.agency_id, status=status, channel=channel, q=q, limit=limit, offset=offset,
    )
    return {"bookings": rows, "total": total}


@router.get("/bookings/totals")
async def agency_booking_totals(user: CurrentUser = Depends(require_agency_user)):
    return await repo.get_booking_financial_totals(agency_id=user.agency_id)


@router.get("/bookings/{lead_id}")
async def agency_booking_detail(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    booking = await repo.get_agency_booking(user.agency_id, lead_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    return booking


@router.post("/bookings/{lead_id}/cancel/quote")
async def quote_booking_cancellation(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Step 1 of Duffel's two-step cancellation flow — a PREVIEW only,
    nothing is cancelled yet. Shows the agency what refund Duffel would
    actually give before they commit (see "do not promise a full refund"
    — an airline cancellation penalty can make this less than the full
    provider price)."""
    order_request = await repo.get_booked_flight_order_for_agency(user.agency_id, lead_id)
    if order_request is None:
        raise HTTPException(status_code=404, detail="No cancellable booking found for this lead.")
    try:
        quote = await flights_tool.quote_order_cancellation(order_request["duffel_order_id"])
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        logger.exception("cancellation quote failed for lead_id=%s", lead_id)
        raise HTTPException(status_code=502, detail="Could not get a cancellation quote right now — please try again.") from e
    return quote


@router.post("/bookings/{lead_id}/cancel/confirm", status_code=201)
async def confirm_booking_cancellation(lead_id: int, user: CurrentUser = Depends(require_agency_admin)):
    """Step 2 — actually cancels the Duffel order, refunds the traveler's
    original payment proportionally to what Duffel refunded of the
    provider price (an explicit, documented policy, not a universal rule
    — see the module-level note below), and writes a 'reversed' ledger
    entry so reporting reflects the cancellation rather than silently
    keeping the original 'earned' margin. Re-quotes immediately before
    confirming (rather than accepting a client-supplied quote id) so this
    never hits Duffel's own "stale quote" error from time passing between
    a separate quote call and this one.

    Refund policy: refund_ratio = Duffel's refund_amount / the original
    provider price; the traveler's actual payment (which included this
    agency's markup) is refunded at that SAME ratio. This is a documented
    default, not an assumed universal accounting rule — confirm it
    matches the business's actual refund policy before relying on it for
    real money. Requires an agency admin (not just any agency user),
    consistent with this app's existing convention for irreversible
    financial actions."""
    order_request = await repo.get_booked_flight_order_for_agency(user.agency_id, lead_id)
    if order_request is None:
        raise HTTPException(status_code=404, detail="No cancellable booking found for this lead.")

    try:
        quote = await flights_tool.quote_order_cancellation(order_request["duffel_order_id"])
        await flights_tool.confirm_order_cancellation(quote["id"])
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        logger.exception("cancellation confirm failed for lead_id=%s", lead_id)
        raise HTTPException(status_code=502, detail="Could not cancel this booking right now — please try again.") from e

    await repo.mark_flight_order_cancelled(
        order_request["id"], duffel_cancellation_id=quote["id"],
        refund_amount=quote.get("refund_amount"), refund_currency=quote.get("refund_currency"),
    )

    customer_refund_cents: int | None = None
    refund_error: str | None = None
    if order_request.get("customer_facing_amount") and quote.get("refund_amount"):
        try:
            provider_base = float(order_request["total_amount"])
            duffel_refund = float(quote["refund_amount"])
            refund_ratio = min(1.0, duffel_refund / provider_base) if provider_base else 0.0
            customer_refund_cents = round(float(order_request["customer_facing_amount"]) * refund_ratio * 100)
            if customer_refund_cents > 0:
                lead = await repo.get_agency_lead(user.agency_id, lead_id)
                if order_request["payment_gateway"] == "paddle" and order_request.get("paddle_transaction_id"):
                    original_cents = round(float(order_request["customer_facing_amount"]) * 100)
                    await paddle_gateway.refund_transaction(
                        order_request["paddle_transaction_id"], customer_refund_cents, original_cents,
                    )
                elif lead and lead.get("stripe_payment_intent_id"):
                    await stripe_gateway.refund_payment(lead["stripe_payment_intent_id"], customer_refund_cents)
                else:
                    refund_error = "No payment reference on file to refund automatically — refund the traveler manually."
        except (stripe_gateway.StripeGatewayError, paddle_gateway.PaddleGatewayError) as e:
            logger.exception("customer refund failed after cancelling lead_id=%s", lead_id)
            refund_error = str(e)
        except Exception:  # noqa: BLE001 — the Duffel cancellation already succeeded; a refund-calc bug must not look like the cancellation failed
            logger.exception("unexpected error computing customer refund for lead_id=%s", lead_id)
            refund_error = "Could not automatically refund the traveler — please refund manually."

    if order_request.get("markup_bps") is not None:
        earned_entry = await repo.get_earned_ledger_entry_for_order(order_request["id"])
        try:
            await repo.create_booking_ledger_entry(
                lead_id=lead_id, agency_id=user.agency_id, flight_order_request_id=order_request["id"],
                channel="flight_booking", event_type="reversed",
                reversed_entry_id=earned_entry["id"] if earned_entry else None,
                provider_base_amount=float(order_request["total_amount"]),
                agency_markup_amount=float(order_request["agency_markup_amount"]),
                platform_fee_amount=float(order_request["platform_fee_amount"]),
                customer_facing_amount=float(order_request["customer_facing_amount"]),
                currency=order_request["currency"], markup_bps=order_request["markup_bps"],
                platform_fee_bps=order_request["platform_fee_bps"],
                payment_gateway=order_request.get("payment_gateway"),
                gateway_reference=order_request.get("paddle_transaction_id") or order_request.get("stripe_checkout_session_id"),
            )
        except Exception:  # noqa: BLE001 — the cancellation itself already succeeded
            logger.exception("ledger reversal failed for lead_id=%s", lead_id)

    return {
        "cancelled": True,
        "duffel_cancellation_id": quote["id"],
        "refund_amount": quote.get("refund_amount"),
        "refund_currency": quote.get("refund_currency"),
        "customer_refund_cents": customer_refund_cents,
        "refund_error": refund_error,
    }


def _csv_safe(value) -> str:
    # Neutralize spreadsheet formula injection: a traveler-supplied name like
    # "=HYPERLINK(...)" must not execute when the agency opens the CSV.
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


@router.get("/leads/export.csv")
async def export_leads(user: CurrentUser = Depends(require_agency_user)):
    rows, _ = await repo.list_agency_leads(user.agency_id, limit=10_000, offset=0)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Name", "Email", "Phone", "Status", "Source", "Plans", "Last destination",
                     "Travel start", "Travel end", "Notes", "First seen", "Last activity"])
    for r in rows:
        writer.writerow([_csv_safe(v) for v in (
            r["name"], r["email"], r["phone"], r["status"], r["source"], r["plans_count"],
            r["last_destination"], r["last_start_date"], r["last_end_date"], r["notes"],
            r["created_at"].isoformat() if r["created_at"] else "",
            r["updated_at"].isoformat() if r["updated_at"] else "",
        )])
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="leads.csv"'},
    )


@router.get("/leads/{lead_id}")
async def lead_detail(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    return lead


@router.patch("/leads/{lead_id}")
async def update_lead(lead_id: int, req: LeadUpdate, user: CurrentUser = Depends(require_agency_user)):
    previous = await repo.get_agency_lead(user.agency_id, lead_id)
    commission_cents = None
    # No commission invoice for the platform's own agency: it would be billing itself.
    own_agency = (await repo.get_agency(user.agency_id) or {}).get("is_platform_owned")
    if not own_agency and req.booking_value_cents is not None and req.booking_value_cents > 0 and settings.booking_commission_bps > 0:
        commission_cents = round(req.booking_value_cents * settings.booking_commission_bps / 10_000)
    lead = await repo.update_agency_lead(
        user.agency_id, lead_id,
        status=req.status, notes=req.notes, phone=req.phone,
        booking_value_cents=req.booking_value_cents, commission_cents=commission_cents,
        booking_currency=req.booking_currency,
    )
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")

    if req.status == "booked" and previous is not None and previous.get("status") != "booked":
        # An agent marking a lead "booked" by hand (the Stripe self-serve
        # path gets the same follow-up from stripe_webhook.py) — offer a
        # new booking right away instead of leaving the chat to just go
        # quiet once this one's done.
        try:
            channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
            conversation = await repo.get_whatsapp_conversation_by_lead(user.agency_id, lead_id)
            if channel and channel["is_active"] and conversation:
                access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
                await send_post_booking_menu(
                    phone_number_id=channel["phone_number_id"], access_token=access_token, to=conversation["wa_id"],
                )
        except (WhatsAppSendError, ValueError):
            logger.exception("failed to send post-booking WhatsApp menu for lead_id=%s", lead_id)
        # Email receipt, same as the Stripe self-serve path — the only
        # confirmation for a manually-recorded booking was previously the
        # WhatsApp menu above, and only if a WhatsApp conversation existed
        # at all; a lead captured via package enquiry or PDF download only
        # got nothing when an agent marked their booking done by hand.
        try:
            agency = await repo.get_agency(user.agency_id)
            if agency:
                await notifications.notify_booking_payment_confirmation(lead, agency, booking_reference=None)
        except Exception:  # noqa: BLE001 — the lead is already updated; a notification failure must not fail this call
            logger.exception("booking confirmation email failed for lead_id=%s", lead_id)

    if req.phone is not None:
        # A lead's phone can be corrected after the fact (e.g. one first
        # captured without a country code — see PhoneInput.tsx). Without
        # this, an already-created WhatsApp conversation keeps the old,
        # broken wa_id forever: _ensure_whatsapp_conversation is idempotent
        # per lead, so it would never pick up the fix.
        conversation = await repo.get_whatsapp_conversation_by_lead(user.agency_id, lead_id)
        if conversation is not None:
            wa_id = re.sub(r"\D", "", req.phone)
            if wa_id and wa_id != conversation["wa_id"]:
                other = await repo.get_whatsapp_conversation(user.agency_id, wa_id)
                if other is not None and other["lead_id"] != lead_id:
                    raise HTTPException(
                        status_code=409,
                        detail="This phone number is already linked to a different lead's WhatsApp conversation.",
                    )
                await repo.update_whatsapp_conversation_wa_id(conversation["id"], wa_id)

    return lead


async def _ensure_whatsapp_conversation(agency_id: int, lead: dict) -> dict:
    """Gets this lead's WhatsApp conversation, creating it on the fly (from
    their captured phone number) if they were never sourced from WhatsApp
    in the first place — a PDF download or package enquiry still has a
    phone number, so an agency can start reaching them there. Raises
    HTTPException (409) with a user-facing reason on anything that stops
    that: no phone on file, no channel connected, or the number already
    tied to a different lead record."""
    existing = await repo.get_whatsapp_conversation_by_lead(agency_id, lead["id"])
    if existing is not None:
        return existing

    if not lead.get("phone"):
        raise HTTPException(status_code=409, detail="This lead has no phone number on file.")
    channel = await repo.get_whatsapp_channel_by_agency(agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")

    wa_id = re.sub(r"\D", "", lead["phone"])
    if not wa_id:
        raise HTTPException(status_code=409, detail="This lead's phone number isn't usable for WhatsApp.")

    # The same phone number could already be talking to this agency under
    # a DIFFERENT lead record (e.g. a duplicate signup with another email)
    # — create_whatsapp_conversation upserts on (agency_id, wa_id), so
    # check first rather than silently attaching this lead to someone
    # else's conversation.
    by_number = await repo.get_whatsapp_conversation(agency_id, wa_id)
    if by_number is not None and by_number["lead_id"] != lead["id"]:
        raise HTTPException(
            status_code=409,
            detail="This phone number is already linked to a different lead's WhatsApp conversation.",
        )

    thread = await repository.create_thread(
        f"WhatsApp — {lead['name']}", agency_id=agency_id, visitor_id=f"wa-{wa_id}",
    )
    conversation = await repo.create_whatsapp_conversation(
        agency_id, wa_id, thread["id"], lead["id"], lead["name"], menu_pending=False,
    )
    await repo.mark_whatsapp_conversation_never_wrote(conversation["id"])  # the customer hasn't written: no window yet
    return conversation


@router.post("/leads/{lead_id}/whatsapp/start", status_code=201)
async def start_lead_whatsapp_conversation(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Lets an agency reach out over WhatsApp to a lead captured through a
    different channel (PDF download, package enquiry) — creates the
    conversation record the reply/proposal endpoints need, keyed off the
    lead's own captured phone number. Idempotent: returns the existing
    conversation if one is already there (e.g. the traveler has since
    messaged in directly) instead of creating a duplicate."""
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    return await _ensure_whatsapp_conversation(user.agency_id, lead)


@router.get("/leads/{lead_id}/whatsapp")
async def lead_whatsapp_conversation(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    """The WhatsApp message history for a lead sourced from that channel —
    lets the agency read the full conversation the AI (or a teammate) has
    had with this traveler before deciding how to follow up. Opening it
    this way is what clears the "new message" badge on the Leads list
    (see repo.mark_whatsapp_conversation_read) — viewing IS marking read,
    no separate action needed."""
    conversation = await repo.get_whatsapp_conversation_by_lead(user.agency_id, lead_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="This lead has no WhatsApp conversation.")
    await repo.mark_whatsapp_conversation_read(user.agency_id, lead_id)
    messages = await repository.list_messages(conversation["thread_id"])
    return {
        "wa_id": conversation["wa_id"],
        "contact_name": conversation["contact_name"],
        "human_takeover": conversation["human_takeover"],
        "handoff_summary": conversation.get("handoff_summary") if conversation["human_takeover"] else None,
        "last_inbound_at": conversation["last_inbound_at"],
        "messages": messages,
    }


@router.post("/leads/{lead_id}/whatsapp/reply", status_code=201)
async def send_whatsapp_reply(lead_id: int, req: WhatsAppReplySend, user: CurrentUser = Depends(require_agency_user)):
    """A human agent's own reply, sent for real over WhatsApp — also marks
    this conversation as human-controlled so the AI stops auto-answering
    it (see routers/whatsapp._handle_message), preventing the bot and the
    agent from both replying to the same traveler message."""
    conversation = await repo.get_whatsapp_conversation_by_lead(user.agency_id, lead_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="This lead has no WhatsApp conversation.")
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    if not _window_open(await repo.whatsapp_last_customer_message_at(conversation["thread_id"])):
        raise HTTPException(
            status_code=409,
            detail="The 24-hour WhatsApp reply window is closed. Send a template message first; once the customer replies you can chat freely.",
        )

    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        wamid = await send_text_message(
            phone_number_id=channel["phone_number_id"], access_token=access_token,
            to=conversation["wa_id"], text=req.text,
        )
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e

    message = await repository.add_message(
        conversation["thread_id"], "assistant", req.text,
        metadata={"sent_by": "agent", "agent_user_id": user.id, **({"wamid": wamid} if wamid else {})},
    )
    await repo.set_whatsapp_conversation_takeover(user.agency_id, lead_id, True)
    await ws_manager.manager.broadcast(user.agency_id, {"type": "whatsapp_message", "wa_id": conversation["wa_id"]})
    return message


async def _require_ai_credits(user: CurrentUser) -> None:
    """The agency's own AI work (plans, proposals) stops once its 30-day grace at zero credits is over: it must
    add credits first. During the grace it still works."""
    if service_paused(await repo.get_agency(user.agency_id)):
        raise HTTPException(
            status_code=402,
            detail="Your credits ran out more than 30 days ago, so AI drafting is switched off. Add credits to continue.",
        )


async def _charge_agency_ai(user: CurrentUser, event_type: str, cost: int) -> None:
    """Meters one piece of agency-side AI work (non-blocking, takes what the agency has; the main agency is free)."""
    try:
        await repo.record_billable_event(
            event_type, agency_id=user.agency_id, cost=cost, metadata={"by_user_id": user.id},
            reference=f"{event_type}:user:{user.id}",
        )
    except Exception:  # noqa: BLE001 — the work is already done
        logger.exception("could not meter %s for agency_id=%s", event_type, user.agency_id)


@router.post("/leads/{lead_id}/proposals")
async def generate_lead_proposals(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Up to 3 AI-drafted, priced trip proposals (budget/comfort/premium)
    from whatever flights/hotels the AI planner already found for this
    lead — across ANY of their trip searches (WhatsApp, the web widget, a
    package-enquiry-triggered plan), not just a WhatsApp-sourced one, since
    the same traveler can reach an agency through more than one channel.
    See proposals.generate_proposals for why the LLM only ever writes the
    pitch, never the price."""
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    await _require_ai_credits(user)
    searches = await repository.list_trip_searches_by_lead(lead_id)
    search = next((s for s in searches if s["flights_result"] or s["hotels_result"]), None)
    if search is None:
        raise HTTPException(status_code=409, detail="No flight or hotel search yet for this lead — nothing to propose.")

    trip = search["trip_request"] or {}
    try:
        result = await proposals.generate_proposals(
            destination=trip.get("destination") or "your trip",
            duration_days=trip.get("duration_days") or 1,
            start_date=trip.get("start_date"), end_date=trip.get("end_date"), adults=trip.get("adults"),
            flights_result=search["flights_result"], hotels_result=search["hotels_result"],
        )
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:  # noqa: BLE001
        logger.exception("proposal generation failed for lead_id=%s", lead_id)
        raise HTTPException(status_code=502, detail="Couldn't generate proposals right now — please try again.")
    if not result:
        raise HTTPException(status_code=409, detail="No flight or hotel options found for this lead — nothing to propose.")
    await _charge_agency_ai(user, "proposal_generated", settings.credit_cost_proposal)
    return {"proposals": result}


@router.post("/leads/{lead_id}/proposals/send", status_code=201)
async def send_lead_proposal(lead_id: int, req: ProposalSend, user: CurrentUser = Depends(require_agency_user)):
    """Renders the chosen proposal tier as a PDF, uploads it, and sends a
    short WhatsApp message with the link — not the full proposal text, so
    the traveler gets a proper document (flights, hotel, day-by-day plan,
    budget) instead of a wall of chat text (see proposal_pdf.py). Starts a
    WhatsApp conversation on the fly if this lead doesn't have one yet
    (see _ensure_whatsapp_conversation) — proposals aren't limited to
    leads who happened to first message in over WhatsApp."""
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    conversation = await _ensure_whatsapp_conversation(user.agency_id, lead)
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    agency = await repo.get_agency(user.agency_id)
    logo_bytes = await storage.fetch_bytes(agency.get("logo_url"))

    pdf_bytes = proposal_pdf.build_proposal_pdf(
        agency=agency, destination=req.destination, proposal=req.model_dump(), logo_bytes=logo_bytes,
    )
    try:
        url = storage.save_bytes(
            pdf_bytes, content_type="application/pdf", category=f"proposal-{lead_id}",
            filename_hint=f"{req.label.lower()}-proposal.pdf",
        )
    except storage.StorageError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e

    text = (
        f"Here's your {req.label.lower()} proposal for {req.destination}: {req.title}\n"
        f"Total: {req.currency} {req.total_price:,.2f}\n\n"
        f"View the full proposal (flights, hotel, day-by-day plan): {url}"
    )
    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        await send_text_message(
            phone_number_id=channel["phone_number_id"], access_token=access_token,
            to=conversation["wa_id"], text=text,
        )
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e

    message = await repository.add_message(
        conversation["thread_id"], "assistant", text,
        metadata={"sent_by": "agent", "agent_user_id": user.id, "proposal_pdf_url": url},
    )
    await repo.set_whatsapp_conversation_takeover(user.agency_id, lead_id, True)
    await repo.create_sent_proposal(
        agency_id=user.agency_id, lead_id=lead_id, sent_by=user.id, label=req.label, title=req.title,
        destination=req.destination, currency=req.currency, total_price=req.total_price, pdf_url=url,
        channel="whatsapp", sent_to=conversation["wa_id"],
    )
    try:
        await notifications.notify_proposal_sent(
            lead, agency,
            proposals=[{"label": req.label, "title": req.title, "currency": req.currency, "total_price": req.total_price, "pdf_url": url}],
        )
    except Exception:  # noqa: BLE001 — the WhatsApp send already succeeded; an email failure must not fail this call
        logger.exception("proposal sent email failed for lead_id=%s", lead_id)
    await ws_manager.manager.broadcast(user.agency_id, {"type": "whatsapp_message", "wa_id": conversation["wa_id"]})
    return {**message, "pdf_url": url}


@router.post("/leads/{lead_id}/proposals/send-email", status_code=201)
async def send_lead_proposal_email(lead_id: int, req: ProposalSendEmail, user: CurrentUser = Depends(require_agency_user)):
    """Same AI-drafted proposal tier as send_lead_proposal, but emailed
    instead of sent over WhatsApp — for leads reached by email, or an
    agency that simply prefers email for this traveler. Logged into the
    same sent_proposals table with channel='email' so "Sent (AI-generated)"
    shows a complete picture across both channels."""
    if not settings.smtp_enabled:
        raise HTTPException(status_code=409, detail="Email isn't configured for this platform yet.")
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    to_email = req.to_email or lead.get("email")
    if not to_email:
        raise HTTPException(status_code=422, detail="No email address on file for this lead — enter one to send it.")

    agency = await repo.get_agency(user.agency_id)
    logo_bytes = await storage.fetch_bytes(agency.get("logo_url"))
    pdf_bytes = proposal_pdf.build_proposal_pdf(
        agency=agency, destination=req.destination, proposal=req.model_dump(exclude={"to_email"}), logo_bytes=logo_bytes,
    )
    try:
        url = storage.save_bytes(
            pdf_bytes, content_type="application/pdf", category=f"proposal-{lead_id}",
            filename_hint=f"{req.label.lower()}-proposal.pdf",
        )
    except storage.StorageError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e

    try:
        html = email_templates.proposal_sent_html(
            lead, agency,
            proposals=[{"label": req.label, "title": req.title, "currency": req.currency, "total_price": req.total_price, "pdf_url": url}],
        )
        await email_gateway.send_email(
            to_email, f"Your {req.label.lower()} trip proposal from {agency['name']}: {req.title}",
            f"Here's your {req.label.lower()} proposal for {req.destination}: {req.title}\n"
            f"Total: {req.currency} {req.total_price:,.2f}\n\nView the full proposal: {url}",
            html=html, from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError as e:
        raise HTTPException(status_code=502, detail="Could not send that email — please try again.") from e

    await repo.create_sent_proposal(
        agency_id=user.agency_id, lead_id=lead_id, sent_by=user.id, label=req.label, title=req.title,
        destination=req.destination, currency=req.currency, total_price=req.total_price, pdf_url=url,
        channel="email", sent_to=to_email,
    )
    return {"sent_to": to_email, "pdf_url": url}


@router.post("/leads/{lead_id}/proposals/send-all", status_code=201)
async def send_all_lead_proposals(lead_id: int, req: ProposalSendAll, user: CurrentUser = Depends(require_agency_user)):
    """Same as send_lead_proposal, but renders and uploads a PDF for every
    tier and bundles all the links into a single WhatsApp message instead
    of one message per tier — so the traveler can see and compare Budget /
    Comfort / Premium at a glance, each clearly labeled with its category,
    title and price, rather than getting sent three separate texts."""
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    conversation = await _ensure_whatsapp_conversation(user.agency_id, lead)
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    agency = await repo.get_agency(user.agency_id)
    logo_bytes = await storage.fetch_bytes(agency.get("logo_url"))

    lines = [f"Here are {len(req.proposals)} trip options for {req.destination} — take a look and let us know which one you'd like:", ""]
    pending_proposals = []
    for idx, proposal in enumerate(req.proposals, start=1):
        pdf_bytes = proposal_pdf.build_proposal_pdf(
            agency=agency, destination=req.destination, proposal=proposal.model_dump(), logo_bytes=logo_bytes,
        )
        try:
            url = storage.save_bytes(
                pdf_bytes, content_type="application/pdf", category=f"proposal-{lead_id}",
                filename_hint=f"{proposal.label.lower()}-proposal.pdf",
            )
        except storage.StorageError as e:
            raise HTTPException(status_code=502, detail=str(e)) from e
        lines.append(
            f"{idx}. *{proposal.label.upper()}* — {proposal.title} ({proposal.currency} {proposal.total_price:,.2f})\n{url}"
        )
        lines.append("")
        pending_proposals.append({
            "label": proposal.label, "title": proposal.title,
            "currency": proposal.currency, "total_price": proposal.total_price, "pdf_url": url,
        })
        await repo.create_sent_proposal(
            agency_id=user.agency_id, lead_id=lead_id, sent_by=user.id, label=proposal.label, title=proposal.title,
            destination=req.destination, currency=proposal.currency, total_price=proposal.total_price, pdf_url=url,
            channel="whatsapp", sent_to=conversation["wa_id"],
        )
    # Numbered so the traveler has an obvious, low-effort way to answer
    # (just "1", "2" or "3") instead of having to type out a whole option
    # by name — mirrors the tap-to-select pattern used for flights/hotels.
    lines.append(f"Reply with a number (1-{len(req.proposals)}) to pick one, or ask us anything about them.")
    text = "\n".join(lines).rstrip()

    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        await send_text_message(
            phone_number_id=channel["phone_number_id"], access_token=access_token,
            to=conversation["wa_id"], text=text,
        )
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e

    message = await repository.add_message(
        conversation["thread_id"], "assistant", text,
        metadata={"sent_by": "agent", "agent_user_id": user.id},
    )
    await repo.set_whatsapp_conversation_takeover(user.agency_id, lead_id, True)
    # Lets a reply that's just picking one of these ("1", "comfort", ...)
    # be handled by the AI immediately instead of sitting in human_takeover
    # until an agent gets to it — see whatsapp.py's _match_proposal_selection.
    await repo.set_whatsapp_conversation_proposal_selection(conversation["id"], True, pending_proposals)
    try:
        await notifications.notify_proposal_sent(lead, agency, proposals=pending_proposals)
    except Exception:  # noqa: BLE001 — the WhatsApp send already succeeded; an email failure must not fail this call
        logger.exception("proposal sent email failed for lead_id=%s", lead_id)
    await ws_manager.manager.broadcast(user.agency_id, {"type": "whatsapp_message", "wa_id": conversation["wa_id"]})
    return message


# --- proposals (sent history) --------------------------------------------------

@router.get("/proposals")
async def sent_proposals(
    search: str | None = Query(default=None, max_length=200),
    sort: str = Query(default="recent"),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    """Every proposal PDF this agency has actually sent a traveler —
    see create_sent_proposal, called from send_lead_proposal,
    send_all_lead_proposals and send_lead_proposal_email above."""
    rows, total = await repo.list_sent_proposals(user.agency_id, search=search, sort=sort, limit=limit, offset=offset)
    return {"proposals": rows, "total": total}


# --- custom proposals (agency-authored editor, not AI-generated from a lead's search) ---

@router.get("/proposals/custom")
async def list_custom_proposals(
    is_template: bool | None = None,
    search: str | None = Query(default=None, max_length=200),
    sort: str = Query(default="recent"),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    rows, total = await repo.list_custom_proposals(
        user.agency_id, is_template=is_template, search=search, sort=sort, limit=limit, offset=offset
    )
    return {"proposals": rows, "total": total}


@router.post("/proposals/custom", status_code=201)
async def create_custom_proposal(req: CustomProposalCreate, user: CurrentUser = Depends(require_agency_user)):
    if req.lead_id is not None and await repo.get_agency_lead(user.agency_id, req.lead_id) is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    created = await repo.create_custom_proposal(
        agency_id=user.agency_id, created_by=user.id, lead_id=req.lead_id, title=req.title,
        destination=req.destination, cover_image_url=req.cover_image_url or None, price=req.price,
        currency=req.currency, valid_until=req.valid_until, summary=req.summary,
        blocks=[b.model_dump() for b in req.blocks], is_template=req.is_template,
    )
    return created


async def _get_owned_custom_proposal(proposal_id: int, agency_id: int) -> dict:
    proposal = await repo.get_custom_proposal(proposal_id, agency_id)
    if proposal is None:
        raise HTTPException(status_code=404, detail="Proposal not found")
    return proposal


@router.get("/proposals/custom/{proposal_id}")
async def get_custom_proposal(proposal_id: int, user: CurrentUser = Depends(require_agency_user)):
    return await _get_owned_custom_proposal(proposal_id, user.agency_id)


@router.patch("/proposals/custom/{proposal_id}")
async def update_custom_proposal(
    proposal_id: int, req: CustomProposalUpdate, user: CurrentUser = Depends(require_agency_user)
):
    await _get_owned_custom_proposal(proposal_id, user.agency_id)
    if req.lead_id is not None and await repo.get_agency_lead(user.agency_id, req.lead_id) is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    fields = req.model_dump(exclude_unset=True)
    if "blocks" in fields and fields["blocks"] is not None:
        fields["blocks"] = [b if isinstance(b, dict) else b.model_dump() for b in fields["blocks"]]
    updated = await repo.update_custom_proposal(proposal_id, user.agency_id, **fields)
    return updated


@router.delete("/proposals/custom/{proposal_id}", status_code=204)
async def delete_custom_proposal(proposal_id: int, user: CurrentUser = Depends(require_agency_user)):
    await _get_owned_custom_proposal(proposal_id, user.agency_id)
    await repo.delete_custom_proposal(proposal_id, user.agency_id)


@router.post("/proposals/custom/{proposal_id}/duplicate", status_code=201)
async def duplicate_custom_proposal(proposal_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Starts a new proposal pre-filled from an existing one — the
    "built-in custom plans ... upload them and share them" workflow: save
    a good proposal once with `is_template=true`, then duplicate it per
    traveler instead of rebuilding from scratch each time. The copy is
    never itself a template and never carries over the original's
    `lead_id` (a template/past proposal's audience shouldn't leak onto
    the new one by default)."""
    source = await _get_owned_custom_proposal(proposal_id, user.agency_id)
    created = await repo.create_custom_proposal(
        agency_id=user.agency_id, created_by=user.id, lead_id=None, title=f"{source['title']} (copy)",
        destination=source["destination"], cover_image_url=source["cover_image_url"], price=source["price"],
        currency=source["currency"], valid_until=source["valid_until"], summary=source["summary"],
        blocks=source["blocks"], is_template=False,
    )
    return created


@router.get("/proposals/custom/{proposal_id}/pdf")
async def custom_proposal_pdf(proposal_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Preview/download — the agency's own look at the PDF before sending
    it anywhere, same renderer the public share page and the email/
    WhatsApp sends below all use, so what they preview is exactly what a
    traveler receives."""
    proposal = await _get_owned_custom_proposal(proposal_id, user.agency_id)
    agency = await repo.get_agency(user.agency_id)
    pdf_bytes = await proposal_pdf.render_custom_proposal_pdf(proposal, agency)
    return StreamingResponse(
        io.BytesIO(pdf_bytes), media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{proposal["title"][:60] or "proposal"}.pdf"'},
    )


@router.post("/proposals/custom/{proposal_id}/send-email")
async def send_custom_proposal_email(
    proposal_id: int, req: ProposalSendEmailRequest, user: CurrentUser = Depends(require_agency_user)
):
    if not settings.smtp_enabled:
        raise HTTPException(status_code=409, detail="Email isn't configured for this platform yet.")
    proposal = await _get_owned_custom_proposal(proposal_id, user.agency_id)
    to_email = req.to_email
    if not to_email and proposal["lead_id"]:
        lead = await repo.get_agency_lead(user.agency_id, proposal["lead_id"])
        to_email = lead and lead.get("email")
    if not to_email:
        raise HTTPException(status_code=422, detail="No email address on file for this proposal — enter one to send it.")

    agency = await repo.get_agency(user.agency_id)
    share_url = f"{settings.frontend_base_url.rstrip('/')}/p/{proposal['share_token']}"
    try:
        html = email_templates.custom_proposal_shared_html(proposal, agency, share_url=share_url)
        await email_gateway.send_email(
            to_email, f"Your trip proposal from {agency['name']}: {proposal['title']}",
            f"Here's your trip proposal from {agency['name']}: {proposal['title']}\n\n{share_url}",
            html=html, from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError as e:
        raise HTTPException(status_code=502, detail="Could not send that email — please try again.") from e
    return {"sent_to": to_email}


@router.post("/proposals/custom/{proposal_id}/send-whatsapp")
async def send_custom_proposal_whatsapp(
    proposal_id: int, req: ProposalSendWhatsAppRequest, user: CurrentUser = Depends(require_agency_user)
):
    proposal = await _get_owned_custom_proposal(proposal_id, user.agency_id)
    to_phone = req.to_phone
    if not to_phone and proposal["lead_id"]:
        lead = await repo.get_agency_lead(user.agency_id, proposal["lead_id"])
        to_phone = lead and lead.get("phone")
    if not to_phone:
        raise HTTPException(status_code=422, detail="No phone number on file for this proposal — enter one to send it.")

    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    wa_id = re.sub(r"\D", "", to_phone)
    if not wa_id:
        raise HTTPException(status_code=422, detail="That phone number isn't usable for WhatsApp.")

    agency = await repo.get_agency(user.agency_id)
    share_url = f"{settings.frontend_base_url.rstrip('/')}/p/{proposal['share_token']}"
    price_line = f"\n{proposal['currency']} {float(proposal['price']):,.2f}" if proposal.get("price") is not None else ""
    text = (
        f"Here's your trip proposal from {agency['name']}: {proposal['title']}"
        f"{price_line}\n\nView the full proposal: {share_url}"
    )
    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        await send_text_message(phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id, text=text)
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e
    return {"sent_to": to_phone}


@router.post("/proposals/ai-assist")
async def proposal_ai_assist(req: ProposalAiAssistRequest, user: CurrentUser = Depends(require_agency_user)):
    """Writes or improves a block of proposal text from a short brief —
    used from the summary field and any individual text block in the
    custom-proposal editor. Plain free-form prose, unlike proposals.py's
    structured pitch generation, since this fills in arbitrary
    agency-authored fields rather than a fixed title+pitch shape."""
    try:
        text = await proposals.rewrite_proposal_text(req.brief, req.current_text)
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:  # noqa: BLE001
        logger.exception("proposal AI assist failed for agency_id=%s", user.agency_id)
        raise HTTPException(status_code=502, detail="Couldn't get AI help right now — please try again or write it yourself.")
    return {"text": text}


@router.post("/proposals/preview-pdf")
async def preview_proposal_pdf(req: ProposalSend, user: CurrentUser = Depends(require_agency_user)):
    """Renders exactly the PDF that would be sent for this (unsaved,
    possibly not-yet-sent) AI-drafted tier — no persistence, same payload
    shape as send_lead_proposal's body. Lets an agency actually look at
    what a traveler would receive before committing to send it, the same
    way GET /proposals/custom/{id}/pdf previews an already-saved custom
    proposal — the only difference is this one has nothing saved yet to
    key off, so the full tier is posted in rather than looked up."""
    agency = await repo.get_agency(user.agency_id)
    logo_bytes = await storage.fetch_bytes(agency.get("logo_url"))
    pdf_bytes = proposal_pdf.build_proposal_pdf(
        agency=agency, destination=req.destination, proposal=req.model_dump(), logo_bytes=logo_bytes,
    )
    return StreamingResponse(
        io.BytesIO(pdf_bytes), media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{req.title[:60] or "proposal"}.pdf"'},
    )


@router.post("/proposals/from-planner")
async def generate_proposals_from_planner(
    req: ProposalGenerateFromPlannerRequest, user: CurrentUser = Depends(require_agency_user)
):
    """Drafts priced proposal tiers directly from a live agency-planner
    chat session (the "proposal planner" — see
    frontend/src/components/agency/planner/AgencyAiPlannerChat.tsx's
    "proposal" variant), once that chat reaches its "approval" step. Takes
    the already-labeled flight/hotel option lists straight from the
    interrupt payload rather than a lead's stored search — there's no lead
    attached to this conversation at all."""
    trip = req.trip_request
    try:
        result = await proposals.generate_proposals_from_labeled_options(
            destination=trip.get("destination") or "your trip",
            duration_days=trip.get("duration_days") or 1,
            start_date=trip.get("start_date"), end_date=trip.get("end_date"), adults=trip.get("adults"),
            flight_options=req.flight_options, hotel_options=req.hotel_options,
        )
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:  # noqa: BLE001
        logger.exception("proposal generation from planner failed for agency_id=%s", user.agency_id)
        raise HTTPException(status_code=502, detail="Couldn't generate proposals right now — please try again.")
    if not result:
        raise HTTPException(status_code=409, detail="No flight or hotel options found — nothing to propose.")
    return {"proposals": result}


async def _save_proposal_tier_as_trip_plan(
    *, agency_id: int, created_by: int, lead_id: int | None, is_template: bool, trip_request: dict,
    label: str, title: str, pitch: str, total_price: float, currency: str,
    flight: dict | None, hotel: dict | None, itinerary_text: str,
) -> dict:
    """Shared by both proposal-tier save routes below — the only
    difference between them is where `trip_request` comes from (posted
    straight from a live planner chat vs. looked up from a lead's stored
    search). Reuses the exact same conversion
    (trip_plans.trip_plan_fields_from_planner) and create_trip_plan call
    as POST /trip-plans/from-planner, just overriding the generically-
    derived title/summary/price with the tier's own authoritative ones
    (an LLM-written pitch/title and a price computed once already, not
    worth re-deriving). The result is a trip_plans row with its own
    share_token/public page — "My trip plans" already has PDF preview,
    copy-link and send-by-email/WhatsApp for it, so none of that needed
    to be rebuilt for proposals specifically."""
    raw_fields = trip_plans.trip_plan_fields_from_planner(
        trip_request=trip_request, selected_flight=flight, selected_hotel=hotel, itinerary_text=itinerary_text,
    )
    raw_fields["title"] = f"{label}: {title}"[:200]
    if pitch.strip():
        raw_fields["summary"] = pitch.strip()
    raw_fields["total_price"] = total_price
    raw_fields["currency"] = currency
    validated = TripPlanCreate(lead_id=lead_id, is_template=is_template, **raw_fields)
    return await repo.create_trip_plan(
        agency_id=agency_id, created_by=created_by, lead_id=validated.lead_id, source="ai_chat", title=validated.title,
        origin=validated.origin, destination=validated.destination, start_date=validated.start_date,
        end_date=validated.end_date, adults=validated.adults, budget=validated.budget, currency=validated.currency,
        cover_image_url=validated.cover_image_url or None, summary=validated.summary,
        itinerary_text=validated.itinerary_text, flight=validated.flight.model_dump() if validated.flight else None,
        hotel=validated.hotel.model_dump() if validated.hotel else None, total_price=validated.total_price,
        is_template=validated.is_template,
    )


@router.post("/proposals/from-planner/save", status_code=201)
async def save_proposal_tier_from_planner(req: ProposalTierSaveRequest, user: CurrentUser = Depends(require_agency_user)):
    """Persists one tier from the live proposal planner as a trip plan —
    see _save_proposal_tier_as_trip_plan above."""
    if req.lead_id is not None and await repo.get_agency_lead(user.agency_id, req.lead_id) is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    return await _save_proposal_tier_as_trip_plan(
        agency_id=user.agency_id, created_by=user.id, lead_id=req.lead_id, is_template=req.is_template,
        trip_request=req.trip_request, label=req.label, title=req.title, pitch=req.pitch,
        total_price=req.total_price, currency=req.currency, flight=req.flight, hotel=req.hotel,
        itinerary_text=req.itinerary_text,
    )


@router.post("/leads/{lead_id}/proposals/save", status_code=201)
async def save_lead_proposal_tier(lead_id: int, req: ProposalTierSaveFromLeadRequest, user: CurrentUser = Depends(require_agency_user)):
    """Same idea as save_proposal_tier_from_planner, for a tier drafted
    from a lead's own stored search (generate_lead_proposals) instead of a
    live planner chat — the lead's trip_request is looked up here rather
    than posted by the frontend, same lookup generate_lead_proposals
    itself already does."""
    lead = await repo.get_agency_lead(user.agency_id, lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    searches = await repository.list_trip_searches_by_lead(lead_id)
    search = next((s for s in searches if s["flights_result"] or s["hotels_result"]), None)
    if search is None:
        raise HTTPException(status_code=409, detail="No flight or hotel search yet for this lead.")
    return await _save_proposal_tier_as_trip_plan(
        agency_id=user.agency_id, created_by=user.id, lead_id=lead_id, is_template=req.is_template,
        trip_request=search["trip_request"] or {}, label=req.label, title=req.title, pitch=req.pitch,
        total_price=req.total_price, currency=req.currency, flight=req.flight, hotel=req.hotel,
        itinerary_text=req.itinerary_text,
    )


# --- trip plans (agency-authored or AI-drafted, structured itineraries) -------

@router.get("/trip-plans")
async def list_trip_plans(
    is_template: bool | None = None,
    source: str | None = None,
    search: str | None = Query(default=None, max_length=200),
    sort: str = Query(default="recent"),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    rows, total = await repo.list_trip_plans(
        user.agency_id, is_template=is_template, source=source, search=search, sort=sort, limit=limit, offset=offset
    )
    return {"trip_plans": rows, "total": total}


@router.get("/trip-plans/generated")
async def list_generated_trip_plans(
    search: str | None = Query(default=None, max_length=200),
    sort: str = Query(default="recent"),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    """Every trip the AI chat planner has generated for a traveler on this
    agency's own widget — the "what has our website actually been
    planning for people" history, distinct from the agency-authored/
    AI-drafted plans above. Registered before the `/trip-plans/{plan_id}`
    route below so "generated" is never mistaken for a plan id."""
    rows, total = await repo.list_agency_generated_trip_searches(
        user.agency_id, search=search, sort=sort, limit=limit, offset=offset
    )
    return {"generated_plans": rows, "total": total}


@router.post("/trip-plans/generated/{trip_search_id}/follow-up")
async def send_trip_search_followup(
    trip_search_id: int, req: TripSearchFollowUpRequest, user: CurrentUser = Depends(require_agency_user)
):
    """A nudge about a trip a visitor was planning (or finished planning)
    on the agency's own widget — many of these never had a lead captured
    at all (that only happens at PDF-download time), so `to_email`/
    `to_phone` let the agency type a contact they know some other way;
    otherwise this falls back to the linked lead's own email/phone on
    file. Every send is logged (repo.create_trip_search_followup) so the
    "Generated via website" tab can show how many times, and via which
    channel, an agency has already followed up on this one."""
    trip_search = await repo.get_agency_trip_search(user.agency_id, trip_search_id)
    if trip_search is None:
        raise HTTPException(status_code=404, detail="This trip search wasn't found.")

    agency = await repo.get_agency(user.agency_id)
    continue_url = (
        f"{settings.frontend_base_url.rstrip('/')}/?agency={agency['public_key']}"
        if agency.get("public_key") else settings.frontend_base_url.rstrip("/")
    )

    if req.channel == "email":
        if not settings.smtp_enabled:
            raise HTTPException(status_code=409, detail="Email isn't configured for this platform yet.")
        to_email = req.to_email or trip_search.get("lead_email")
        if not to_email:
            raise HTTPException(status_code=422, detail="No email address on file for this trip search — enter one to send it.")
        try:
            html = email_templates.trip_search_followup_html(trip_search, agency, continue_url=continue_url)
            await email_gateway.send_email(
                to_email, f"Still planning your trip? — {agency['name']}",
                f"{agency['name']} wanted to check in on the trip you were planning.\n\n{continue_url}",
                html=html, from_name=agency["name"], reply_to=agency.get("contact_email"),
            )
        except email_gateway.EmailSendError as e:
            raise HTTPException(status_code=502, detail="Could not send that email — please try again.") from e
        sent_to = to_email
    else:
        to_phone = req.to_phone or trip_search.get("lead_phone")
        if not to_phone:
            raise HTTPException(status_code=422, detail="No phone number on file for this trip search — enter one to send it.")
        channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
        if channel is None or not channel["is_active"]:
            raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
        wa_id = re.sub(r"\D", "", to_phone)
        if not wa_id:
            raise HTTPException(status_code=422, detail="That phone number isn't usable for WhatsApp.")
        destination = (trip_search.get("trip_request") or {}).get("destination")
        text = (
            f"Hi! This is {agency['name']} — still thinking about your trip{f' to {destination}' if destination else ''}? "
            f"Pick up right where you left off: {continue_url}"
        )
        try:
            access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
            await send_text_message(phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id, text=text)
        except (WhatsAppSendError, ValueError) as e:
            raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e
        sent_to = to_phone

    await repo.create_trip_search_followup(
        trip_search_id=trip_search_id, agency_id=user.agency_id, sent_by=user.id, channel=req.channel, sent_to=sent_to,
    )
    return {"sent_to": sent_to}


@router.post("/trip-plans", status_code=201)
async def create_trip_plan(req: TripPlanCreate, user: CurrentUser = Depends(require_agency_user)):
    if req.lead_id is not None and await repo.get_agency_lead(user.agency_id, req.lead_id) is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    created = await repo.create_trip_plan(
        agency_id=user.agency_id, created_by=user.id, lead_id=req.lead_id, source="manual", title=req.title,
        origin=req.origin, destination=req.destination, start_date=req.start_date, end_date=req.end_date,
        adults=req.adults, budget=req.budget, currency=req.currency, cover_image_url=req.cover_image_url or None,
        summary=req.summary, itinerary_text=req.itinerary_text, flight=req.flight.model_dump() if req.flight else None,
        hotel=req.hotel.model_dump() if req.hotel else None, total_price=req.total_price, is_template=req.is_template,
    )
    return created


async def _get_owned_trip_plan(plan_id: int, agency_id: int) -> dict:
    plan = await repo.get_trip_plan(plan_id, agency_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="Trip plan not found")
    return plan


@router.get("/trip-plans/{plan_id}")
async def get_trip_plan(plan_id: int, user: CurrentUser = Depends(require_agency_user)):
    return await _get_owned_trip_plan(plan_id, user.agency_id)


@router.patch("/trip-plans/{plan_id}")
async def update_trip_plan(plan_id: int, req: TripPlanUpdate, user: CurrentUser = Depends(require_agency_user)):
    await _get_owned_trip_plan(plan_id, user.agency_id)
    if req.lead_id is not None and await repo.get_agency_lead(user.agency_id, req.lead_id) is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    fields = req.model_dump(exclude_unset=True)
    if "flight" in fields and fields["flight"] is not None:
        fields["flight"] = fields["flight"] if isinstance(fields["flight"], dict) else fields["flight"].model_dump()
    if "hotel" in fields and fields["hotel"] is not None:
        fields["hotel"] = fields["hotel"] if isinstance(fields["hotel"], dict) else fields["hotel"].model_dump()
    updated = await repo.update_trip_plan(plan_id, user.agency_id, **fields)
    return updated


@router.delete("/trip-plans/{plan_id}", status_code=204)
async def delete_trip_plan(plan_id: int, user: CurrentUser = Depends(require_agency_user)):
    await _get_owned_trip_plan(plan_id, user.agency_id)
    await repo.delete_trip_plan(plan_id, user.agency_id)


@router.post("/trip-plans/{plan_id}/duplicate", status_code=201)
async def duplicate_trip_plan(plan_id: int, user: CurrentUser = Depends(require_agency_user)):
    source = await _get_owned_trip_plan(plan_id, user.agency_id)
    created = await repo.create_trip_plan(
        agency_id=user.agency_id, created_by=user.id, lead_id=None, source=source["source"],
        title=f"{source['title']} (copy)", origin=source["origin"], destination=source["destination"],
        start_date=source["start_date"], end_date=source["end_date"], adults=source["adults"],
        budget=source["budget"], currency=source["currency"], cover_image_url=source["cover_image_url"],
        summary=source["summary"], itinerary_text=source["itinerary_text"], flight=source["flight"],
        hotel=source["hotel"], total_price=source["total_price"], is_template=False,
    )
    return created


@router.get("/trip-plans/{plan_id}/pdf")
async def trip_plan_pdf(plan_id: int, user: CurrentUser = Depends(require_agency_user)):
    plan = await _get_owned_trip_plan(plan_id, user.agency_id)
    agency = await repo.get_agency(user.agency_id)
    pdf_bytes = await proposal_pdf.render_trip_plan_pdf(plan, agency)
    return StreamingResponse(
        io.BytesIO(pdf_bytes), media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{plan["title"][:60] or "trip-plan"}.pdf"'},
    )


@router.post("/trip-plans/{plan_id}/send-email")
async def send_trip_plan_email(plan_id: int, req: TripPlanSendEmailRequest, user: CurrentUser = Depends(require_agency_user)):
    if not settings.smtp_enabled:
        raise HTTPException(status_code=409, detail="Email isn't configured for this platform yet.")
    plan = await _get_owned_trip_plan(plan_id, user.agency_id)
    to_email = req.to_email
    if not to_email and plan["lead_id"]:
        lead = await repo.get_agency_lead(user.agency_id, plan["lead_id"])
        to_email = lead and lead.get("email")
    if not to_email:
        raise HTTPException(status_code=422, detail="No email address on file for this trip plan — enter one to send it.")

    agency = await repo.get_agency(user.agency_id)
    share_url = f"{settings.frontend_base_url.rstrip('/')}/tp/{plan['share_token']}"
    try:
        html = email_templates.trip_plan_shared_html(plan, agency, share_url=share_url)
        await email_gateway.send_email(
            to_email, f"Your trip plan from {agency['name']}: {plan['title']}",
            f"Here's your trip plan from {agency['name']}: {plan['title']}\n\n{share_url}",
            html=html, from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError as e:
        raise HTTPException(status_code=502, detail="Could not send that email — please try again.") from e
    return {"sent_to": to_email}


@router.post("/trip-plans/{plan_id}/send-whatsapp")
async def send_trip_plan_whatsapp(plan_id: int, req: TripPlanSendWhatsAppRequest, user: CurrentUser = Depends(require_agency_user)):
    plan = await _get_owned_trip_plan(plan_id, user.agency_id)
    to_phone = req.to_phone
    if not to_phone and plan["lead_id"]:
        lead = await repo.get_agency_lead(user.agency_id, plan["lead_id"])
        to_phone = lead and lead.get("phone")
    if not to_phone:
        raise HTTPException(status_code=422, detail="No phone number on file for this trip plan — enter one to send it.")

    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    wa_id = re.sub(r"\D", "", to_phone)
    if not wa_id:
        raise HTTPException(status_code=422, detail="That phone number isn't usable for WhatsApp.")

    agency = await repo.get_agency(user.agency_id)
    share_url = f"{settings.frontend_base_url.rstrip('/')}/tp/{plan['share_token']}"
    price_line = f"\n{plan['currency']} {float(plan['total_price']):,.2f} estimated total" if plan.get("total_price") is not None else ""
    text = (
        f"Here's your trip plan from {agency['name']}: {plan['title']}"
        f"{price_line}\n\nView the full plan: {share_url}"
    )
    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        await send_text_message(phone_number_id=channel["phone_number_id"], access_token=access_token, to=wa_id, text=text)
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e
    return {"sent_to": to_phone}


@router.post("/trip-plans/ai-generate")
async def ai_generate_trip_plan(req: TripPlanAiGenerateRequest, user: CurrentUser = Depends(require_agency_user)):
    """Drafts a trip plan via the same flight/hotel search + itinerary-
    writing building blocks the client-facing chat planner uses (see
    trip_plans.ai_generate_trip_plan), one shot, no conversation. Returns a
    TripPlanCreate-shaped draft for the agency to review/edit in the same
    editor as a manually-started plan — nothing is saved here."""
    await _require_ai_credits(user)
    try:
        draft = await trip_plans.ai_generate_trip_plan(
            origin=req.origin, destination=req.destination, start_date=req.start_date, end_date=req.end_date,
            adults=req.adults, budget=req.budget, currency=req.currency, preferences=req.preferences,
            wants_flights=req.wants_flights, wants_hotels=req.wants_hotels,
        )
    except Exception:  # noqa: BLE001 — the agency can still build the plan by hand if AI drafting fails outright
        logger.exception("AI trip plan generation failed for agency_id=%s", user.agency_id)
        raise HTTPException(status_code=502, detail="Couldn't generate a draft right now — please try again or build it by hand.")
    await _charge_agency_ai(user, "agency_plan_generated", settings.credit_cost_agency_plan)
    return draft


@router.post("/trip-plans/ai-generate-from-text")
async def ai_generate_trip_plan_from_text(req: TripPlanAiFromTextRequest, user: CurrentUser = Depends(require_agency_user)):
    """The free-text entry point: "Plan a 7-day trip to Japan for 2
    adults" in, a full draft out — parses the sentence into the same
    structured fields the form above collects, then runs the identical
    search-and-draft pipeline. A ValueError here means the text genuinely
    didn't name a destination, not a transient failure, so it's a 422
    asking for a clearer request rather than the 502 "try again" below."""
    await _require_ai_credits(user)
    try:
        draft = await trip_plans.ai_generate_trip_plan_from_text(
            req.request, wants_flights=req.wants_flights, wants_hotels=req.wants_hotels,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:  # noqa: BLE001 — the agency can still build the plan by hand if AI drafting fails outright
        logger.exception("AI trip plan generation from text failed for agency_id=%s", user.agency_id)
        raise HTTPException(status_code=502, detail="Couldn't generate a draft right now — please try again or build it by hand.")
    await _charge_agency_ai(user, "agency_plan_generated", settings.credit_cost_agency_plan)
    return draft


@router.post("/trip-plans/from-planner", status_code=201)
async def create_trip_plan_from_planner(req: TripPlanFromPlannerRequest, user: CurrentUser = Depends(require_agency_user)):
    """Saves the result of a conversational agency-ai-planner session
    (routers/agency_planner.py) — once that chat reaches its "approval"
    step, the frontend posts the interrupt's own trip_request/selected
    flight/selected hotel/itinerary straight here. Converted the same way
    the one-shot ai-generate path is (see
    trip_plans.trip_plan_fields_from_planner), so a plan looks identical
    either way it was built."""
    if req.lead_id is not None and await repo.get_agency_lead(user.agency_id, req.lead_id) is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    raw_fields = trip_plans.trip_plan_fields_from_planner(
        trip_request=req.trip_request, selected_flight=req.selected_flight,
        selected_hotel=req.selected_hotel, itinerary_text=req.itinerary_text,
    )
    # Routed through TripPlanCreate for the same string->date coercion the
    # regular create route gets for free — raw_fields' start_date/end_date
    # are still plain ISO strings from the interrupt payload, and asyncpg
    # (unlike Pydantic) never implicitly parses those for a DATE column.
    validated = TripPlanCreate(lead_id=req.lead_id, is_template=req.is_template, **raw_fields)
    created = await repo.create_trip_plan(
        agency_id=user.agency_id, created_by=user.id, lead_id=validated.lead_id, source="ai_chat", title=validated.title,
        origin=validated.origin, destination=validated.destination, start_date=validated.start_date,
        end_date=validated.end_date, adults=validated.adults, budget=validated.budget, currency=validated.currency,
        cover_image_url=validated.cover_image_url or None, summary=validated.summary,
        itinerary_text=validated.itinerary_text, flight=validated.flight.model_dump() if validated.flight else None,
        hotel=validated.hotel.model_dump() if validated.hotel else None, total_price=validated.total_price,
        is_template=validated.is_template,
    )
    return created


@router.post("/trip-plans/ai-itinerary")
async def trip_plan_itinerary_assist(req: TripPlanItineraryAssistRequest, user: CurrentUser = Depends(require_agency_user)):
    """Drafts/revises just the day-by-day itinerary field using whatever
    is already filled in on the form — no flight/hotel search (contrast
    with ai_generate_trip_plan above, which searches from scratch). Lets
    an agency fill in dates/destination/flight/hotel by hand first, then
    have AI write the day-by-day plan around exactly that."""
    await _require_ai_credits(user)
    try:
        text = await trip_plans.draft_itinerary_from_fields(
            title=req.title, origin=req.origin, destination=req.destination, start_date=req.start_date,
            end_date=req.end_date, adults=req.adults, summary=req.summary,
            flight=req.flight.model_dump() if req.flight else None, hotel=req.hotel.model_dump() if req.hotel else None,
            brief=req.brief, current_itinerary=req.current_itinerary,
        )
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:  # noqa: BLE001
        logger.exception("trip plan itinerary assist failed for agency_id=%s", user.agency_id)
        raise HTTPException(status_code=502, detail="Couldn't draft the itinerary right now — please try again or write it yourself.")
    return {"itinerary_text": text}


# --- feedback -----------------------------------------------------------------

@router.get("/feedback")
async def feedback(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: CurrentUser = Depends(require_agency_user),
):
    """Traveler end-of-chat ratings/comments collected over WhatsApp (see
    routers/whatsapp.py's feedback flow) — collected since that work
    shipped but never surfaced on the dashboard until now."""
    rows, total = await repo.list_agency_feedback(user.agency_id, limit=limit, offset=offset)
    summary = await repo.agency_feedback_summary(user.agency_id)
    return {"feedback": rows, "total": total, **summary}


@router.post("/leads/{lead_id}/whatsapp/resume-ai")
async def resume_whatsapp_ai(lead_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Hands the conversation back to the AI planner — the next message
    the traveler sends will be answered by the graph again instead of
    waiting on a human."""
    conversation = await repo.set_whatsapp_conversation_takeover(user.agency_id, lead_id, False)
    if conversation is None:
        raise HTTPException(status_code=404, detail="This lead has no WhatsApp conversation.")
    return {"human_takeover": conversation["human_takeover"]}


# --- packages (promotion requests) ---------------------------------------------------

@router.get("/packages")
async def packages(user: CurrentUser = Depends(require_agency_user)):
    return {"packages": await repo.list_agency_packages(user.agency_id)}


@router.post("/packages", status_code=201)
async def create_package(req: PackageCreate, user: CurrentUser = Depends(require_agency_admin)):
    pkg = await repo.create_package(user.agency_id, **req.model_dump())
    try:
        agency = await repo.get_agency(user.agency_id)
        if agency:
            await notifications.notify_package_submitted(pkg, agency)
    except Exception:  # noqa: BLE001 — the package is already saved; a notification failure must not fail this call
        logger.exception("package submitted admin notification failed for package_id=%s", pkg["id"])
    return pkg


@router.patch("/packages/{package_id}")
async def update_package(package_id: int, req: PackageUpdate, user: CurrentUser = Depends(require_agency_admin)):
    fields = req.model_dump(exclude_unset=True)
    # image_url is the one field that may legitimately be cleared to null.
    fields = {k: v for k, v in fields.items() if v is not None or k == "image_url"}
    pkg = await repo.update_agency_package(user.agency_id, package_id, **fields)
    if pkg is None:
        raise HTTPException(status_code=404, detail="Package not found")
    try:
        agency = await repo.get_agency(user.agency_id)
        if agency:
            await notifications.notify_package_submitted(pkg, agency)
    except Exception:  # noqa: BLE001 — the package is already saved; a notification failure must not fail this call
        logger.exception("package submitted admin notification failed for package_id=%s", pkg["id"])
    return pkg


@router.delete("/packages/{package_id}")
async def withdraw_package(package_id: int, user: CurrentUser = Depends(require_agency_admin)):
    pkg = await repo.withdraw_agency_package(user.agency_id, package_id)
    if pkg is None:
        raise HTTPException(status_code=404, detail="Package not found")
    return pkg


@router.post("/packages/ai-copy")
async def generate_package_ai_copy(req: PackageAiCopyRequest, user: CurrentUser = Depends(require_agency_admin)):
    """Backs the package form's "Generate with AI" action — drafts a
    summary + highlights from what's already been typed (title,
    destination, duration, optional free-text notes). The agency reviews
    and edits before saving; nothing here writes to the database."""
    try:
        return await package_copy.generate_package_copy(
            title=req.title, destination=req.destination, duration_days=req.duration_days, notes=req.notes
        )
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:  # noqa: BLE001
        logger.exception("AI package copy generation failed for agency_id=%s", user.agency_id)
        raise HTTPException(status_code=502, detail="Couldn't generate copy right now — please try again or write it yourself.")


@router.post("/uploads", status_code=201)
async def upload_file(
    request: Request, user: CurrentUser = Depends(require_agency_admin), file: UploadFile = File(...)
):
    """Uploads a package photo (or any small image) to file storage —
    local disk in development, an S3-compatible bucket in production (see
    app/platform/storage.py) — and returns its public URL. The package
    form calls this once per selected photo, then includes the returned
    URLs in the package create/update payload; this endpoint itself never
    touches the packages table."""
    declared_size = request.headers.get("content-length")
    if declared_size and int(declared_size) > settings.max_upload_mb * 1024 * 1024 * 2:
        # *2: content-length is the whole multipart body (headers/boundary
        # overhead too), not just the file — this is a coarse early
        # rejection to avoid reading an absurdly large upload into memory
        # at all; storage.save_bytes() below still enforces the real limit
        # precisely against the actual decoded file size.
        raise HTTPException(status_code=422, detail=f"File is too large — the limit is {settings.max_upload_mb} MB.")
    data = await file.read()
    try:
        url = storage.save_bytes(
            data,
            content_type=file.content_type or storage.guess_content_type(file.filename or ""),
            category=f"agency-{user.agency_id}",
            filename_hint=file.filename,
        )
    except storage.UploadRejected as e:
        raise HTTPException(status_code=422, detail=str(e))
    except storage.StorageError as e:
        logger.error("upload failed for agency_id=%s: %s", user.agency_id, e)
        raise HTTPException(status_code=502, detail="Upload failed — please try again.")
    return {"url": url}


# --- billing & credits -------------------------------------------------------------

@router.get("/billing")
async def billing(user: CurrentUser = Depends(require_agency_user)):
    invoices = await repo.list_invoices(agency_id=user.agency_id, limit=50)
    # Paddle's checkout overlay reports completion via an in-page browser
    # event, not a page redirect/reload like Stripe — there's no URL to
    # return to and re-sync from, so if that event is ever missed (closed
    # tab, a JS error, a flaky connection), the invoice could stay stuck
    # showing "pending" even though Paddle already has the payment.
    # Reconciling here, every time the billing page loads, is the backstop:
    # normally a no-op (one extra read per pending invoice), but catches
    # exactly that gap without the agency needing to do anything.
    reconciled = False
    for inv in invoices:
        if inv["status"] == "pending" and inv.get("paddle_transaction_id") and settings.paddle_enabled:
            updated = await paddle_gateway.sync_invoice_status(inv)
            if updated:
                inv.update(updated)
                reconciled = True
    if reconciled:
        invoices = await repo.list_invoices(agency_id=user.agency_id, limit=50)
    return {
        "agency": await repo.get_agency(user.agency_id),
        "plans": await repo.list_plans(),
        "invoices": invoices,
        "transactions": await repo.list_credit_transactions(user.agency_id, limit=50),
    }


async def _with_checkout_url(invoice: dict, user: CurrentUser) -> dict:
    """Attaches whatever the CURRENTLY PRIMARY payment gateway needs for
    the frontend to actually collect payment (see
    repo.get_primary_payment_gateway / the Super Admin "Payment gateway"
    setting) — a Stripe-hosted `checkout_url` to redirect to, or a
    `paddle_transaction_id` for the frontend to pass to Paddle.js's
    checkout overlay (fundamentally different integration shapes; see
    paddle_gateway.py's docstring). Falls back to neither — the response is
    just the invoice as before — when the primary gateway isn't actually
    configured (missing API keys) or no gateway is configured at all; the
    frontend then falls back to "awaiting payment confirmation from our
    team" (the original, pre-Stripe flow)."""
    primary = await repo.get_primary_payment_gateway()
    agency = await repo.get_agency(user.agency_id)

    if primary == "paddle" and settings.paddle_enabled:
        try:
            transaction = await paddle_gateway.create_transaction(invoice)
        except AlreadyPaidError:
            # Settled by create_transaction itself (see its docstring) —
            # return the now-paid invoice instead of a checkout to open.
            refreshed = await repo.get_invoice(invoice["id"])
            return {**(refreshed or invoice), "checkout_url": None, "paddle_transaction_id": None}
        except PaddleGatewayError as e:
            raise HTTPException(status_code=502, detail=str(e))
        refreshed = await repo.get_invoice(invoice["id"])
        return {**(refreshed or invoice), "checkout_url": None, "paddle_transaction_id": transaction["id"]}

    if primary == "stripe" and settings.stripe_enabled:
        try:
            checkout_url = await stripe_gateway.create_checkout_session(invoice, agency=agency)
        except StripeGatewayError as e:
            raise HTTPException(status_code=502, detail=str(e))
        # create_checkout_session persists the Stripe session id on the
        # invoice as a side effect — re-fetch so the response (in
        # particular stripe_checkout_session_id) reflects that, instead of
        # echoing back the pre-checkout snapshot the caller passed in.
        refreshed = await repo.get_invoice(invoice["id"])
        return {**(refreshed or invoice), "checkout_url": checkout_url, "paddle_transaction_id": None}

    return {**invoice, "checkout_url": None, "paddle_transaction_id": None}


@router.post("/billing/checkout", status_code=201)
async def checkout(req: CheckoutRequest, user: CurrentUser = Depends(require_agency_admin)):
    """Finds or creates a pending invoice for the chosen plan and, when
    Stripe is configured, a hosted Checkout Session for it — the frontend
    redirects the agency admin there to pay by card. Calling this again
    for the same plan while an invoice is still pending reuses it (and its
    still-open Stripe session, if any) rather than creating a duplicate —
    covers a double-click, or the admin navigating back after a dropped
    connection and retrying. Without Stripe configured, this is unchanged
    from before: a pending invoice the platform team confirms manually."""
    if (await repo.get_agency(user.agency_id) or {}).get("is_platform_owned"):
        raise HTTPException(status_code=409, detail="Plan To Travel's own agency is the platform: it has no plan to buy.")
    plan = await repo.get_plan(req.plan_id)
    if plan is None or not plan["is_active"]:
        raise HTTPException(status_code=404, detail="Plan not found")
    for existing in await repo.list_invoices(agency_id=user.agency_id, status="pending"):
        if existing["plan_id"] == plan["id"]:
            return await _with_checkout_url(existing, user)
    period = {"monthly": " — 1 month", "annual": " — 12 months"}.get(plan["billing_type"], "")
    try:
        invoice = await repo.create_invoice(
            agency_id=user.agency_id,
            plan_id=plan["id"],
            description=f"{plan['name']}{period} ({plan['included_credits']:,} credits)",
            amount_cents=plan["price_cents"],
            currency=plan["currency"],
            credits=plan["included_credits"],
            source="agency",
        )
    except asyncpg.UniqueViolationError:
        # Lost a race against a concurrent checkout click for the same
        # plan (the check above isn't atomic with the insert) — the DB's
        # one-pending-per-plan constraint caught it; use whichever invoice
        # actually landed instead of erroring or duplicating it.
        invoice = None
        for existing in await repo.list_invoices(agency_id=user.agency_id, status="pending"):
            if existing["plan_id"] == plan["id"]:
                invoice = existing
                break
        if invoice is None:
            raise  # extremely unlikely: it was cancelled/paid between the retry and this read
    return await _with_checkout_url(invoice, user)


@router.post("/billing/invoices/{invoice_id}/checkout")
async def checkout_invoice(invoice_id: int, user: CurrentUser = Depends(require_agency_admin)):
    """Pays any pending invoice the agency already owns — including
    commission invoices (plan_id is NULL, source='admin'), which the
    plan-keyed /billing/checkout above can't address since it finds/creates
    invoices by plan id, not invoice id."""
    invoice = await repo.get_invoice(invoice_id)
    if invoice is None or invoice["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if invoice["status"] != "pending":
        raise HTTPException(status_code=409, detail="This invoice is no longer awaiting payment.")
    return await _with_checkout_url(invoice, user)


@router.post("/billing/invoices/{invoice_id}/sync-stripe")
async def sync_stripe_invoice(invoice_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Called right after the agency's browser returns from Stripe
    Checkout (the success redirect) — checks the actual payment status
    with Stripe immediately, so the dashboard reflects "paid" without
    waiting on the webhook to arrive first (it still will, redundantly and
    harmlessly — see repo.mark_invoice_paid_via_stripe)."""
    invoice = await repo.get_invoice(invoice_id)
    if invoice is None or invoice["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if invoice["status"] == "pending" and settings.stripe_enabled:
        updated = await stripe_gateway.sync_invoice_status(invoice)
        if updated:
            return updated
    return invoice


@router.post("/billing/invoices/{invoice_id}/sync-paddle")
async def sync_paddle_invoice(invoice_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Called right after Paddle's checkout overlay fires its
    checkout.completed browser event — the Paddle equivalent of
    sync_stripe_invoice above, checking the transaction's real status with
    Paddle immediately rather than waiting on the webhook."""
    invoice = await repo.get_invoice(invoice_id)
    if invoice is None or invoice["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if invoice["status"] == "pending" and settings.paddle_enabled:
        updated = await paddle_gateway.sync_invoice_status(invoice)
        if updated:
            return updated
    return invoice


# --- refunds ----------------------------------------------------------------------

@router.get("/billing/invoices/{invoice_id}/refund-quote")
async def refund_quote(invoice_id: int, user: CurrentUser = Depends(require_agency_user)):
    """What WOULD be refunded right now, before the agency actually
    submits a request — see refunds.quote_refund for the full calculation.
    Raises 422 with a human-readable reason when the invoice isn't
    eligible at all (wrong status/source, outside the refund window)."""
    invoice = await repo.get_invoice(invoice_id)
    if invoice is None or invoice["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Invoice not found")
    try:
        return await refunds.quote_refund(invoice)
    except refunds.RefundNotEligible as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/billing/invoices/{invoice_id}/refund-request", status_code=201)
async def create_refund_request(
    invoice_id: int, req: RefundRequestCreate, user: CurrentUser = Depends(require_agency_admin)
):
    invoice = await repo.get_invoice(invoice_id)
    if invoice is None or invoice["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Invoice not found")
    try:
        quote = await refunds.quote_refund(invoice)
    except refunds.RefundNotEligible as e:
        raise HTTPException(status_code=422, detail=str(e))
    try:
        created = await repo.create_refund_request(
            invoice_id=invoice_id, agency_id=user.agency_id, requested_by=user.id, reason=req.reason, quote=quote,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="There's already a pending refund request for this invoice.")
    try:
        agency = await repo.get_agency(user.agency_id)
        if agency:
            await notifications.notify_refund_requested(created, agency)
    except Exception:  # noqa: BLE001 — the request is already saved; a notification failure must not fail this call
        logger.exception("refund request admin notification failed for request_id=%s", created["id"])
    return created


@router.get("/billing/refund-requests")
async def list_own_refund_requests(user: CurrentUser = Depends(require_agency_user)):
    rows, total = await repo.list_refund_requests(agency_id=user.agency_id, limit=50)
    # Same reconciliation pattern as GET /billing's invoice sync — checks
    # the real gateway status for any request still 'processing' every
    # time this loads, so the agency sees 'refunded'/'failed' the moment
    # it's actually true without needing an admin to have separately
    # clicked "check status" first. Read-only from the agency's point of
    # view (no decision is made here, just observing what already happened).
    reconciled = False
    for r in rows:
        if r["status"] == "processing":
            updated = await refunds.sync_refund_request(r["id"])
            if updated["status"] != "processing":
                reconciled = True
                if updated["status"] in ("refunded", "failed"):
                    try:
                        agency = await repo.get_agency(updated["agency_id"])
                        if agency:
                            await notifications.notify_refund_status(updated, agency, status=updated["status"])
                    except Exception:  # noqa: BLE001 — the status transition already committed
                        logger.exception("refund status notification failed for request_id=%s", updated["id"])
    if reconciled:
        rows, total = await repo.list_refund_requests(agency_id=user.agency_id, limit=50)
    return {"requests": rows, "total": total}


@router.post("/billing/invoices/{invoice_id}/cancel")
async def cancel_own_invoice(invoice_id: int, user: CurrentUser = Depends(require_agency_admin)):
    invoice = await repo.get_invoice(invoice_id)
    if invoice is None or invoice["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if invoice["source"] != "agency":
        raise HTTPException(
            status_code=403,
            detail="This invoice was issued by Plan To Travel — contact us if you need it cancelled.",
        )
    cancelled = await repo.cancel_invoice(invoice_id)
    if cancelled is None:
        raise HTTPException(status_code=409, detail="Only pending invoices can be cancelled.")
    return cancelled


# --- settings, embed & team ---------------------------------------------------------

@router.get("/settings")
async def get_settings(user: CurrentUser = Depends(require_agency_user)):
    return {"agency": await repo.get_agency(user.agency_id)}


@router.patch("/settings")
async def update_settings(req: AgencySettingsUpdate, user: CurrentUser = Depends(require_agency_admin)):
    fields = req.model_dump(exclude_unset=True)
    # Required columns can't be cleared; optional ones (phone/website/logo) can.
    for required in ("name", "brand_color"):
        if required in fields and fields[required] is None:
            fields.pop(required)
    return {"agency": await repo.update_agency(user.agency_id, **fields)}


@router.post("/settings/rotate-key")
async def rotate_key(user: CurrentUser = Depends(require_agency_admin)):
    return {"agency": await repo.rotate_public_key(user.agency_id)}


# --- WhatsApp channel ---------------------------------------------------------------

@router.get("/whatsapp")
async def get_whatsapp_channel(user: CurrentUser = Depends(require_agency_user)):
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    pending_request = await repo.get_pending_whatsapp_request(user.agency_id)
    return {
        "channel": repo.public_whatsapp_channel(channel),
        "webhook_available": settings.whatsapp_webhook_enabled and settings.whatsapp_encryption_configured,
        "request_pending": pending_request is not None,
    }


@router.get("/whatsapp/inbox")
async def whatsapp_inbox(
    q: str | None = Query(None, max_length=100),
    filter: str = Query("all", pattern="^(all|unread|open|handoff|closed|follow_up|mine)$"),
    limit: int = Query(50, ge=1, le=100),
    before_at: datetime | None = Query(None), before_id: int | None = Query(None, ge=1),
    user: CurrentUser = Depends(require_agency_user),
):
    """The WhatsApp Leads page's customer list for this agency. Page with the
    keyset cursor: pass the last row's `last_at` and `id` as before_at/before_id."""
    rows = await repo.list_whatsapp_inbox(
        user.agency_id, q=q, filter=filter, limit=limit, before_at=before_at, before_id=before_id, user_id=user.id,
    )
    return {"conversations": rows, "has_more": len(rows) == limit}


@router.get("/whatsapp/inbox/{conversation_id}/messages")
async def whatsapp_inbox_messages(
    conversation_id: int, before_id: int | None = Query(None, ge=1), limit: int = Query(40, ge=1, le=100),
    user: CurrentUser = Depends(require_agency_user),
):
    """One customer's conversation, newest page first-loaded (oldest-first order
    inside the page); pass before_id to page back. Another agency's conversation
    id is a plain 404. Reading does not mark it read — see POST .../read."""
    conversation = await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    thread_id = conversation["thread_id"]
    messages, has_more = await repo.list_whatsapp_inbox_messages(thread_id, before_id=before_id, limit=limit)
    conversation = {k: v for k, v in conversation.items() if k != "thread_id"}
    receipts = await repo.whatsapp_receipt_watermarks(user.agency_id, conversation["wa_id"])
    last_customer = await repo.whatsapp_last_customer_message_at(thread_id)
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    return {
        "conversation": conversation, "messages": messages, "has_more": has_more,
        # WhatsApp lets a business send free-form messages only within 24 hours of the customer's last message
        "window_open": _window_open(last_customer),
        "window_closes_at": (last_customer + _WINDOW) if _window_open(last_customer) else None,
        "template_configured": bool(channel and channel.get("outreach_template_name")),
        "ai_resume_minutes": settings.whatsapp_takeover_auto_release_minutes,
        # everything we sent at or before these times has reached / been read on the customer's phone
        "delivered_through": receipts["delivered_through"], "read_through": receipts["read_through"],
    }


_WINDOW = timedelta(hours=24)


def _window_open(last_customer_message_at) -> bool:
    return last_customer_message_at is not None and datetime.now(timezone.utc) - last_customer_message_at < _WINDOW


class WhatsAppOutreachTemplate(BaseModel):
    name: str | None = Field(default=None, max_length=512, pattern=r"^[a-z0-9_]+$")
    language: str = Field(default="en", pattern=r"^[a-z]{2,3}(_[A-Z]{2})?$")
    body: str | None = Field(default=None, max_length=1024)


@router.put("/whatsapp/outreach-template")
async def set_outreach_template(req: WhatsAppOutreachTemplate, user: CurrentUser = Depends(require_agency_admin)):
    """The approved message template used to start a chat or reopen one after 24 hours. It lives in
    the agency's own Meta account; this stores its name and language (and optionally its text, so
    the chat can show what was sent). {{1}} is filled with the customer's first name, {{2}} with
    the agency name."""
    if not await repo.set_whatsapp_outreach_template(user.agency_id, req.name or None, req.language, (req.body or "").strip() or None):
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    return repo.public_whatsapp_channel(await repo.get_whatsapp_channel_by_agency(user.agency_id))


class WhatsAppInboxStart(BaseModel):
    lead_id: int | None = None
    phone: str | None = Field(default=None, max_length=32)
    name: str | None = Field(default=None, max_length=120)


@router.post("/whatsapp/inbox/start", status_code=201)
async def whatsapp_inbox_start(req: WhatsAppInboxStart, user: CurrentUser = Depends(require_agency_user)):
    """Opens (or finds) a chat with a lead of this agency, or with a new number — a new number
    becomes a lead. Sends nothing; the first message to a customer who hasn't written must be a
    template (see /template)."""
    if (req.lead_id is None) == (req.phone is None):
        raise HTTPException(status_code=422, detail="Give either a lead or a phone number.")
    if req.lead_id is not None:
        lead = await repo.get_agency_lead(user.agency_id, req.lead_id)
        if lead is None:
            raise HTTPException(status_code=404, detail="Lead not found")
    else:
        digits = re.sub(r"\D", "", req.phone or "")
        if not 8 <= len(digits) <= 15:
            raise HTTPException(status_code=422, detail="Enter the number with its country code, e.g. +971 50 123 4567.")
        created = await repository.upsert_lead(
            (req.name or "").strip() or "WhatsApp customer", "", f"+{digits}", agency_id=user.agency_id, source="whatsapp_outreach",
        )
        lead = await repo.get_agency_lead(user.agency_id, created["id"])
    conversation = await _ensure_whatsapp_conversation(user.agency_id, lead)
    return {"conversation_id": conversation["id"], "lead_id": lead["id"]}


@router.post("/whatsapp/inbox/{conversation_id}/template", status_code=201)
async def whatsapp_inbox_send_template(conversation_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Sends the agency's approved outreach template to this customer: the one kind of message
    WhatsApp allows outside the 24-hour window. When the customer replies, the window opens."""
    conversation = await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if channel is None or not channel["is_active"]:
        raise HTTPException(status_code=409, detail="Your WhatsApp channel isn't connected.")
    template = channel.get("outreach_template_name")
    if not template:
        raise HTTPException(status_code=409, detail="No outreach template is set up yet. Add one in Embed & branding, WhatsApp.")
    agency = await repo.get_agency(user.agency_id)
    body = channel.get("outreach_template_body") or ""
    wanted = len(set(re.findall(r"\{\{(\d+)\}\}", body))) if body else 2
    first_name = ((conversation["name"] or "").split() or ["there"])[0]
    params = [first_name, (agency or {}).get("name") or ""][:wanted]
    try:
        wamid = await send_template_message(
            phone_number_id=channel["phone_number_id"], access_token=crypto.decrypt_secret(channel["access_token_encrypted"]),
            to=conversation["wa_id"], template_name=template, language_code=channel.get("outreach_template_lang") or "en",
            body_params=params,
        )
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail=f"WhatsApp rejected the template: {str(e)[:240]}") from e
    shown = body
    for i, value in enumerate(params, start=1):
        shown = shown.replace("{{%d}}" % i, value)
    message = await repository.add_message(
        conversation["thread_id"], "assistant", shown or f"Template message \u201c{template}\u201d sent",
        metadata={"sent_by": "agent", "agent_user_id": user.id, "template": template, **({"wamid": wamid} if wamid else {})},
    )
    if wamid:
        await repo.record_whatsapp_outbound(wamid, channel["phone_number_id"], conversation["wa_id"])
    if conversation["lead_id"]:
        await repo.set_whatsapp_conversation_takeover(user.agency_id, conversation["lead_id"], True)
    await ws_manager.manager.broadcast(user.agency_id, {"type": "whatsapp_message", "wa_id": conversation["wa_id"]})
    return message


@router.get("/whatsapp/inbox/{conversation_id}/profile")
async def whatsapp_inbox_profile(conversation_id: int, user: CurrentUser = Depends(require_agency_user)):
    """The customer's profile: contact details, lead info, activity counts, trips, consent."""
    profile = await repo.get_whatsapp_inbox_profile(user.agency_id, conversation_id)
    if profile is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return profile


_LINK_RE = re.compile(r"https?://[^\s)\]>]+")


def _conversation_links(rows: list[dict]) -> list[dict]:
    """Links and files sent to the customer, newest first, each labelled with the text
    just before it (same line, else the nearest earlier line) — covers every
    link-sending message without each one needing structured data."""
    out, seen = [], set()
    for row in rows:
        found: list[tuple[str, str]] = []
        pdf = (row["metadata"] or {}).get("proposal_pdf_url")
        if pdf:
            found.append((pdf, "Proposal PDF"))
        lines = row["content"].split("\n")
        for i, line in enumerate(lines):
            m = _LINK_RE.search(line)
            if not m:
                continue
            label = re.sub(r"[:\s—-]+$", "", line[: m.start()]).strip()
            if not label:
                label = next((lines[j].strip() for j in range(i - 1, -1, -1) if lines[j].strip()), "")
            label = re.sub(r"[:\s—-]+$", "", re.sub(r"^\d+[.)]\s*", "", label).replace("*", "")).strip() or "Link"
            found.append((m.group(0), label[:120]))
        for url, label in found:
            if url in seen:
                continue
            seen.add(url)
            out.append({"url": url, "label": label, "created_at": row["created_at"], "is_pdf": ".pdf" in url.lower().split("?")[0]})
    return out


@router.get("/whatsapp/inbox/{conversation_id}/links")
async def whatsapp_inbox_links(conversation_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Every link and file (itinerary and proposal PDFs, payment links) sent in this chat."""
    conversation = await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    rows = await repo.list_whatsapp_inbox_link_messages(conversation["thread_id"])
    return {"links": _conversation_links(rows)}


class WhatsAppLifecycleSet(BaseModel):
    state: Literal["active", "paused", "closed", "follow_up_required"]
    reason: str | None = Field(default=None, max_length=200)


@router.post("/whatsapp/inbox/{conversation_id}/lifecycle")
async def whatsapp_inbox_set_lifecycle(
    conversation_id: int, req: WhatsAppLifecycleSet, user: CurrentUser = Depends(require_agency_user),
):
    """An agent closes, reopens, pauses or flags a conversation for follow-up. Recorded
    in the conversation's audit trail; never sends anything to the customer."""
    conversation = await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    if req.state == "follow_up_required" and conversation["marketing_opt_out"]:
        raise HTTPException(status_code=409, detail="This customer has opted out of follow-up messages.")
    await repo.set_whatsapp_lifecycle(
        user.agency_id, conversation_id, req.state, reason=req.reason or "agent_action", actor=f"agent:{user.id}",
    )
    updated = await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id)
    return {k: v for k, v in updated.items() if k != "thread_id"}


class WhatsAppAssign(BaseModel):
    assign_to_me: bool


@router.post("/whatsapp/inbox/{conversation_id}/assign")
async def whatsapp_inbox_assign(conversation_id: int, req: WhatsAppAssign, user: CurrentUser = Depends(require_agency_user)):
    """Assigns the conversation to the signed-in user, or clears the assignment.
    (Only yourself: the id is never taken from the request.)"""
    if not await repo.assign_whatsapp_conversation(
        user.agency_id, conversation_id, user.id if req.assign_to_me else None, actor=f"agent:{user.id}",
    ):
        raise HTTPException(status_code=404, detail="Conversation not found")
    updated = await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id)
    return {k: v for k, v in updated.items() if k != "thread_id"}


@router.get("/whatsapp/inbox/{conversation_id}/history")
async def whatsapp_inbox_history(conversation_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Audit trail: lifecycle changes, opt-outs, assignments — who and when."""
    if await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id) is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return {"events": await repo.list_whatsapp_conversation_events(user.agency_id, conversation_id)}


@router.post("/whatsapp/inbox/{conversation_id}/read", status_code=204)
async def whatsapp_inbox_mark_read(conversation_id: int, user: CurrentUser = Depends(require_agency_user)):
    if await repo.get_whatsapp_inbox_conversation(user.agency_id, conversation_id) is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    await repo.mark_whatsapp_inbox_read(user.agency_id, conversation_id)


@router.post("/whatsapp/test")
async def test_whatsapp_channel(req: WhatsAppTestMessage, user: CurrentUser = Depends(require_agency_admin)):
    """Sends a real WhatsApp message using whatever's actually on file —
    not a simulated/dry-run check — so a success here is genuine proof
    the stored phone_number_id + access token work, the same way a
    failure surfaces Meta's own real reason (expired/invalid token, or
    the recipient hasn't messaged this number in the last 24h, which
    free-form text sends require — see whatsapp_gateway._meta_error_message)
    rather than the admin finding out only when a real traveler's message
    goes unanswered."""
    channel = await repo.get_whatsapp_channel_by_agency(user.agency_id)
    if not channel:
        raise HTTPException(status_code=404, detail="Connect WhatsApp before sending a test message.")
    access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
    to = req.to.lstrip("+")
    try:
        await send_text_message(
            phone_number_id=channel["phone_number_id"], access_token=access_token, to=to,
            text="This is a test message from Plan To Travel — your WhatsApp integration is working correctly.",
        )
    except WhatsAppSendError as e:
        raise HTTPException(status_code=502, detail=f"Test message failed: {e}")
    return {"status": "sent"}


@router.post("/whatsapp/request", status_code=201)
async def request_whatsapp_setup(req: WhatsAppRequestCreate, user: CurrentUser = Depends(require_agency_admin)):
    """For an agency that would rather not touch Meta's developer console
    themselves — the platform team sees this in their WhatsApp requests
    queue and connects the number on the agency's behalf (see
    routers/admin.py), which also marks this request fulfilled."""
    request = await repo.create_whatsapp_setup_request(user.agency_id, req.note)
    if request["is_new"]:
        try:
            await notifications.notify_whatsapp_setup_requested(request)
        except Exception:  # noqa: BLE001 — the request is already saved; a notification failure must not fail this call
            logger.exception("WhatsApp setup request admin notification failed for agency_id=%s", user.agency_id)
    return request


@router.get("/team")
async def team(user: CurrentUser = Depends(require_agency_user)):
    return {"members": await repo.list_agency_users(user.agency_id)}


async def _require_free_seat(agency_id: int) -> None:
    """Team size is a plan limit (plans.max_team_seats; NULL = unlimited)."""
    limit = (await repo.get_agency(agency_id) or {}).get("plan_max_team_seats")
    if limit is None:
        return
    active = sum(1 for member in await repo.list_agency_users(agency_id) if member.get("is_active"))
    if active >= limit:
        raise HTTPException(status_code=409, detail=f"Your plan includes {limit} team member{'s' if limit != 1 else ''}. Upgrade your plan to add more.")


@router.post("/team", status_code=201)
async def add_team_member(req: TeamMemberCreate, user: CurrentUser = Depends(require_agency_admin)):
    await _require_free_seat(user.agency_id)
    try:
        return await repo.create_user(
            email=req.email,
            password_hash=await hash_password(req.password),
            full_name=req.full_name.strip(),
            role=req.role,
            agency_id=user.agency_id,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="An account with this email already exists.")


@router.patch("/team/{member_id}")
async def toggle_team_member(member_id: int, req: ActiveToggle, user: CurrentUser = Depends(require_agency_admin)):
    if member_id == user.id and not req.is_active:
        raise HTTPException(status_code=400, detail="You can't deactivate your own account.")
    if req.is_active:
        await _require_free_seat(user.agency_id)
    member = await repo.set_agency_user_active(user.agency_id, member_id, req.is_active)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    return member
