"""Platform operator (super admin) API: analytics across all agencies,
agency onboarding/approval/suspension, credits, account access, pricing
plans, invoices/sales, and package-promotion review."""
import csv
import io
import logging
from typing import Literal

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse

from app.config import settings
from app.db import repository
from app.platform import analytics, crypto, notifications, refunds, repo
from app.platform.deps import CurrentUser, require_super_admin
from app.platform.schemas import (
    ActiveToggle,
    AdminAgencyCreate,
    AdminAgencyUpdate,
    CreditAdjust,
    DemoRequestUpdate,
    InvoiceCreate,
    PackageReview,
    PasswordReset,
    PaymentGatewayUpdate,
    PlanCreate,
    PlanUpdate,
    ProviderStatusUpdate,
    RefundPolicyUpdate,
    RefundReview,
    WhatsAppChannelConnect,
    WhatsAppTestMessage,
)
from app.platform.security import create_access_token, hash_password
from app.platform.whatsapp_gateway import WhatsAppSendError, send_text_message

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_super_admin)])


@router.get("/openapi.json", include_in_schema=False)
async def api_schema(request: Request):
    """The API's OpenAPI schema for staff (QA, integrations). The public /docs, /redoc and /openapi.json are switched off outside
    local development because they list every endpoint to anyone; this is the same schema behind the Super Admin sign-in."""
    return JSONResponse(request.app.openapi())
logger = logging.getLogger("trip_planner.platform.admin")


@router.get("/overview")
async def overview(days: int = Query(default=30, ge=1, le=365)):
    return await analytics.platform_overview(days)


# --- the platform's own agency (Plan To Travel's main website) ------------------------

@router.get("/main-agency")
async def main_agency():
    """The platform-owned agency behind the main website: its record, current figures and team."""
    agency = await repo.get_platform_agency()
    if agency is None:
        raise HTTPException(status_code=404, detail="The main agency hasn't been created yet.")
    return {
        "agency": agency,
        "users": await repo.list_agency_users(agency["id"]),
        "stats": await analytics.agency_stats(agency["id"]),
        "whatsapp": {"channel": repo.public_whatsapp_channel(await repo.get_whatsapp_channel_by_agency(agency["id"]))},
    }


@router.post("/main-agency/session")
async def main_agency_session(admin: CurrentUser = Depends(require_super_admin)):
    """An explicit, short-lived (8 h max) session for working inside the main agency's own dashboard with
    the same screens an independent agency uses. It is a separate token: inside it the user is an
    agency_admin of the main agency and can NOT call any /api/admin route, so this never widens what
    anyone can do; to return to the super-admin console, drop it and use the normal session."""
    agency = await repo.get_platform_agency()
    if agency is None:
        raise HTTPException(status_code=404, detail="The main agency hasn't been created yet.")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=agency["id"],
        action="main_agency.session", details={},
    )
    user = await repo.get_user(admin.id)
    return {
        "access_token": create_access_token(admin.id, "super_admin", None, acting_agency_id=agency["id"]),
        "token_type": "bearer",
        "user": {**{k: user[k] for k in ("id", "email", "full_name", "avatar_url", "last_login_at", "created_at")},
                 "role": "agency_admin", "agency_id": agency["id"], "acting_super_admin": True},
        "agency": agency,
    }


# --- agencies -----------------------------------------------------------------

@router.get("/agencies")
async def list_agencies(
    status: Literal["pending", "active", "suspended"] | None = None,
    q: str | None = Query(default=None, max_length=100),
):
    return {"agencies": await repo.list_agencies(status=status, q=q)}


def _csv_safe(value) -> str:
    # Same spreadsheet-formula-injection guard as agency.py's leads export —
    # an agency-supplied name/website starting with "=", "+", "-" or "@"
    # must not execute as a formula when this is opened in a spreadsheet.
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


