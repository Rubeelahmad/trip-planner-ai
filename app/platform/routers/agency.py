"""The travel agency's own dashboard API. Every query is scoped to the
signed-in user's agency_id (taken from their DB row via the auth
dependency — never from the request), so one agency can never read or
change another's data."""
import csv
import io
import logging
from typing import Literal

import asyncpg
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse

from app.config import settings
from app.llm import LLMNotConfigured
from app.platform import analytics, package_copy, repo, storage, stripe_gateway
from app.platform.deps import CurrentUser, require_agency_admin, require_agency_user
from app.platform.schemas import (
    ActiveToggle,
    AgencySettingsUpdate,
    CheckoutRequest,
    LeadUpdate,
    PackageAiCopyRequest,
    PackageCreate,
    PackageUpdate,
    TeamMemberCreate,
)
from app.platform.security import hash_password
from app.platform.stripe_gateway import StripeGatewayError

logger = logging.getLogger("trip_planner.platform.agency")

router = APIRouter(prefix="/api/agency", tags=["agency"])

Days = Query(default=30, ge=1, le=365)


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
    return {"leads": rows, "total": total}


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
    lead = await repo.update_agency_lead(user.agency_id, lead_id, **req.model_dump(exclude_none=True))
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    return lead


# --- packages (promotion requests) ---------------------------------------------------

@router.get("/packages")
async def packages(user: CurrentUser = Depends(require_agency_user)):
    return {"packages": await repo.list_agency_packages(user.agency_id)}


@router.post("/packages", status_code=201)
async def create_package(req: PackageCreate, user: CurrentUser = Depends(require_agency_admin)):
    return await repo.create_package(user.agency_id, **req.model_dump())


@router.patch("/packages/{package_id}")
async def update_package(package_id: int, req: PackageUpdate, user: CurrentUser = Depends(require_agency_admin)):
    fields = req.model_dump(exclude_unset=True)
    # image_url is the one field that may legitimately be cleared to null.
    fields = {k: v for k, v in fields.items() if v is not None or k == "image_url"}
    pkg = await repo.update_agency_package(user.agency_id, package_id, **fields)
    if pkg is None:
        raise HTTPException(status_code=404, detail="Package not found")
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
    return {
        "agency": await repo.get_agency(user.agency_id),
        "plans": await repo.list_plans(),
        "invoices": await repo.list_invoices(agency_id=user.agency_id, limit=50),
        "transactions": await repo.list_credit_transactions(user.agency_id, limit=50),
    }


async def _with_checkout_url(invoice: dict, user: CurrentUser) -> dict:
    """Attaches a `checkout_url` for the frontend to redirect to, when
    Stripe is configured. When it isn't, the response is just the invoice
    as before — the frontend falls back to showing "awaiting payment
    confirmation from our team" (the original, pre-Stripe flow)."""
    if not settings.stripe_enabled:
        return {**invoice, "checkout_url": None}
    agency = await repo.get_agency(user.agency_id)
    try:
        checkout_url = await stripe_gateway.create_checkout_session(invoice, agency=agency)
    except StripeGatewayError as e:
        raise HTTPException(status_code=502, detail=str(e))
    # create_checkout_session persists the Stripe session id on the invoice
    # as a side effect — re-fetch so the response (in particular
    # stripe_checkout_session_id) reflects that, instead of echoing back
    # the pre-checkout snapshot the caller passed in.
    refreshed = await repo.get_invoice(invoice["id"])
    return {**(refreshed or invoice), "checkout_url": checkout_url}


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
