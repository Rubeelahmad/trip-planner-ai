"""Agency and platform earnings: an append-only ledger, a defined eligibility rule, and settlements that are never assumed.

Four different things, kept apart on purpose (a ledger balance is NOT a bank balance):

* accrued    what the commission policy says a booking earned, written when its payment succeeded (never cash);
* pending    accrued but not yet payable: the airline/hotel side is not confirmed, a refund or dispute is open, or (hotels) the
             stay has not finished;
* payable    accrued, eligible, and not yet in a settlement: what Super Admin can pay the agency;
* paid       included in a settlement that Super Admin marked paid with an external payment reference.

Reversals (a refund completing) are negative ledger rows in the refunded proportion; a reversal of an already-settled accrual is
payable immediately (it reduces the next payout). The platform's own commission is recognised as revenue only when Super Admin
records the money actually received (platform_receipts), so expected and received can be compared. The ledger can only be changed
by the server's own payment/refund paths and by Super Admin settlement endpoints, never by an agency request."""
import logging
from datetime import date, datetime, timezone

from app.config import settings
from app.db.pool import get_pool
from app.platform import pricing

logger = logging.getLogger("trip_planner.platform.earnings")

_OPEN_REFUND = ("requested", "under_review", "approved", "processing")


class EarningsError(Exception):
    def __init__(self, message: str, status_code: int = 409):
        super().__init__(message)
        self.message, self.status_code = message, status_code


# --- writing the ledger ---------------------------------------------------------------------------------

async def accrue(booking: dict) -> int:
    """Records what a paid booking earned: one accrual per beneficiary with a non-zero amount, once (idempotent)."""
    if booking["payment_status"] != "succeeded":
        return 0
    written = 0
    for beneficiary, amount, bps in (("agency", booking["agency_commission_minor"], booking["agency_commission_bps"]),
                                     ("platform", booking["platform_commission_minor"], booking["platform_commission_bps"])):
        if not amount:
            continue
        done = await get_pool().fetchval(
            """
            INSERT INTO earnings_ledger (booking_id, agency_id, beneficiary, entry_type, amount_minor, currency, rate_bps, policy_id, idempotency_key)
            VALUES ($1, $2, $3, 'accrual', $4, $5, $6, $7, $8) ON CONFLICT (idempotency_key) DO NOTHING RETURNING 1
            """, booking["id"], booking["agency_id"], beneficiary, int(amount), booking["currency"], int(bps or 0), booking.get("policy_id"),
            f"accrual:{booking['id']}:{beneficiary}")
        written += 1 if done else 0
    return written


async def reverse_for_refund(refund: dict) -> int:
    """A completed refund reverses each beneficiary's accrual in the refunded proportion (policy: proportional; the amount is never
    more than what is left of the accrual). One reversal per refund and beneficiary, however many times this runs."""
    pool = get_pool()
    booking = await pool.fetchrow("SELECT id, paid_minor, total_minor FROM bookings WHERE payment_reference = $1", refund["payment_reference"])
    if booking is None:
        return 0
    paid = int(booking["paid_minor"] or booking["total_minor"])
    amount = int(refund.get("approved_cents") or refund["requested_cents"])
    written = 0
    for beneficiary in ("agency", "platform"):
        accrued = int(await pool.fetchval(
            "SELECT COALESCE(sum(amount_minor), 0) FROM earnings_ledger WHERE booking_id = $1 AND beneficiary = $2", booking["id"], beneficiary))
        original = int(await pool.fetchval(
            "SELECT COALESCE(sum(amount_minor), 0) FROM earnings_ledger WHERE booking_id = $1 AND beneficiary = $2 AND entry_type = 'accrual'", booking["id"], beneficiary))
        if original <= 0:
            continue
        share = min(pricing.refundable_share(amount, paid, original), max(accrued, 0))      # never reverse more than remains
        if share <= 0:
            continue
        agency_id = await pool.fetchval("SELECT agency_id FROM bookings WHERE id = $1", booking["id"])
        done = await pool.fetchval(
            """
            INSERT INTO earnings_ledger (booking_id, agency_id, beneficiary, entry_type, amount_minor, currency, refund_request_id, idempotency_key)
            VALUES ($1, $2, $3, 'reversal', $4, $5, $6, $7) ON CONFLICT (idempotency_key) DO NOTHING RETURNING 1
            """, booking["id"], agency_id, beneficiary, -share, refund["currency"], refund["id"], f"reversal:{refund['id']}:{beneficiary}")
        written += 1 if done else 0
    return written


# --- eligibility ----------------------------------------------------------------------------------------

