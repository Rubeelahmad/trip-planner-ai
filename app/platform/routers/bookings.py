"""Bookings and invoices: the agency's own tables, the Super Admin's all-agency tables, signed invoice PDF access, the customer's
booking lookup, the published refund policy and the Super Admin refund decision.

An agency sees only its own bookings (agency id from the signed-in user's DB row, never the request). Super Admin sees all and
alone decides refunds. A customer proves ownership of a booking with its transaction id and the email on it; invoice PDFs are
opened only through short-lived signed links."""
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from app.config import settings
from app.platform import booking_records, booking_refunds, finance_repo, invoice_pdf, invoices, refund_policy
from app.platform.deps import CurrentUser, SlidingWindowLimiter, client_ip, require_agency_user, require_super_admin

public_router = APIRouter(prefix="/api/public", tags=["bookings"])
agency_router = APIRouter(prefix="/api/agency", tags=["bookings"])
admin_router = APIRouter(prefix="/api/admin", tags=["bookings"], dependencies=[Depends(require_super_admin)])

_lookup_limiter = SlidingWindowLimiter(max_events=20, window_seconds=10 * 60)
_pdf_limiter = SlidingWindowLimiter(max_events=60, window_seconds=10 * 60)

PaymentStatus = Literal["awaiting_payment", "processing", "succeeded", "failed", "expired"]
SupplierStatus = Literal["pending", "confirmed", "failed", "on_hold", "cancelled", "manual_review"]
RefundStatus = Literal["none", "requested", "under_review", "approved", "processing", "partially_refunded", "refunded", "rejected", "failed"]
Sort = Literal["created", "total", "paid", "ref", "customer", "payment", "supplier", "refund"]


class BookingFilters:
    def __init__(
        self,
        q: str | None = Query(default=None, max_length=120),
        payment_status: PaymentStatus | None = None,
        supplier_status: SupplierStatus | None = None,
        refund_status: RefundStatus | None = None,
        product: Literal["flight", "hotel", "combined"] | None = None,
        channel: Literal["main_site", "agency_site", "whatsapp", "dashboard"] | None = None,
        settlement_status: Literal["none", "unsettled", "in_settlement", "settled"] | None = None,
        supplier: Literal["duffel", "duffel_stays"] | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: Sort = "created",
        descending: bool = True,
        limit: int = Query(default=25, ge=1, le=100),
        offset: int = Query(default=0, ge=0, le=100_000),
    ):
        self.kw = dict(q=q, payment_status=payment_status, supplier_status=supplier_status, refund_status=refund_status, product=product, channel=channel,
                       settlement_status=settlement_status, supplier=supplier,
                       sort=sort, descending=descending, limit=limit, offset=offset,
                       date_from=datetime.combine(date_from, datetime.min.time(), tzinfo=timezone.utc) if date_from else None,
                       date_to=datetime.combine(date_to + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc) if date_to else None)


# --- shaping -------------------------------------------------------------------------------------------

_INTERNAL = ("lead_id", "flight_order_request_id", "calc_version")


def _booking_out(row: dict, *, admin: bool) -> dict:
    out = {k: v for k, v in row.items() if k not in _INTERNAL}
    if not admin:
        out.pop("pricing", None)                       # the full quote snapshot (policy, base, supplier terms) is for Super Admin
        for key in ("net_revenue_minor", "outstanding_minor", "platform_earned_minor", "supplier_commission_estimated_minor", "supplier_commission_actual_minor"):
            out.pop(key, None)
    return out


def _invoice_out(row: dict) -> dict:
    return {k: v for k, v in row.items() if k != "snapshot"}


# --- agency --------------------------------------------------------------------------------------------

@agency_router.get("/bookings-table")
async def agency_bookings(f: BookingFilters = Depends(), user: CurrentUser = Depends(require_agency_user)):
    result = await booking_records.list_bookings(user.agency_id, **f.kw)
    return {"total": result["total"], "items": [_booking_out(r, admin=False) for r in result["items"]]}


@agency_router.get("/bookings-table/{booking_id}")
async def agency_booking_detail(booking_id: int, user: CurrentUser = Depends(require_agency_user)):
    return await _booking_detail(booking_id, user.agency_id, admin=False)


@agency_router.get("/booking-invoices")
async def agency_invoices(
    q: str | None = Query(default=None, max_length=120), kind: Literal["invoice", "credit_note"] | None = None,
    status: Literal["issued", "partially_refunded", "refunded", "void"] | None = None,
    limit: int = Query(default=25, ge=1, le=100), offset: int = Query(default=0, ge=0, le=100_000), user: CurrentUser = Depends(require_agency_user),
):
    result = await invoices.list_invoices(user.agency_id, q=q, kind=kind, status=status, limit=limit, offset=offset)
    return result


@agency_router.post("/booking-invoices/{invoice_id}/link")
async def agency_invoice_link(invoice_id: int, user: CurrentUser = Depends(require_agency_user)):
    return _link(await _own_invoice(invoice_id, user.agency_id))