@router.get("/agencies/export.csv")
async def export_agencies(
    status: Literal["pending", "active", "suspended"] | None = None,
    q: str | None = Query(default=None, max_length=100),
):
    """Every row the Agencies table can show, as a CSV — same filters
    (status/search) as the table itself, so "export what I'm looking at"
    does what it says. Declared ABOVE /agencies/{agency_id} so "export.csv"
    is never mistaken for an agency id."""
    rows = await repo.list_agencies(status=status, q=q)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Name", "Slug", "Contact email", "Contact phone", "Website", "Status", "Plan",
        "Credits balance", "AI searches (30d)", "Leads", "WhatsApp connected", "WhatsApp number",
        "Joined",
    ])
    for r in rows:
        writer.writerow([_csv_safe(v) for v in (
            r["name"], r["slug"], r["contact_email"], r["contact_phone"], r["website"], r["status"],
            r["plan_name"], r["credits_balance"], r["searches_30d"], r["leads_total"],
            "Yes" if r["whatsapp_connected"] else "No", r["whatsapp_number"],
            r["created_at"].isoformat() if r["created_at"] else "",
        )])
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="agencies.csv"'},
    )


@router.post("/agencies", status_code=201)
async def create_agency(req: AdminAgencyCreate, admin: CurrentUser = Depends(require_super_admin)):
    try:
        agency, _ = await repo.create_agency_with_owner(
            name=req.name.strip(),
            contact_email=req.contact_email,
            contact_phone=(req.contact_phone or "").strip() or None,
            website=req.website,
            owner_email=req.owner_email,
            owner_password_hash=await hash_password(req.owner_password),
            owner_full_name=req.owner_full_name.strip(),
            status="pending",
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="A user with the owner email already exists.")
    except repo.AgencyNameTaken as e:
        raise HTTPException(status_code=409, detail=str(e))
    if req.activate:
        agency = await repo.approve_agency(agency["id"], settings.trial_credits)
        await _notify_agency_approved(agency)
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=agency["id"],
        action="agency.create", details={"name": req.name.strip(), "owner_email": req.owner_email, "activated": req.activate},
    )
    return agency


async def _notify_agency_approved(agency: dict) -> None:
    try:
        await notifications.notify_agency_approved(agency)
    except Exception:  # noqa: BLE001 — the approval already committed; an email failure must not fail it
        logger.exception("agency approval email failed for agency_id=%s", agency.get("id"))


async def _require_agency(agency_id: int) -> dict:
    agency = await repo.get_agency(agency_id)
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found")
    return agency


@router.get("/agencies/{agency_id}")
async def agency_detail(agency_id: int):
    agency = await _require_agency(agency_id)
    whatsapp_channel = await repo.get_whatsapp_channel_by_agency(agency_id)
    whatsapp_request = await repo.get_pending_whatsapp_request(agency_id)
    return {
        "agency": agency,
        "users": await repo.list_agency_users(agency_id),
        "transactions": await repo.list_credit_transactions(agency_id, limit=30),
        "invoices": await repo.list_invoices(agency_id=agency_id, limit=30),
        "packages": await repo.list_agency_packages(agency_id),
        "stats": await analytics.agency_stats(agency_id),
        "whatsapp": {
            "channel": repo.public_whatsapp_channel(whatsapp_channel),
            "request_pending": whatsapp_request is not None,
        },
    }


@router.patch("/agencies/{agency_id}")
async def update_agency(agency_id: int, req: AdminAgencyUpdate, admin: CurrentUser = Depends(require_super_admin)):
    previous = await _require_agency(agency_id)
    fields = req.model_dump(exclude_unset=True)
    audit_details = dict(fields)
    if previous.get("is_platform_owned") and (
        {"status", "plan_id", "clear_plan", "current_period_end"} & set(fields)
    ):
        raise HTTPException(
            status_code=409,
            detail="Plan To Travel's own agency can't be suspended or put on a plan: it is the platform itself.",
        )
    clear_plan = fields.pop("clear_plan", False)
    new_status = fields.pop("status", None)
    if "plan_id" in fields and fields["plan_id"] is not None and await repo.get_plan(fields["plan_id"]) is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    for required in ("name", "contact_email"):
        if required in fields and fields[required] is None:
            fields.pop(required)
    if "plan_id" in fields and fields["plan_id"] is None:
        fields.pop("plan_id")
    if clear_plan:
        fields["plan_id"] = None
        fields["current_period_end"] = None
    agency = await repo.update_agency(agency_id, **fields)
    if new_status == "active":
        agency = await repo.approve_agency(agency_id, settings.trial_credits)
        if previous.get("status") != "active":
            await _notify_agency_approved(agency)
    elif new_status is not None:
        agency = await repo.update_agency(agency_id, status=new_status)
    if audit_details:
        await repo.record_admin_action(
            admin_user_id=admin.id, admin_email=admin.email, agency_id=agency_id,
            action="agency.update", details=audit_details,
        )
    return agency


