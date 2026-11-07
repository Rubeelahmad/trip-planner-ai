"""Earnings endpoints. An agency can only READ its own earnings (agency id from its signed-in user, never the request); settlements,
receipts, hotel supplier commission and reconciliation belong to the Super Admin alone. The ledger cannot be written through any
agency request."""
import csv
import io
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.platform import arrangement, booking_records, commission_policy, earnings, reconciliation, repo
from app.platform.deps import CurrentUser, require_agency_user, require_super_admin

agency_router = APIRouter(prefix="/api/agency/earnings", tags=["earnings"])
agency_fee_router = APIRouter(prefix="/api/agency/platform-fees", tags=["platform-fees"])
admin_router = APIRouter(prefix="/api/admin/finance", tags=["finance"], dependencies=[Depends(require_super_admin)])

Status = Literal["pending", "payable", "in_settlement", "paid"]


def _entry_out(r: dict, *, admin: bool) -> dict:
    out = {k: r[k] for k in ("id", "booking_id", "public_ref", "beneficiary", "entry_type", "amount_minor", "currency", "rate_bps", "status", "created_at",
                             "product", "settlement_id", "settlement_reference", "settlement_paid_at", "payment_status", "supplier_status", "refund_status",
                             "paid_minor")}
    out["customer"] = (r.get("customer") or {}).get("name")
    if admin:
        out["agency_id"], out["agency_name"] = r["agency_id"], r["agency_name"]
    return out


def _page(rows: list[dict], status: str | None, limit: int, offset: int) -> tuple[int, list[dict]]:
    if status:
        rows = [r for r in rows if r["status"] == status]
    return len(rows), rows[offset:offset + limit]


# --- agency (read-only) --------------------------------------------------------------------------------

@agency_router.get("")
async def agency_earnings(user: CurrentUser = Depends(require_agency_user)):
    """Everything an agency sees about what it earns: the rates that apply (read-only), booking value, and the earnings figures by
    currency. Calculated, pending, payable and paid are different numbers; none of them is a bank balance."""
    return {
        "commission": await commission_policy.agency_view(user.agency_id),
        "booking_value": await earnings.booking_value(agency_id=user.agency_id),
        "summary": await earnings.summary(agency_id=user.agency_id),
        "read_only": True,
    }


@agency_router.get("/entries")
async def agency_earning_entries(status: Status | None = None, limit: int = Query(default=25, ge=1, le=100), offset: int = Query(default=0, ge=0),
                                 user: CurrentUser = Depends(require_agency_user)):
    rows = await earnings.ledger_rows(agency_id=user.agency_id, beneficiary="agency", limit=100_000)
    total, page = _page(rows, status, limit, offset)
    return {"total": total, "items": [_entry_out(r, admin=False) for r in page]}


@agency_router.get("/settlements")
async def agency_settlements(user: CurrentUser = Depends(require_agency_user)):
    return {"settlements": await earnings.list_settlements(agency_id=user.agency_id)}


@agency_router.get("/statement.csv")
async def agency_statement(settlement_id: int | None = None, user: CurrentUser = Depends(require_agency_user)):
    """A commission statement: every earning (or those in one settlement) as a spreadsheet, traceable to a booking reference."""
    rows = await earnings.ledger_rows(agency_id=user.agency_id, beneficiary="agency", limit=100_000)
    if settlement_id is not None:
        rows = [r for r in rows if r["settlement_id"] == settlement_id]
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["booking_reference", "date", "type", "status", "currency", "amount", "rate_percent", "settlement_reference"])
    for r in rows:
        w.writerow([r["public_ref"], r["created_at"].date().isoformat(), r["entry_type"], r["status"], r["currency"],
                    f"{int(r['amount_minor']) / 100:.2f}", f"{(r['rate_bps'] or 0) / 100:g}", r["settlement_reference"] or ""])
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv", headers={"Content-Disposition": 'attachment; filename="commission-statement.csv"', "Cache-Control": "no-store"})


# --- agency: platform fees & charges (read-only) -----------------------------------------------------------