class AgencyReply(BaseModel):
    note: str = Field(min_length=3, max_length=1000)


@agency_router.post("/customer-refunds/{refund_id}/respond")
async def respond_to_refund(refund_id: int, req: AgencyReply, user: CurrentUser = Depends(require_agency_user)):
    """The agency adds information to a refund request. It cannot approve or reject: that is Super Admin's decision."""
    try:
        return await booking_refunds.agency_respond(agency_id=user.agency_id, user_id=user.id, refund_id=refund_id, note=req.note)
    except booking_refunds.RefundError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


# --- Super Admin ---------------------------------------------------------------------------------------

@admin_router.get("/bookings-table")
async def admin_bookings(f: BookingFilters = Depends(), agency_id: int | None = Query(default=None, ge=1)):
    result = await booking_records.list_bookings(None, filter_agency_id=agency_id, **f.kw)
    return {"total": result["total"], "items": [_booking_out(r, admin=True) for r in result["items"]]}


@admin_router.get("/bookings-table/{booking_id}")
async def admin_booking_detail(booking_id: int):
    return await _booking_detail(booking_id, None, admin=True)


@admin_router.get("/booking-invoices")
async def admin_invoices(
    q: str | None = Query(default=None, max_length=120), kind: Literal["invoice", "credit_note"] | None = None,
    status: Literal["issued", "partially_refunded", "refunded", "void"] | None = None, agency_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=25, ge=1, le=100), offset: int = Query(default=0, ge=0, le=100_000),
):
    return await invoices.list_invoices(agency_id, q=q, kind=kind, status=status, limit=limit, offset=offset)


@admin_router.post("/booking-invoices/{invoice_id}/link")
async def admin_invoice_link(invoice_id: int):
    return _link(await _own_invoice(invoice_id, None))


@admin_router.get("/customer-refunds")
async def admin_refunds(status: str | None = Query(default="active", max_length=20), limit: int = Query(default=100, ge=1, le=200)):
    return {"refunds": await finance_repo.list_refunds(None, status=status, limit=limit)}


class AdminRefundDecision(BaseModel):
    action: Literal["start_review", "approve", "reject", "request_info", "retry", "mark_refunded"]
    note: str | None = Field(default=None, max_length=1000)
    amount_cents: int | None = Field(default=None, gt=0)
    confirm: bool = False
    supplier_cancellation_done: bool = False
    external_reference: str | None = Field(default=None, max_length=200)


@admin_router.post("/customer-refunds/{refund_id}/decision")
async def admin_decide_refund(refund_id: int, req: AdminRefundDecision, admin: CurrentUser = Depends(require_super_admin)):
    """The decision on a refund request: only the Super Admin approves, declines or asks for information. Approving sends the
    refund through the payment provider to the original payment method (see booking_refunds)."""
    try:
        return await booking_refunds.decide(
            refund_id=refund_id, admin_id=admin.id, action=req.action, note=req.note, amount_cents=req.amount_cents,
            confirm=req.confirm, supplier_cancellation_done=req.supplier_cancellation_done, external_reference=req.external_reference,
        )
    except booking_refunds.RefundError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


@admin_router.post("/customer-refunds/{refund_id}/supplier-quote")
async def admin_supplier_quote(refund_id: int, admin: CurrentUser = Depends(require_super_admin)):
    """The airline's own cancellation quote for the booking behind a refund request, and the customer refund it implies. A preview:
    nothing is cancelled and no money moves."""
    try:
        return await booking_refunds.supplier_quote(refund_id, admin_id=admin.id)
    except booking_refunds.RefundError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


@admin_router.post("/customer-refunds/{refund_id}/check")
async def admin_check_refund(refund_id: int):
    if await finance_repo.get_refund_any(refund_id) is None:
        raise HTTPException(status_code=404, detail="Refund request not found.")
    return await booking_refunds.sync(refund_id)


# --- public --------------------------------------------------------------------------------------------

@public_router.get("/refund-policy")
async def get_refund_policy():
    return refund_policy.policy()