@router.post("/agencies/{agency_id}/credits")
async def adjust_credits(agency_id: int, req: CreditAdjust, admin: CurrentUser = Depends(require_super_admin)):
    if (await _require_agency(agency_id)).get("is_platform_owned"):
        raise HTTPException(status_code=409, detail="Plan To Travel's own agency is unmetered and has no credits.")
    balance = await repo.adjust_credits(
        agency_id, req.delta, "manual_adjustment", f"{req.reason} (by {admin.email})"
    )
    if balance is None:
        raise HTTPException(status_code=409, detail="That would take the balance below zero.")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=agency_id,
        action="agency.credits_adjust", details={"delta": req.delta, "reason": req.reason, "new_balance": balance},
    )
    return {"agency": await repo.get_agency(agency_id)}


# --- WhatsApp: connect on an agency's behalf, and the setup-request queue ------------

@router.get("/whatsapp-requests")
async def whatsapp_requests():
    """Agencies that asked the platform team to set up their WhatsApp
    number instead of doing it themselves (see agency.py's
    /whatsapp/request) — connecting the channel below for that agency
    marks its request fulfilled automatically."""
    return {"requests": await repo.list_pending_whatsapp_requests()}


@router.post("/whatsapp-requests/{agency_id}/dismiss")
async def dismiss_whatsapp_request(agency_id: int, admin: CurrentUser = Depends(require_super_admin)):
    await _require_agency(agency_id)
    await repo.resolve_whatsapp_setup_request(agency_id, "dismissed")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=agency_id, action="whatsapp_request.dismiss",
    )
    return {"ok": True}


@router.post("/agencies/{agency_id}/whatsapp", status_code=201)
async def connect_agency_whatsapp(agency_id: int, req: WhatsAppChannelConnect, admin: CurrentUser = Depends(require_super_admin)):
    """The admin-side counterpart to the agency's own self-service connect
    (agency.py) — same underlying channel, same encryption, same "edit
    without re-entering secrets" behavior (access_token/app_secret
    optional, kept as-is when omitted — see agency.py's
    connect_whatsapp_channel for the full rationale), just entered by the
    platform team on the agency's behalf instead of requiring the agency
    to navigate Meta's developer console themselves."""
    await _require_agency(agency_id)
    if not (settings.whatsapp_webhook_enabled and settings.whatsapp_encryption_configured):
        raise HTTPException(status_code=503, detail="WhatsApp isn't set up on this platform yet.")
    existing = await repo.get_whatsapp_channel_by_agency(agency_id)
    if not existing and not req.access_token:
        raise HTTPException(status_code=422, detail="Access token is required to connect for the first time.")
    if not existing and not req.app_secret:
        raise HTTPException(status_code=422, detail="App secret is required to connect for the first time.")

    access_token_encrypted = crypto.encrypt_secret(req.access_token) if req.access_token else existing["access_token_encrypted"]
    app_secret_encrypted = (
        crypto.encrypt_secret(req.app_secret) if req.app_secret
        else (existing["app_secret_encrypted"] if existing else None)
    )
    try:
        channel = await repo.upsert_whatsapp_channel(
            agency_id,
            phone_number_id=req.phone_number_id,
            access_token_encrypted=access_token_encrypted,
            waba_id=req.waba_id,
            display_phone_number=req.display_phone_number,
            app_secret_encrypted=app_secret_encrypted,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="This WhatsApp phone number is already connected to another agency.")
    await repo.resolve_whatsapp_setup_request(agency_id, "fulfilled")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=agency_id,
        action="agency.whatsapp_connect", details={"phone_number_id": req.phone_number_id},
    )
    return {"channel": repo.public_whatsapp_channel(channel)}