@agency_fee_router.get("")
async def agency_platform_fees(user: CurrentUser = Depends(require_agency_user)):
    """What Plan To Travel charges this agency: the fee rates that apply (read-only), what has accrued, what the agency has paid and what
    is outstanding, per currency, plus monthly and yearly totals. The agency's own customer payments and margin are not here and are never
    Plan To Travel revenue."""
    return {
        "rates": await commission_policy.agency_view(user.agency_id),
        "position": await earnings.fee_position(user.agency_id),
        "monthly": await earnings.fee_periods(agency_id=user.agency_id, unit="month"),
        "yearly": await earnings.fee_periods(agency_id=user.agency_id, unit="year"),
        "payments": await earnings.fee_receipts(user.agency_id),
        "read_only": True,
    }


@agency_fee_router.get("/entries")
async def agency_fee_entries(limit: int = Query(default=25, ge=1, le=100), offset: int = Query(default=0, ge=0), user: CurrentUser = Depends(require_agency_user)):
    items, total = await earnings.fee_entries(agency_id=user.agency_id, limit=limit, offset=offset)
    for item in items:
        item.pop("agency_name", None)
    return {"total": total, "items": items}


@agency_fee_router.get("/statement.csv")
async def agency_fee_statement(user: CurrentUser = Depends(require_agency_user)):
    """The platform-fee statement as a spreadsheet: every fee transaction with the booking it belongs to."""
    items, _ = await earnings.fee_entries(agency_id=user.agency_id, limit=100_000)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["booking_reference", "date", "product", "type", "currency", "amount", "rate_percent"])
    for r in items:
        w.writerow([r["public_ref"], r["created_at"].date().isoformat(), r["product"], r["entry_type"], r["currency"], f"{int(r['amount_minor']) / 100:.2f}", f"{(r['rate_bps'] or 0) / 100:g}"])
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv", headers={"Content-Disposition": 'attachment; filename="platform-fee-statement.csv"', "Cache-Control": "no-store"})


# --- Super Admin ---------------------------------------------------------------------------------------

@admin_router.get("/platform-fees")
async def platform_fee_revenue():
    """Plan To Travel's own revenue from platform fees and direct markups, by product, agency and period, with collected and outstanding
    fees. Agency customer payments and margins are not in it; the old agency commissions are listed apart as legacy."""
    return await earnings.revenue_summary()


@admin_router.get("/platform-fees/entries")
async def platform_fee_entries(agency_id: int | None = Query(default=None, ge=1), limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0)):
    items, total = await earnings.fee_entries(agency_id=agency_id, limit=limit, offset=offset)
    return {"total": total, "items": items}


@admin_router.get("/agencies")
async def finance_agencies():
    """Id, name and status of every agency (the filter list for the finance tables and the policy editor)."""
    rows = await booking_records.get_pool().fetch("SELECT id, name, status, is_platform_owned FROM agencies ORDER BY is_platform_owned DESC, name")
    return {"agencies": [dict(r) for r in rows]}


@admin_router.get("/overview")
async def finance_overview(agency_id: int | None = Query(default=None, ge=1)):
    return {
        "agency_earnings": await earnings.summary(agency_id=agency_id, beneficiary="agency"),
        "platform_earnings": await earnings.platform_position() if agency_id is None else await earnings.summary(agency_id=agency_id, beneficiary="platform"),
        "booking_value": await earnings.booking_value(agency_id=agency_id),
        "open_reconciliation_findings": (await reconciliation.run())["count"],
        "note": "Ledger figures are not bank balances: accrued is what the policy says was earned, paid is what a settlement marked paid.",
    }


@admin_router.get("/entries")
async def finance_entries(agency_id: int | None = Query(default=None, ge=1), beneficiary: Literal["agency", "platform"] | None = None, status: Status | None = None,
                          booking_id: int | None = Query(default=None, ge=1), limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0)):
    rows = await earnings.ledger_rows(agency_id=agency_id, beneficiary=beneficiary, booking_id=booking_id, limit=100_000)
    total, page = _page(rows, status, limit, offset)
    return {"total": total, "items": [_entry_out(r, admin=True) for r in page]}


class SettlementCreate(BaseModel):
    agency_id: int = Field(ge=1)
    currency: str = Field(min_length=3, max_length=3)
    note: str | None = Field(default=None, max_length=500)


class SettlementPaid(BaseModel):
    reference: str = Field(min_length=3, max_length=200)


def _earnings_error(e: earnings.EarningsError) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail=e.message)


@admin_router.get("/settlements")
async def list_settlements(agency_id: int | None = Query(default=None, ge=1)):
    return {"settlements": await earnings.list_settlements(agency_id=agency_id)}