class BookingLookup(BaseModel):
    transaction_id: str = Field(min_length=8, max_length=120)
    email: str = Field(min_length=5, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


async def _customer_booking(req: BookingLookup, request: Request, *, bucket: str) -> dict:
    if _lookup_limiter.hit_and_check(f"{bucket}:{client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a moment.")
    reference = req.transaction_id.strip()
    if reference.upper().startswith("PTT-"):                # the customer may use our own booking reference instead of the payment reference
        reference = await booking_records.get_pool().fetchval("SELECT payment_reference FROM bookings WHERE public_ref = $1", reference.upper()) or reference
    booking = await booking_records.sync_booking(reference)
    customer = (booking or {}).get("customer") or {}
    # Same answer for "no such booking" and "wrong email": this cannot be used to probe which bookings exist.
    if booking is None or not customer.get("email") or customer["email"].strip().lower() != req.email.strip().lower():
        raise HTTPException(status_code=404, detail="We couldn't match that booking to your email address.")
    return booking


@public_router.post("/my-booking")
async def my_booking(req: BookingLookup, request: Request):
    """The customer's own view of a booking: statuses in plain terms, invoices and refund requests. Nothing internal (commission
    split, agency or platform revenue) is shown."""
    booking = await _customer_booking(req, request, bucket="my-booking")
    refunds = [r for r in await finance_repo.list_refunds(booking["agency_id"], limit=50) if r["payment_reference"] == booking["payment_reference"]]
    return {
        "reference": booking["public_ref"], "transaction_id": booking["payment_reference"], "product": booking["product"], "currency": booking["currency"], "total_minor": booking["total_minor"],
        "paid_minor": booking["paid_minor"], "refunded_minor": booking["refunded_minor"], "payment_status": booking["payment_status"],
        "supplier_status": booking["supplier_status"], "refund_status": booking["refund_status"], "supplier_reference": booking["supplier_reference"],
        "details": booking["details"], "created_at": booking["created_at"],
        "invoices": [{"id": i["id"], "number": i["invoice_number"], "kind": i["kind"], "status": i["status"], "issued_at": i["issued_at"]}
                     for i in await invoices.invoices_for_booking(booking["id"])],
        "refunds": [{"reference": r["public_ref"], "status": r["status"], "requested_cents": r["requested_cents"], "approved_cents": r.get("approved_cents"),
                     "requested_at": r["requested_at"], "review_due_at": r.get("review_due_at"),
                     "note": r.get("decision_note") if r["status"] in ("needs_info", "rejected") else None} for r in refunds],
        "can_request_refund": booking["payment_status"] == "succeeded" and booking["refund_status"] in ("none", "rejected", "failed", "partially_refunded") and booking["refunded_minor"] < booking["paid_minor"],
    }


class InvoiceLinkRequest(BookingLookup):
    invoice_id: int = Field(gt=0)


@public_router.post("/booking-invoices/link")
async def customer_invoice_link(req: InvoiceLinkRequest, request: Request):
    booking = await _customer_booking(req, request, bucket="invoice-link")
    invoice = await invoices.get_invoice(req.invoice_id)
    if invoice is None or invoice["booking_id"] != booking["id"]:
        raise HTTPException(status_code=404, detail="Invoice not found.")
    return _link(invoice)


@public_router.get("/invoices/{token}/pdf")
async def invoice_pdf_by_token(token: str, request: Request, download: bool = False):
    if _pdf_limiter.hit_and_check(f"inv-pdf:{client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a moment.")
    try:
        invoice_id = invoices.read_link_token(token)
    except invoices.InvoiceError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)
    invoice = await invoices.get_invoice(invoice_id)
    if invoice is None:
        raise HTTPException(status_code=404, detail="Invoice not found.")
    return Response(
        content=invoice_pdf.render_invoice(invoice), media_type="application/pdf",
        headers={"Content-Disposition": f'{"attachment" if download else "inline"}; filename="{invoice["invoice_number"]}.pdf"', "Cache-Control": "no-store", "X-Robots-Tag": "noindex",
                 # only our own web app may frame it (the dashboard's PDF preview); nothing else may
                 "Content-Security-Policy": f"frame-ancestors 'self' {_frontend_origin()}"},
    )


def _frontend_origin() -> str:
    from urllib.parse import urlparse

    parsed = urlparse(settings.frontend_base_url)
    if not parsed.netloc:
        return ""
    origins = [f"{parsed.scheme}://{parsed.netloc}"]
    if parsed.hostname in ("localhost", "127.0.0.1"):          # a dev browser may use either name for the same machine
        port = f":{parsed.port}" if parsed.port else ""
        origins += [f"{parsed.scheme}://localhost{port}", f"{parsed.scheme}://127.0.0.1{port}"]
    return " ".join(dict.fromkeys(origins))


# --- shared helpers ------------------------------------------------------------------------------------

async def _own_invoice(invoice_id: int, agency_id: int | None) -> dict:
    invoice = await invoices.get_invoice(invoice_id, agency_id=agency_id)      # another agency's id is a plain 404
    if invoice is None:
        raise HTTPException(status_code=404, detail="Invoice not found.")
    return invoice


def _link(invoice: dict) -> dict:
    return {"url": invoices.link_url(invoice["id"]), "expires_in_seconds": int(invoices.LINK_TTL.total_seconds()), "invoice_number": invoice["invoice_number"]}


async def _booking_detail(booking_id: int, agency_id: int | None, *, admin: bool) -> dict:
    booking = await booking_records.get_booking(booking_id, agency_id=agency_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    refunds = [r for r in await finance_repo.list_refunds(booking["agency_id"], limit=100) if r["payment_reference"] == booking["payment_reference"]]
    timeline = []
    for r in refunds:
        timeline += [{**e, "refund": r["public_ref"]} for e in await finance_repo.list_audit("refund", r["id"])]
    return {
        "booking": _booking_out(booking, admin=admin),
        "invoices": [_invoice_out(i) for i in await invoices.invoices_for_booking(booking_id)],
        "refunds": refunds, "timeline": sorted(timeline, key=lambda e: e["created_at"]),
    }