@router.delete("/agencies/{agency_id}/whatsapp", status_code=204)
async def disconnect_agency_whatsapp(agency_id: int, admin: CurrentUser = Depends(require_super_admin)):
    await _require_agency(agency_id)
    await repo.delete_whatsapp_channel(agency_id)
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=agency_id, action="agency.whatsapp_disconnect",
    )


@router.post("/agencies/{agency_id}/whatsapp/test")
async def test_agency_whatsapp(agency_id: int, req: WhatsAppTestMessage):
    """Admin-side counterpart to agency.py's test_whatsapp_channel — sends
    a real WhatsApp message using whatever's on file for this agency, so
    the platform team can confirm a connection they set up on an
    agency's behalf is actually working before telling the agency it's done."""
    await _require_agency(agency_id)
    channel = await repo.get_whatsapp_channel_by_agency(agency_id)
    if not channel:
        raise HTTPException(status_code=404, detail="Connect WhatsApp for this agency before sending a test message.")
    access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
    to = req.to.lstrip("+")
    try:
        await send_text_message(
            phone_number_id=channel["phone_number_id"], access_token=access_token, to=to,
            text="This is a test message from Plan To Travel — this agency's WhatsApp integration is working correctly.",
        )
    except WhatsAppSendError as e:
        raise HTTPException(status_code=502, detail=f"Test message failed: {e}")
    return {"status": "sent"}


# --- unified inquiry log: every lead, across every agency and channel ---------------

@router.get("/leads")
async def list_leads(
    source: Literal[
        "plan_download", "package_enquiry", "whatsapp", "flight_booking", "flight_booking_hold", "hotel_booking",
    ] | None = None,
    status: Literal["new", "contacted", "quoted", "booked", "lost"] | None = None,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    """Every customer touchpoint the platform knows about, in one place —
    a WhatsApp conversation, a plan download, a package enquiry, or a
    direct flight/hotel booking, from any agency. The single deliberately-
    not-tenant-scoped query in the app; see repo.list_all_leads."""
    rows, total = await repo.list_all_leads(source=source, status=status, q=q, limit=limit, offset=offset)
    return {"leads": rows, "total": total}


# --- bookings (real flight/hotel purchases, across every agency) --------------

@router.get("/bookings")
async def admin_bookings(
    agency_id: int | None = None,
    status: Literal["pending", "on_hold", "booked", "failed"] | None = None,
    channel: Literal["flight_booking", "flight_booking_hold", "hotel_booking"] | None = None,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    """Every real booking from every agency — optionally narrowed to one
    (the `agency_id` filter). See repo.list_all_bookings."""
    rows, total = await repo.list_all_bookings(
        agency_id=agency_id, status=status, channel=channel, q=q, limit=limit, offset=offset,
    )
    return {"bookings": rows, "total": total}


@router.get("/bookings/totals")
async def admin_booking_totals(agency_id: int | None = None):
    """Grouped-by-currency financial totals — platform-wide, or scoped to
    one agency via the same `agency_id` filter as the list above. Never
    summed across currencies — see repo.get_booking_financial_totals."""
    return await repo.get_booking_financial_totals(agency_id=agency_id)


@router.get("/leads/{lead_id}")
async def lead_detail(lead_id: int):
    lead = await repo.get_lead_admin(lead_id)
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    return lead


@router.get("/leads/{lead_id}/whatsapp")
async def lead_whatsapp_conversation(lead_id: int):
    conversation = await repo.get_whatsapp_conversation_by_lead_admin(lead_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="This lead has no WhatsApp conversation.")
    messages = await repo.list_whatsapp_timeline(conversation["thread_id"])
    return {
        "wa_id": conversation["wa_id"],
        "contact_name": conversation["contact_name"],
        "human_takeover": conversation["human_takeover"],
        "messages": messages,
    }


# --- demo requests ----------------------------------------------------------------

@router.get("/contact-messages")
async def list_contact_messages(limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0)):
    rows, total = await repo.list_contact_messages(limit=limit, offset=offset)
    return {"messages": rows, "total": total}


@router.get("/demo-requests")
async def list_demo_requests(
    status: Literal["new", "contacted", "scheduled", "completed", "dismissed"] | None = None,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    rows, total = await repo.list_demo_requests(status=status, limit=limit, offset=offset)
    return {"requests": rows, "total": total}


@router.get("/demo-requests/{request_id}")
async def demo_request_detail(request_id: int):
    req = await repo.get_demo_request(request_id)
    if req is None:
        raise HTTPException(status_code=404, detail="Demo request not found")
    return req


@router.patch("/demo-requests/{request_id}")
async def update_demo_request(request_id: int, req: DemoRequestUpdate, admin: CurrentUser = Depends(require_super_admin)):
    updated = await repo.update_demo_request_status(request_id, req.status)
    if updated is None:
        raise HTTPException(status_code=404, detail="Demo request not found")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email,
        action="demo_request.status_update", details={"request_id": request_id, "status": req.status},
    )
    return updated


# --- dashboard users (client authentication) ------------------------------------------

@router.patch("/users/{user_id}")
async def set_user_active(user_id: int, req: ActiveToggle, admin: CurrentUser = Depends(require_super_admin)):
    user = await repo.set_user_active(user_id, req.is_active)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=user.get("agency_id"),
        action="user.active_toggle", details={"user_id": user_id, "email": user.get("email"), "is_active": req.is_active},
    )
    return user


