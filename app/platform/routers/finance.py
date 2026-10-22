"""Booking-payment safety endpoints: the payment-link gate, customer refund requests, the agency's refund decisions and
reconciliation queue, and the Super Admin operations queue.

Tenancy: the agency is always the signed-in user's own (agency_id never comes from a request body or query); the public
endpoints prove ownership of a payment with the payment's own details and never reveal other customers' data."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.config import settings
from app.platform import booking_refunds, finance_repo, payment_links, payment_reconcile, repo
from app.platform.deps import CurrentUser, SlidingWindowLimiter, client_ip, require_agency_admin, require_agency_user, require_super_admin

public_router = APIRouter(prefix="/api/public", tags=["payments"])
agency_router = APIRouter(prefix="/api/agency", tags=["payments"])
admin_router = APIRouter(prefix="/api/admin", tags=["payments"], dependencies=[Depends(require_super_admin)])

# Link resolution is cheap but is the door to checkout, so probing it is limited per IP; refund requests are rarer still.
_resolve_limiter = SlidingWindowLimiter(max_events=60, window_seconds=10 * 60)
_refund_limiter = SlidingWindowLimiter(max_events=8, window_seconds=60 * 60)


def _refund_error(e: booking_refunds.RefundError) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail=e.message)


# --- public: payment link gate -------------------------------------------------------------------------

@public_router.get("/pay/resolve")
async def resolve_payment_link(
    request: Request, t: str | None = Query(default=None, max_length=200), txn: str | None = Query(default=None, max_length=120),
    agency: str | None = Query(default=None, max_length=80),
):
    """What state is this payment in, and may a checkout be opened? Decided on the server from our records and the payment provider's
    authoritative transaction; the browser only draws the answer. `t` is the secure token (preferred); `txn` is the older
    form, accepted through the same checks."""
    if _resolve_limiter.hit_and_check(f"pay:{client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a moment.")
    if not t and not txn:
        return {"state": payment_links.INVALID, "can_pay": False}
    return await payment_links.resolve(token=t, transaction_id=txn, agency_key=agency)


# --- public: sandbox payment (development and tests only) ----------------------------------------------

class SandboxPayBody(BaseModel):
    t: str = Field(min_length=10, max_length=200)
    outcome: Literal["success", "fail"] = "success"


@public_router.post("/sandbox/pay")
async def sandbox_pay(req: SandboxPayBody, request: Request):
    """Completes (or fails) a test payment from the sandbox checkout page. Exists only while the sandbox provider is the
    configured one, which is refused in production; it authorises with the payment link's own token, so it can only complete
    the payment that link was issued for."""
    from app.platform.travel_payments import sandbox as sandbox_provider, service as tp_service

    if settings.environment == "production" or settings.travel_payment_provider != "sandbox":
        raise HTTPException(status_code=404, detail="Not found")
    if _resolve_limiter.hit_and_check(f"sbx:{client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a moment.")
    link = await finance_repo.get_payment_link(req.t)
    if link is None or link["status"] not in ("active", "paid"):
        raise HTTPException(status_code=404, detail="This payment link is not valid.")
    reference = link["payment_reference"]
    await sandbox_provider.complete_payment(reference, succeed=req.outcome == "success")
    if req.outcome == "success":
        await tp_service.sync_payment(reference)
    return await payment_links.resolve(token=req.t)


# --- public: customer refund request ------------------------------------------------------------------

class RefundRequestBody(BaseModel):
    transaction_id: str = Field(min_length=8, max_length=120)
    email: str = Field(min_length=5, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    reason: str = Field(min_length=5, max_length=1000)
    amount_cents: int | None = Field(default=None, gt=0)


def _public_refund(r: dict) -> dict:
    """The customer's view: their own request, without internal notes or provider identifiers."""
    return {"reference": r["public_ref"], "status": r["status"], "currency": r["currency"], "requested_cents": r["requested_cents"],
            "approved_cents": r.get("approved_cents"), "requested_at": r["requested_at"],
            "agency_note": r.get("decision_note") if r["status"] in ("needs_info", "rejected") else None, "review_due_at": r.get("review_due_at")}


@public_router.post("/booking-refunds", status_code=201)
async def request_booking_refund(req: RefundRequestBody, request: Request):
    """The customer asks for a refund. Nothing is refunded: the request goes to the Plan To Travel team, which decides."""
    if _refund_limiter.hit_and_check(f"refund:{client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many requests. Please try again later.")
    try:
        refund = await booking_refunds.request_refund(transaction_id=req.transaction_id.strip(), email=req.email, reason=req.reason, amount_cents=req.amount_cents)
    except booking_refunds.RefundError as e:
        raise _refund_error(e)
    return _public_refund(refund)


