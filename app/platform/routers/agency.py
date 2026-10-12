"""The travel agency's own dashboard API. Every query is scoped to the
signed-in user's agency_id (taken from their DB row via the auth
dependency — never from the request), so one agency can never read or
change another's data."""
import csv
import io
import logging
import re
from typing import Literal

import asyncpg
import jwt
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse

from app.config import settings
from app.db import repository
from app.llm import LLMNotConfigured
from app.platform import analytics, crypto, notifications, package_copy, paddle_gateway, proposal_pdf, proposals, refunds, repo, storage, stripe_gateway, ws_manager
from app.platform.deps import AGENCY_ROLES, CurrentUser, require_agency_admin, require_agency_user
from app.platform.schemas import (
    ActiveToggle,
    AgencySettingsUpdate,
    CheckoutRequest,
    LeadUpdate,
    PackageAiCopyRequest,
    PackageCreate,
    PackageUpdate,
    ProposalSend,
    ProposalSendAll,
    RefundRequestCreate,
    TeamMemberCreate,
    WhatsAppRequestCreate,
    WhatsAppReplySend,
    WhatsAppTestMessage,
)
from app.platform.paddle_gateway import AlreadyPaidError, PaddleGatewayError
from app.platform.security import decode_access_token, hash_password
from app.platform.stripe_gateway import StripeGatewayError
from app.platform.whatsapp_gateway import WhatsAppSendError, send_post_booking_menu, send_text_message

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
    if req.booking_value_cents is not None and req.booking_value_cents > 0 and settings.booking_commission_bps > 0:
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
    return await repo.create_whatsapp_conversation(
        agency_id, wa_id, thread["id"], lead["id"], lead["name"], menu_pending=False,
    )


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

    try:
        access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
        await send_text_message(
            phone_number_id=channel["phone_number_id"], access_token=access_token,
            to=conversation["wa_id"], text=req.text,
        )
    except (WhatsAppSendError, ValueError) as e:
        raise HTTPException(status_code=502, detail="Could not send that message on WhatsApp — please try again.") from e

    message = await repository.add_message(
        conversation["thread_id"], "assistant", req.text, metadata={"sent_by": "agent", "agent_user_id": user.id},
    )
    await repo.set_whatsapp_conversation_takeover(user.agency_id, lead_id, True)
    await ws_manager.manager.broadcast(user.agency_id, {"type": "whatsapp_message", "wa_id": conversation["wa_id"]})
    return message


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
    try:
        await notifications.notify_proposal_sent(
            lead, agency,
            proposals=[{"label": req.label, "title": req.title, "currency": req.currency, "total_price": req.total_price, "pdf_url": url}],
        )
    except Exception:  # noqa: BLE001 — the WhatsApp send already succeeded; an email failure must not fail this call
        logger.exception("proposal sent email failed for lead_id=%s", lead_id)
    await ws_manager.manager.broadcast(user.agency_id, {"type": "whatsapp_message", "wa_id": conversation["wa_id"]})
    return {**message, "pdf_url": url}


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


@router.post("/team", status_code=201)
async def add_team_member(req: TeamMemberCreate, user: CurrentUser = Depends(require_agency_admin)):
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
    member = await repo.set_agency_user_active(user.agency_id, member_id, req.is_active)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    return member