@router.post("/users/{user_id}/reset-password")
async def reset_password(user_id: int, req: PasswordReset, admin: CurrentUser = Depends(require_super_admin)):
    user = await repo.get_user(user_id)
    if user is None or user["role"] == "super_admin":
        raise HTTPException(status_code=404, detail="User not found")
    await repo.set_user_password(user_id, await hash_password(req.new_password))
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=user.get("agency_id"),
        action="user.password_reset", details={"user_id": user_id, "email": user.get("email")},
    )
    return {"ok": True}


# --- packages review -------------------------------------------------------------

@router.get("/packages")
async def list_packages(
    status: Literal["pending", "live", "scheduled", "expired", "rejected", "removed"] | None = None,
):
    return {"packages": await repo.list_packages_for_review(status)}


@router.post("/packages/{package_id}/review")
async def review_package(package_id: int, req: PackageReview, admin: CurrentUser = Depends(require_super_admin)):
    status = {"approve": "approved", "reject": "rejected", "remove": "removed"}[req.action]
    pkg = await repo.review_package(
        package_id,
        status=status,
        starts_at=req.starts_at if req.action == "approve" else None,
        ends_at=req.ends_at if req.action == "approve" else None,
        note=(req.note or "").strip() or None,
    )
    if pkg is None:
        raise HTTPException(status_code=404, detail="Package not found")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=pkg.get("agency_id"),
        action="package.review", details={"package_id": package_id, "action": req.action, "note": req.note},
    )
    return pkg


# --- plans ----------------------------------------------------------------------

@router.get("/plans")
async def list_plans():
    return {"plans": await repo.list_plans(include_inactive=True)}


@router.post("/plans", status_code=201)
async def create_plan(req: PlanCreate, admin: CurrentUser = Depends(require_super_admin)):
    try:
        plan = await repo.create_plan(**req.model_dump())
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="A plan with this code already exists.")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, action="plan.create", details=req.model_dump(),
    )
    return plan


@router.patch("/plans/{plan_id}")
async def update_plan(plan_id: int, req: PlanUpdate, admin: CurrentUser = Depends(require_super_admin)):
    plan = await repo.update_plan(plan_id, **req.model_dump(exclude_none=True))
    if plan is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email,
        action="plan.update", details={"plan_id": plan_id, **req.model_dump(exclude_none=True)},
    )
    return plan