def _stay_over(booking: dict) -> bool:
    check_out = (booking.get("details") or {}).get("check_out")
    try:
        return date.fromisoformat(str(check_out)[:10]) <= datetime.now(timezone.utc).date()
    except ValueError:
        return False                                  # no usable date: not payable until a person confirms it


def is_eligible(booking: dict, *, open_dispute: bool = False) -> bool:
    """When an earning may be paid: the money is collected, the airline/hotel side is confirmed, no refund or dispute is open, and a
    hotel stay (a commercial arrangement that depends on the stay happening) has finished."""
    if booking["payment_status"] != "succeeded" or booking["supplier_status"] != "confirmed" or open_dispute:
        return False
    if booking["refund_status"] in _OPEN_REFUND:
        return False
    if booking["product"] in ("hotel", "combined") and settings.earnings_hotel_after_checkout:
        return _stay_over(booking)
    return True


# --- reading -------------------------------------------------------------------------------------------

_ROWS = """
    SELECT l.id, l.booking_id, l.agency_id, l.beneficiary, l.entry_type, l.amount_minor, l.currency, l.rate_bps, l.settlement_id,
           l.created_at, l.refund_request_id, s.status AS settlement_status, s.reference AS settlement_reference, s.paid_at AS settlement_paid_at,
           b.public_ref, b.payment_status, b.supplier_status, b.refund_status, b.product, b.details, b.payment_reference, b.paid_minor,
           b.total_minor, b.customer, b.created_at AS booking_created_at, a.name AS agency_name,
           EXISTS (SELECT 1 FROM booking_cases c WHERE c.payment_reference = b.payment_reference AND c.kind = 'payment_dispute' AND c.status <> 'resolved') AS open_dispute
    FROM earnings_ledger l
    JOIN bookings b ON b.id = l.booking_id
    JOIN agencies a ON a.id = l.agency_id
    LEFT JOIN earnings_settlements s ON s.id = l.settlement_id
"""


def _classify(rows: list[dict]) -> list[dict]:
    settled_accruals = {(r["booking_id"], r["beneficiary"]) for r in rows if r["entry_type"] == "accrual" and r["settlement_id"] is not None}
    for r in rows:
        if r["settlement_status"] == "paid":
            r["status"] = "paid"
        elif r["settlement_status"] == "draft":
            r["status"] = "in_settlement"
        elif r["entry_type"] == "reversal" and (r["booking_id"], r["beneficiary"]) in settled_accruals:
            r["status"] = "payable"                   # a clawback of money already paid out: it reduces the next payout straight away
        else:
            r["status"] = "payable" if is_eligible(r, open_dispute=r["open_dispute"]) else "pending"
    return rows


async def ledger_rows(*, agency_id: int | None = None, beneficiary: str | None = None, booking_id: int | None = None, limit: int = 1000) -> list[dict]:
    where, values = [], []
    for column, value in (("l.agency_id", agency_id), ("l.beneficiary", beneficiary), ("l.booking_id", booking_id)):
        if value is not None:
            values.append(value)
            where.append(f"{column} = ${len(values)}")
    rows = await get_pool().fetch(f"{_ROWS} {'WHERE ' + ' AND '.join(where) if where else ''} ORDER BY l.id DESC LIMIT {int(limit)}", *values)
    return _classify([dict(r) for r in rows])


def _empty() -> dict:
    return {"accrued_minor": 0, "reversed_minor": 0, "pending_minor": 0, "payable_minor": 0, "in_settlement_minor": 0, "paid_minor": 0, "balance_minor": 0}


async def summary(*, agency_id: int | None = None, beneficiary: str = "agency") -> list[dict]:
    """Per currency: accrued, reversed, pending, payable, in a draft settlement, paid, and the net balance still owed (accrued less
    reversed less paid). These are ledger figures, not bank balances."""
    rows = await ledger_rows(agency_id=agency_id, beneficiary=beneficiary, limit=100_000)
    totals: dict[str, dict] = {}
    for r in rows:
        t = totals.setdefault(r["currency"], {"currency": r["currency"], **_empty()})
        amount = int(r["amount_minor"])
        if r["entry_type"] == "accrual":
            t["accrued_minor"] += amount
        else:
            t["reversed_minor"] += -amount
        key = {"paid": "paid_minor", "in_settlement": "in_settlement_minor", "payable": "payable_minor", "pending": "pending_minor"}[r["status"]]
        t[key] += amount
    for t in totals.values():
        t["balance_minor"] = t["accrued_minor"] - t["reversed_minor"] - t["paid_minor"]
    return sorted(totals.values(), key=lambda t: t["currency"])