class RefundLookup(BaseModel):
    transaction_id: str = Field(min_length=8, max_length=120)
    email: str = Field(min_length=5, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@public_router.post("/booking-refunds/status")
async def booking_refund_status(req: RefundLookup, request: Request):
    """Where the customer's refund requests for a payment stand (email must match the booking)."""
    if _refund_limiter.hit_and_check(f"refund-status:{client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many requests. Please try again later.")
    ctx = await finance_repo.payment_context(req.transaction_id.strip())
    if ctx is None or not ctx.get("email") or ctx["email"].strip().lower() != req.email.strip().lower():
        raise HTTPException(status_code=404, detail="We couldn't match that payment to your email address.")
    rows = [r for r in await finance_repo.list_refunds(ctx["agency_id"], limit=50) if r["payment_reference"] == req.transaction_id.strip()]
    return {"refunds": [_public_refund(r) for r in rows]}


# --- agency: reconciliation queue ---------------------------------------------------------------------

@agency_router.get("/booking-cases")
async def agency_booking_cases(status: Literal["active", "open", "in_progress", "resolved"] = "active", user: CurrentUser = Depends(require_agency_user)):
    """Paid bookings that need a person: a flight that couldn't be ticketed, a hotel to confirm, an unconfirmed payment."""
    return {"cases": await finance_repo.list_cases(user.agency_id, status=status)}


class CaseUpdate(BaseModel):
    status: Literal["in_progress", "resolved"]
    resolution: Literal["rebooked", "refunded", "confirmed", "cancelled", "other"] | None = None
    note: str | None = Field(default=None, max_length=1000)


@agency_router.post("/booking-cases/{case_id}")
async def update_booking_case(case_id: int, req: CaseUpdate, user: CurrentUser = Depends(require_agency_admin)):
    if req.status == "resolved" and not req.resolution:
        raise HTTPException(status_code=422, detail="Say how it was resolved.")
    case = await finance_repo.update_case(user.agency_id, case_id, status=req.status, resolution=req.resolution, note=req.note, user_id=user.id)
    if case is None:
        raise HTTPException(status_code=404, detail="Case not found, or it is already resolved.")
    await finance_repo.audit("booking_case", case_id, f"set:{req.status}", agency_id=user.agency_id, actor_type="agency_user", actor_id=user.id,
                             detail={"resolution": req.resolution, "note": req.note})
    return case


class StartRefund(BaseModel):
    reason: str = Field(default="The booking could not be completed.", min_length=5, max_length=1000)
    amount_cents: int | None = Field(default=None, gt=0)


@agency_router.post("/booking-cases/{case_id}/refund", status_code=201)
async def start_refund_for_case(case_id: int, req: StartRefund, user: CurrentUser = Depends(require_agency_admin)):
    """Opens a refund request for a paid-but-unfulfilled booking on the customer's behalf. It is a request only: nothing is
    refunded until the Plan To Travel team approves it."""
    case = await finance_repo.get_case(user.agency_id, case_id)
    if case is None:
        raise HTTPException(status_code=404, detail="Case not found.")
    try:
        return await booking_refunds.agency_start_refund(agency_id=user.agency_id, user_id=user.id, transaction_id=case["payment_reference"],
                                                         reason=req.reason, amount_cents=req.amount_cents)
    except booking_refunds.RefundError as e:
        raise _refund_error(e)


# --- agency: customer refund requests -----------------------------------------------------------------

def _agency_refund(r: dict) -> dict:
    out = dict(r)
    out["refundable_after_this_cents"] = None
    return out


@agency_router.get("/customer-refunds")
async def agency_refunds(status: str | None = Query(default="active", max_length=20), user: CurrentUser = Depends(require_agency_user)):
    return {"refunds": [_agency_refund(r) for r in await finance_repo.list_refunds(user.agency_id, status=status)]}


async def _refund_detail(refund: dict) -> dict:
    ctx = await finance_repo.payment_context(refund["payment_reference"]) or {}
    return {
        "refund": refund,
        "payment": {"paid_cents": refund["paid_cents"], "currency": refund["currency"], "payment_collected": ctx.get("lead_status") == "booked",
                    "booking_status": ctx.get("order_status") or ctx.get("source"), "booking_reference": ctx.get("booking_reference"),
                    "ticketing_error": ctx.get("error_message"),
                    "already_refunded_or_pending_cents": await finance_repo.refunded_or_pending_cents(refund["payment_reference"])},
        "history": await finance_repo.list_audit("refund", refund["id"]),
    }


@agency_router.get("/customer-refunds/{refund_id}")
async def agency_refund_detail(refund_id: int, user: CurrentUser = Depends(require_agency_user)):
    refund = await finance_repo.get_refund(user.agency_id, refund_id)      # another agency's id is a plain 404
    if refund is None:
        raise HTTPException(status_code=404, detail="Refund request not found.")
    return await _refund_detail(refund)


@agency_router.post("/customer-refunds/{refund_id}/check")
async def check_refund(refund_id: int, user: CurrentUser = Depends(require_agency_user)):
    """Re-reads a refund that is still processing from the payment provider (never creates anything new)."""
    if await finance_repo.get_refund(user.agency_id, refund_id) is None:
        raise HTTPException(status_code=404, detail="Refund request not found.")
    return await booking_refunds.sync(refund_id)


# --- Super Admin: operations queue --------------------------------------------------------------------

@admin_router.get("/operations")
async def operations():
    """The financial control centre: every unresolved case across agencies."""
    return {
        "summary": await finance_repo.operations_summary(),
        "cases": await finance_repo.list_cases(None, status="active", limit=100),
        "refunds": await finance_repo.list_refunds(None, status="active", limit=100),
        "failed_refunds": await finance_repo.list_refunds(None, status="failed", limit=50),
        "webhook_problems": await finance_repo.list_provider_event_problems(),
        "whatsapp_send_failures": await finance_repo.list_whatsapp_send_failures(),
    }


@admin_router.post("/operations/reconcile")
async def run_reconcile(user: CurrentUser = Depends(require_super_admin)):
    """Runs the reconciler once, now. Idempotent; it asks the payment provider about unsettled payments and re-checks refunds, and never
    charges, orders or refunds anything on its own."""
    stats = await payment_reconcile.reconcile_once()
    await finance_repo.audit("reconcile", "manual", "run", actor_type="super_admin", actor_id=user.id, detail=stats)
    return stats


@admin_router.get("/customer-refunds/{refund_id}")
async def admin_refund_detail(refund_id: int):
    refund = await finance_repo.get_refund_any(refund_id)
    if refund is None:
        raise HTTPException(status_code=404, detail="Refund request not found.")
    return await _refund_detail(refund)


_ = repo