# --- invoices / sales -------------------------------------------------------------

@router.get("/invoices")
async def list_invoices(status: Literal["pending", "paid", "cancelled"] | None = None):
    return {"invoices": await repo.list_invoices(status=status)}


@router.post("/invoices", status_code=201)
async def create_invoice(req: InvoiceCreate, admin: CurrentUser = Depends(require_super_admin)):
    await _require_agency(req.agency_id)
    try:
        if req.plan_id is not None:
            plan = await repo.get_plan(req.plan_id)
            if plan is None:
                raise HTTPException(status_code=404, detail="Plan not found")
            invoice = await repo.create_invoice(
                agency_id=req.agency_id,
                plan_id=plan["id"],
                description=req.description or f"{plan['name']} ({plan['included_credits']:,} credits)",
                amount_cents=req.amount_cents if req.amount_cents is not None else plan["price_cents"],
                currency=plan["currency"],
                credits=req.credits if req.credits is not None else plan["included_credits"],
                source="admin",
            )
        else:
            invoice = await repo.create_invoice(
                agency_id=req.agency_id,
                plan_id=None,
                description=req.description,
                amount_cents=req.amount_cents,
                currency=req.currency.upper(),
                credits=req.credits or 0,
                source="admin",
            )
    except asyncpg.UniqueViolationError:
        raise HTTPException(
            status_code=409,
            detail="This agency already has a pending invoice for that plan — cancel or resolve it first.",
        )
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=req.agency_id,
        action="invoice.create", details={"invoice_id": invoice["id"], "amount_cents": invoice.get("amount_cents")},
    )
    return invoice


@router.post("/invoices/{invoice_id}/mark-paid")
async def mark_paid(invoice_id: int, admin: CurrentUser = Depends(require_super_admin)):
    invoice = await repo.mark_invoice_paid(invoice_id)
    if invoice is None:
        raise HTTPException(status_code=409, detail="Only pending invoices can be marked paid.")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=invoice.get("agency_id"),
        action="invoice.mark_paid", details={"invoice_id": invoice_id},
    )
    return invoice


@router.post("/invoices/{invoice_id}/cancel")
async def cancel(invoice_id: int, admin: CurrentUser = Depends(require_super_admin)):
    invoice = await repo.cancel_invoice(invoice_id)
    if invoice is None:
        raise HTTPException(status_code=409, detail="Only pending invoices can be cancelled.")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=invoice.get("agency_id"),
        action="invoice.cancel", details={"invoice_id": invoice_id},
    )
    return invoice


# --- audit log --------------------------------------------------------------------

@router.get("/audit-log")
async def audit_log(
    agency_id: int | None = None,
    action: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    rows, total = await repo.list_admin_audit_log(agency_id=agency_id, action=action, limit=limit, offset=offset)
    return {"entries": rows, "total": total}


@router.get("/audit-log/actions")
async def audit_log_actions():
    """Distinct action names seen so far, for the admin UI's filter dropdown."""
    return {"actions": await repo.list_admin_audit_actions()}


# --- provider kill switches --------------------------------------------------------

@router.get("/providers")
async def provider_status():
    return {"providers": await repo.list_provider_status()}


@router.patch("/providers/{provider}")
async def update_provider_status(provider: str, req: ProviderStatusUpdate, admin: CurrentUser = Depends(require_super_admin)):
    if provider not in repo.KNOWN_PROVIDERS:
        raise HTTPException(status_code=404, detail="Unknown provider")
    status = await repo.set_provider_status(
        provider, enabled=req.enabled, message=(req.message or "").strip() or None, updated_by=admin.id,
    )
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email,
        action="provider.status_update", details={"provider": provider, "enabled": req.enabled, "message": req.message},
    )
    return status


# --- payment gateway ----------------------------------------------------------------