async def booking_value(*, agency_id: int | None = None) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT currency, sum(paid_minor) AS paid_minor, count(*) AS bookings FROM bookings WHERE payment_status = 'succeeded' "
        "AND ($1::bigint IS NULL OR agency_id = $1) GROUP BY currency ORDER BY currency", agency_id)
    return [dict(r) for r in rows]


# --- settlements (Super Admin) -------------------------------------------------------------------------

async def create_settlement(agency_id: int, currency: str, *, actor_id: int, note: str | None = None) -> dict:
    """Gathers everything currently payable to an agency in one currency into a DRAFT settlement and locks those ledger rows to it.
    Nothing is paid by creating it. The platform's own agency has nothing to settle with itself."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"settle:{agency_id}:{currency}")
            if await conn.fetchval("SELECT is_platform_owned FROM agencies WHERE id = $1", agency_id):
                raise EarningsError("Plan To Travel's own agency has nothing to settle with itself.")
            rows = await ledger_rows(agency_id=agency_id, beneficiary="agency", limit=100_000)
            chosen = [r for r in rows if r["status"] == "payable" and r["currency"] == currency.upper()]
            total = sum(int(r["amount_minor"]) for r in chosen)
            if not chosen or total <= 0:
                raise EarningsError("Nothing is payable to this agency in that currency right now.")
            settlement = await conn.fetchrow(
                "INSERT INTO earnings_settlements (agency_id, currency, total_minor, note, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *",
                agency_id, currency.upper(), total, (note or "")[:500] or None, actor_id)
            await conn.execute("UPDATE earnings_ledger SET settlement_id = $1 WHERE id = ANY($2::bigint[]) AND settlement_id IS NULL", settlement["id"], [r["id"] for r in chosen])
    return dict(settlement)


async def mark_settlement_paid(settlement_id: int, *, reference: str, actor_id: int) -> dict:
    """The only way an earning becomes 'paid': Super Admin confirms the external payment and records its reference."""
    reference = (reference or "").strip()
    if len(reference) < 3:
        raise EarningsError("Enter the payment reference (for example the bank transfer id).", 422)
    row = await get_pool().fetchrow(
        "UPDATE earnings_settlements SET status = 'paid', reference = $2, paid_at = now(), paid_by = $3 WHERE id = $1 AND status = 'draft' RETURNING *",
        settlement_id, reference[:200], actor_id)
    if row is None:
        raise EarningsError("This settlement is not a draft (it may already be paid or cancelled).")
    return dict(row)


async def cancel_settlement(settlement_id: int) -> dict:
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow("UPDATE earnings_settlements SET status = 'cancelled' WHERE id = $1 AND status = 'draft' RETURNING *", settlement_id)
            if row is None:
                raise EarningsError("Only a draft settlement can be cancelled.")
            await conn.execute("UPDATE earnings_ledger SET settlement_id = NULL WHERE settlement_id = $1", settlement_id)
    return dict(row)


async def list_settlements(*, agency_id: int | None = None, limit: int = 100) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT s.*, a.name AS agency_name, (SELECT count(*) FROM earnings_ledger l WHERE l.settlement_id = s.id) AS entries "
        "FROM earnings_settlements s JOIN agencies a ON a.id = s.agency_id WHERE ($1::bigint IS NULL OR s.agency_id = $1) ORDER BY s.id DESC LIMIT $2", agency_id, limit)
    return [dict(r) for r in rows]


async def record_receipt(*, currency: str, amount_minor: int, reference: str, note: str | None, received_on: date | None, actor_id: int) -> dict:
    row = await get_pool().fetchrow(
        "INSERT INTO platform_receipts (currency, amount_minor, reference, note, received_on, created_by) VALUES ($1, $2, $3, $4, COALESCE($5, CURRENT_DATE), $6) RETURNING *",
        currency.upper(), amount_minor, reference.strip()[:200], (note or "")[:500] or None, received_on, actor_id)
    return dict(row)


async def platform_position() -> list[dict]:
    """The platform's own commission: accrued and payable per the ledger versus the money Super Admin has recorded as received."""
    summary_rows = {r["currency"]: r for r in await summary(beneficiary="platform")}
    receipts = {r["currency"]: int(r["total"]) for r in await get_pool().fetch("SELECT currency, sum(amount_minor) AS total FROM platform_receipts GROUP BY currency")}
    out = []
    for currency in sorted(set(summary_rows) | set(receipts)):
        s = summary_rows.get(currency, {"currency": currency, **_empty()})
        received = receipts.get(currency, 0)
        out.append({**s, "received_minor": received, "expected_not_received_minor": s["accrued_minor"] - s["reversed_minor"] - received})
    return out
