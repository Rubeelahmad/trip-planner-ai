"""Platform operator (super admin) API: analytics across all agencies,
agency onboarding/approval/suspension, credits, account access, pricing
plans, invoices/sales, and package-promotion review."""
from typing import Literal

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query

from app.config import settings
from app.platform import analytics, repo
from app.platform.deps import CurrentUser, require_super_admin
from app.platform.schemas import (
    ActiveToggle,
    AdminAgencyCreate,
    AdminAgencyUpdate,
    CreditAdjust,
    InvoiceCreate,
    PackageReview,
    PasswordReset,
    PlanCreate,
    PlanUpdate,
)
from app.platform.security import hash_password

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_super_admin)])


@router.get("/overview")
async def overview(days: int = Query(default=30, ge=1, le=365)):
    return await analytics.platform_overview(days)


# --- agencies -----------------------------------------------------------------

@router.get("/agencies")
async def list_agencies(
    status: Literal["pending", "active", "suspended"] | None = None,
    q: str | None = Query(default=None, max_length=100),
):
    return {"agencies": await repo.list_agencies(status=status, q=q)}


@router.post("/agencies", status_code=201)
async def create_agency(req: AdminAgencyCreate):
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
    if req.activate:
        agency = await repo.approve_agency(agency["id"], settings.trial_credits)
    return agency


async def _require_agency(agency_id: int) -> dict:
    agency = await repo.get_agency(agency_id)
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found")
    return agency


@router.get("/agencies/{agency_id}")
async def agency_detail(agency_id: int):
    agency = await _require_agency(agency_id)
    return {
        "agency": agency,
        "users": await repo.list_agency_users(agency_id),
        "transactions": await repo.list_credit_transactions(agency_id, limit=30),
        "invoices": await repo.list_invoices(agency_id=agency_id, limit=30),
        "packages": await repo.list_agency_packages(agency_id),
        "stats": await analytics.agency_stats(agency_id),
    }


@router.patch("/agencies/{agency_id}")
async def update_agency(agency_id: int, req: AdminAgencyUpdate):
    await _require_agency(agency_id)
    fields = req.model_dump(exclude_unset=True)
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
    elif new_status is not None:
        agency = await repo.update_agency(agency_id, status=new_status)
    return agency


@router.post("/agencies/{agency_id}/credits")
async def adjust_credits(agency_id: int, req: CreditAdjust, admin: CurrentUser = Depends(require_super_admin)):
    await _require_agency(agency_id)
    balance = await repo.adjust_credits(
        agency_id, req.delta, "manual_adjustment", f"{req.reason} (by {admin.email})"
    )
    if balance is None:
        raise HTTPException(status_code=409, detail="That would take the balance below zero.")
    return {"agency": await repo.get_agency(agency_id)}


# --- dashboard users (client authentication) ------------------------------------------

@router.patch("/users/{user_id}")
async def set_user_active(user_id: int, req: ActiveToggle):
    user = await repo.set_user_active(user_id, req.is_active)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return user


@router.post("/users/{user_id}/reset-password")
async def reset_password(user_id: int, req: PasswordReset):
    user = await repo.get_user(user_id)
    if user is None or user["role"] == "super_admin":
        raise HTTPException(status_code=404, detail="User not found")
    await repo.set_user_password(user_id, await hash_password(req.new_password))
    return {"ok": True}


# --- packages review -------------------------------------------------------------

@router.get("/packages")
async def list_packages(
    status: Literal["pending", "live", "scheduled", "expired", "rejected", "removed"] | None = None,
):
    return {"packages": await repo.list_packages_for_review(status)}


@router.post("/packages/{package_id}/review")
async def review_package(package_id: int, req: PackageReview):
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
    return pkg


# --- plans ----------------------------------------------------------------------

@router.get("/plans")
async def list_plans():
    return {"plans": await repo.list_plans(include_inactive=True)}


@router.post("/plans", status_code=201)
async def create_plan(req: PlanCreate):
    try:
        return await repo.create_plan(**req.model_dump())
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="A plan with this code already exists.")


@router.patch("/plans/{plan_id}")
async def update_plan(plan_id: int, req: PlanUpdate):
    plan = await repo.update_plan(plan_id, **req.model_dump(exclude_none=True))
    if plan is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    return plan


# --- invoices / sales -------------------------------------------------------------

@router.get("/invoices")
async def list_invoices(status: Literal["pending", "paid", "cancelled"] | None = None):
    return {"invoices": await repo.list_invoices(status=status)}


@router.post("/invoices", status_code=201)
async def create_invoice(req: InvoiceCreate):
    await _require_agency(req.agency_id)
    try:
        if req.plan_id is not None:
            plan = await repo.get_plan(req.plan_id)
            if plan is None:
                raise HTTPException(status_code=404, detail="Plan not found")
            return await repo.create_invoice(
                agency_id=req.agency_id,
                plan_id=plan["id"],
                description=req.description or f"{plan['name']} ({plan['included_credits']:,} credits)",
                amount_cents=req.amount_cents if req.amount_cents is not None else plan["price_cents"],
                currency=plan["currency"],
                credits=req.credits if req.credits is not None else plan["included_credits"],
                source="admin",
            )
        return await repo.create_invoice(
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


@router.post("/invoices/{invoice_id}/mark-paid")
async def mark_paid(invoice_id: int):
    invoice = await repo.mark_invoice_paid(invoice_id)
    if invoice is None:
        raise HTTPException(status_code=409, detail="Only pending invoices can be marked paid.")
    return invoice


@router.post("/invoices/{invoice_id}/cancel")
async def cancel(invoice_id: int):
    invoice = await repo.cancel_invoice(invoice_id)
    if invoice is None:
        raise HTTPException(status_code=409, detail="Only pending invoices can be cancelled.")
    return invoice