@admin_router.post("/settlements", status_code=201)
async def create_settlement(req: SettlementCreate, admin: CurrentUser = Depends(require_super_admin)):
    try:
        settlement = await earnings.create_settlement(req.agency_id, req.currency, actor_id=admin.id, note=req.note)
    except earnings.EarningsError as e:
        raise _earnings_error(e) from e
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=req.agency_id, action="settlement.create",
                                   details={"settlement_id": settlement["id"], "total_minor": settlement["total_minor"], "currency": settlement["currency"]})
    return settlement


@admin_router.post("/settlements/{settlement_id}/paid")
async def mark_paid(settlement_id: int, req: SettlementPaid, admin: CurrentUser = Depends(require_super_admin)):
    """Confirms the external payment (bank transfer) was made and records its reference. Only then do the earnings count as paid."""
    try:
        settlement = await earnings.mark_settlement_paid(settlement_id, reference=req.reference, actor_id=admin.id)
    except earnings.EarningsError as e:
        raise _earnings_error(e) from e
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=settlement["agency_id"], action="settlement.paid",
                                   details={"settlement_id": settlement_id, "reference": req.reference, "total_minor": settlement["total_minor"]})
    return settlement


@admin_router.post("/settlements/{settlement_id}/cancel")
async def cancel_settlement(settlement_id: int, admin: CurrentUser = Depends(require_super_admin)):
    try:
        settlement = await earnings.cancel_settlement(settlement_id)
    except earnings.EarningsError as e:
        raise _earnings_error(e) from e
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=settlement["agency_id"], action="settlement.cancel",
                                   details={"settlement_id": settlement_id})
    return settlement


class ReceiptCreate(BaseModel):
    currency: str = Field(min_length=3, max_length=3)
    amount_minor: int = Field(gt=0)
    reference: str = Field(min_length=3, max_length=200)
    note: str | None = Field(default=None, max_length=500)
    received_on: date | None = None
    agency_id: int | None = Field(default=None, ge=1, description="Set when the money is an agency paying its platform fees")


@admin_router.post("/receipts", status_code=201)
async def record_receipt(req: ReceiptCreate, admin: CurrentUser = Depends(require_super_admin)):
    """Records money the platform actually received for its commission (against a bank statement). This is what turns expected
    platform earnings into reconciled ones."""
    if req.agency_id is not None and await repo.get_agency(req.agency_id) is None:
        raise HTTPException(status_code=404, detail="Agency not found.")
    receipt = await earnings.record_receipt(currency=req.currency, amount_minor=req.amount_minor, reference=req.reference, note=req.note,
                                            received_on=req.received_on, actor_id=admin.id, agency_id=req.agency_id)
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=req.agency_id, action="platform_receipt.record",
                                   details={"receipt_id": receipt["id"], "amount_minor": req.amount_minor, "currency": req.currency.upper(), "reference": req.reference})
    return receipt


@admin_router.get("/arrangement")
async def payment_arrangement():
    """What is and is not verified about paying the airline and settling commissions, with the blockers and the next steps. A statement of
    fact for the Super Admin: nothing here is a feature switch."""
    return arrangement.statement()


@admin_router.get("/reconciliation")
async def run_reconciliation():
    return await reconciliation.run()


class SupplierCommission(BaseModel):
    kind: Literal["estimated", "actual"]
    amount_minor: int = Field(ge=0)
    note: str | None = Field(default=None, max_length=500)


@admin_router.put("/bookings/{booking_id}/supplier-commission")
async def set_supplier_commission(booking_id: int, req: SupplierCommission, admin: CurrentUser = Depends(require_super_admin)):
    """Hotel (and other) supplier commission, tracked apart from our own markup. 'estimated' is an expectation and is never counted as
    cash; 'actual' is what the supplier confirmed it pays. Recorded and audited, never inferred."""
    column = "supplier_commission_estimated_minor" if req.kind == "estimated" else "supplier_commission_actual_minor"
    row = await booking_records.get_pool().fetchrow(f"UPDATE bookings SET {column} = $2, updated_at = now() WHERE id = $1 RETURNING id, public_ref, agency_id", booking_id, req.amount_minor)
    if row is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=row["agency_id"], action="booking.supplier_commission",
                                   details={"booking": row["public_ref"], "kind": req.kind, "amount_minor": req.amount_minor, "note": req.note})
    return {"booking_id": booking_id, "kind": req.kind, "amount_minor": req.amount_minor}