@router.get("/payment-gateway")
async def payment_gateway_status():
    return {
        "primary": await repo.get_primary_payment_gateway(),
        "stripe_enabled": settings.stripe_enabled,
        "paddle_enabled": settings.paddle_enabled,
    }


@router.patch("/payment-gateway")
async def update_payment_gateway(req: PaymentGatewayUpdate, admin: CurrentUser = Depends(require_super_admin)):
    try:
        primary = await repo.set_primary_payment_gateway(req.primary, updated_by=admin.id)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email,
        action="payment_gateway.set_primary", details={"primary": primary},
    )
    return {"primary": primary, "stripe_enabled": settings.stripe_enabled, "paddle_enabled": settings.paddle_enabled}


# --- paddle wallet (self-tracked estimate) -------------------------------------------

@router.get("/paddle-wallet")
async def paddle_wallet(limit: int = Query(default=20, ge=1, le=200), offset: int = Query(default=0, ge=0)):
    """A self-tracked running estimate of what's in Plan To Travel's Paddle
    wallet — Paddle's API has no "current balance" endpoint (only an async
    Payout Reconciliation Report and historical payout records), so this is
    OUR OWN running total: credited with a transaction's real
    `payout_totals.earnings` the moment we confirm it paid, debited with a
    refund's real `totals.earnings` the moment it's confirmed complete (see
    repo.mark_invoice_paid_via_paddle / repo.finalize_refund). Only reflects
    movements from when this feature shipped forward, and can drift from
    Paddle's own books if something happens on their side outside our
    system (e.g. a chargeback) — not a replacement for Paddle's own
    dashboard, just a faster at-a-glance estimate."""
    balance = await repo.get_paddle_wallet_balance()
    ledger, total = await repo.list_paddle_wallet_ledger(limit=limit, offset=offset)
    return {"balance": balance, "ledger": ledger, "total": total}


# --- refund policy ------------------------------------------------------------------

@router.get("/refund-policy")
async def refund_policy():
    return {
        "fee_bps": await repo.get_refund_fee_bps(),
        "platform_fee_bps": await repo.get_refund_platform_fee_bps(),
        "window_days": await repo.get_refund_window_days(),
    }


@router.patch("/refund-policy")
async def update_refund_policy(req: RefundPolicyUpdate, admin: CurrentUser = Depends(require_super_admin)):
    fee_bps = await repo.set_refund_fee_bps(req.fee_bps, updated_by=admin.id)
    platform_fee_bps = await repo.set_refund_platform_fee_bps(req.platform_fee_bps, updated_by=admin.id)
    window_days = await repo.set_refund_window_days(req.window_days, updated_by=admin.id)
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email,
        action="refund_policy.update",
        details={"fee_bps": fee_bps, "platform_fee_bps": platform_fee_bps, "window_days": window_days},
    )
    return {"fee_bps": fee_bps, "platform_fee_bps": platform_fee_bps, "window_days": window_days}


# --- refund requests ----------------------------------------------------------------

@router.get("/refund-requests")
async def list_refund_requests(
    status: Literal["pending", "processing", "refunded", "rejected", "failed", "cancelled"] | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    rows, total = await repo.list_refund_requests(status=status, limit=limit, offset=offset)
    return {"requests": rows, "total": total}


@router.get("/refund-requests/{request_id}")
async def refund_request_detail(request_id: int):
    req = await repo.get_refund_request(request_id)
    if req is None:
        raise HTTPException(status_code=404, detail="Refund request not found")
    return req


async def _notify_refund_status(result: dict, *, status: str) -> None:
    """Best-effort — the state transition itself already succeeded and
    committed by the time any of these call this; a broken SMTP config
    must never turn into a 500 for an action that already happened."""
    try:
        agency = await repo.get_agency(result["agency_id"])
        if agency:
            await notifications.notify_refund_status(result, agency, status=status)
    except Exception:  # noqa: BLE001
        logger.exception("refund status (%s) notification failed for request_id=%s", status, result.get("id"))


@router.post("/refund-requests/{request_id}/approve")
async def approve_refund_request(request_id: int, req: RefundReview, admin: CurrentUser = Depends(require_super_admin)):
    """Moves the request to 'processing' and creates the real gateway
    refund (if there's a gateway reference) — does NOT yet claw back
    credits or touch the invoice/plan; see refunds.py's module docstring
    for why that waits for confirmed completion (sync_refund_request /
    mark_refund_refunded_manually)."""
    try:
        result = await refunds.start_refund_processing(request_id, admin_id=admin.id, note=req.note)
    except refunds.RefundError as e:
        raise HTTPException(status_code=409, detail=str(e))
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=result["agency_id"],
        action="refund_request.approve",
        details={
            "request_id": request_id, "invoice_id": result["invoice_id"], "status": result["status"],
            "credits_clawback": result["credits_clawback"], "net_refund_cents": result["net_refund_cents"],
            "gateway_refund_id": result["gateway_refund_id"],
        },
    )
    # "processing" when a real gateway refund is now in flight, or
    # "refunded" already if net_refund_cents was 0 (see
    # refunds.start_refund_processing — nothing external to wait on then).
    await _notify_refund_status(result, status=result["status"])
    return result


@router.post("/refund-requests/{request_id}/reject")
async def reject_refund_request(request_id: int, req: RefundReview, admin: CurrentUser = Depends(require_super_admin)):
    result = await repo.reject_refund_request(request_id, admin_id=admin.id, note=req.note)
    if result is None:
        raise HTTPException(status_code=409, detail="This refund request is no longer pending.")
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=result["agency_id"],
        action="refund_request.reject", details={"request_id": request_id, "note": req.note},
    )
    await _notify_refund_status(result, status="rejected")
    return result


@router.post("/refund-requests/{request_id}/sync")
async def sync_refund_request(request_id: int, admin: CurrentUser = Depends(require_super_admin)):
    """Checks the real status with whichever gateway processed this
    refund — moves it to 'refunded' (clawing back credits etc.) or
    'failed' the moment the gateway actually confirms either, otherwise
    returns it unchanged (still 'processing')."""
    try:
        result = await refunds.sync_refund_request(request_id)
    except refunds.RefundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    if result["status"] in ("refunded", "failed"):
        await repo.record_admin_action(
            admin_user_id=admin.id, admin_email=admin.email, agency_id=result["agency_id"],
            action=f"refund_request.{result['status']}",
            details={"request_id": request_id, "gateway_refund_id": result["gateway_refund_id"]},
        )
        await _notify_refund_status(result, status=result["status"])
    return result


@router.post("/refund-requests/{request_id}/cancel")
async def cancel_refund_request(request_id: int, req: RefundReview, admin: CurrentUser = Depends(require_super_admin)):
    """Abandons tracking a 'processing' request — see
    repo.cancel_refund_request's docstring for the real-world caveat about
    what this can and can't undo once a real gateway refund already
    exists."""
    try:
        result = await refunds.cancel_refund_request(request_id, admin_id=admin.id, note=req.note)
    except refunds.RefundError as e:
        raise HTTPException(status_code=409, detail=str(e))
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=result["agency_id"],
        action="refund_request.cancel", details={"request_id": request_id, "note": req.note},
    )
    await _notify_refund_status(result, status="cancelled")
    return result


@router.post("/refund-requests/{request_id}/mark-refunded")
async def mark_refund_request_refunded(request_id: int, admin: CurrentUser = Depends(require_super_admin)):
    """For an invoice with no payment gateway reference (paid manually) —
    the admin confirming they've personally sent the money back, which is
    what actually triggers the credits clawback/plan revert/invoice
    status change (see refunds.mark_refund_refunded_manually)."""
    try:
        result = await refunds.mark_refund_refunded_manually(request_id)
    except refunds.RefundError as e:
        raise HTTPException(status_code=409, detail=str(e))
    await repo.record_admin_action(
        admin_user_id=admin.id, admin_email=admin.email, agency_id=result["agency_id"],
        action="refund_request.refunded_manually", details={"request_id": request_id},
    )
    await _notify_refund_status(result, status="refunded")
    return result
