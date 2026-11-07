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
    if booking.get("supplier_status") in ("failed", "cancelled"):
        if booking.get("supplier_status") == "cancelled" and await get_pool().fetchval(
                "SELECT 1 FROM booking_refund_requests WHERE payment_reference = $1 AND supplier_cancellation = 'confirmed' LIMIT 1", booking["payment_reference"]):
            return 0          # cancelled by a refund (the customer's own cancellation): the refund reverses what is refundable and Plan To Travel keeps its fee
        return await _void_unearned(booking)          # a booking the supplier did not confirm earns no fee
    written = 0
    # (beneficiary, amount, rate, kind, idempotency key). The platform fee is what the AGENCY owes Plan To Travel; the direct markup
    # is revenue on a main-site booking; the two 'legacy' kinds only occur on bookings priced before the platform-fee model, so an
    # old booking that is synced again is not turned into a platform fee and not duplicated (its keys are unchanged).
    entries = []
    if int(booking.get("platform_fee_minor") or 0):
        entries.append(("platform", booking["platform_fee_minor"], booking.get("platform_fee_bps"), "platform_fee", f"accrual:{booking['id']}:platform_fee"))
    legacy = booking.get("calc_version") in ("1", "2", "3")
    v5 = str(booking.get("calc_version") or "0").isdigit() and int(booking["calc_version"]) >= 5
    if int(booking["platform_commission_minor"] or 0):
        # v5: the platform fee the TRAVELLER paid (non-refundable); v4: the direct-booking markup; before: the old platform commission.
        kind = "legacy_platform_commission" if legacy else "traveller_platform_fee" if v5 else "direct_markup"
        entries.append(("platform", booking["platform_commission_minor"], booking["platform_commission_bps"], kind, f"accrual:{booking['id']}:platform"))
    if int(booking["agency_commission_minor"] or 0):
        # v5: the agency's markup (owed to the agency, refunded in proportion); before the fee model: the old agency commission.
        entries.append(("agency", booking["agency_commission_minor"], booking["agency_commission_bps"], "agency_markup" if v5 else "legacy_agency_commission",
                        f"accrual:{booking['id']}:agency"))
    for beneficiary, amount, bps, kind, key in entries:
        done = await get_pool().fetchval(
            """
            INSERT INTO earnings_ledger (booking_id, agency_id, beneficiary, entry_type, amount_minor, currency, rate_bps, policy_id, idempotency_key, kind)
            VALUES ($1, $2, $3, 'accrual', $4, $5, $6, $7, $8, $9) ON CONFLICT (idempotency_key) DO NOTHING RETURNING 1
            """, booking["id"], booking["agency_id"], beneficiary, int(amount), booking["currency"], int(bps or 0), booking.get("policy_id"), key, kind)
        written += 1 if done else 0
    return written


async def _void_unearned(booking: dict) -> int:
    """Takes back (a negative row, never a delete) any fee or markup already accrued on a booking whose supplier side failed or was
    cancelled, so it is not counted as earned. Once per kind; a refund that follows finds nothing left to reverse."""
    pool = get_pool()
    rows = await pool.fetch(
        "SELECT beneficiary, kind, COALESCE(sum(amount_minor), 0) AS remaining FROM earnings_ledger "
        "WHERE booking_id = $1 AND kind IN ('platform_fee', 'direct_markup', 'traveller_platform_fee', 'agency_markup') GROUP BY beneficiary, kind", booking["id"])
    written = 0
    for r in rows:
        if int(r["remaining"]) <= 0:
            continue
        done = await pool.fetchval(
            "INSERT INTO earnings_ledger (booking_id, agency_id, beneficiary, entry_type, amount_minor, currency, idempotency_key, kind) "
            "VALUES ($1, $2, $3, 'reversal', $4, $5, $6, $7) ON CONFLICT (idempotency_key) DO NOTHING RETURNING 1",
            booking["id"], booking["agency_id"], r["beneficiary"], -int(r["remaining"]), booking["currency"], f"void:{booking['id']}:{r['kind']}", r["kind"])
        written += 1 if done else 0
    return written


async def reverse_for_refund(refund: dict) -> int:
    """A completed refund reverses each beneficiary's accrual in the refunded proportion (policy: proportional; the amount is never
    more than what is left of the accrual). One reversal per refund and beneficiary, however many times this runs."""
    pool = get_pool()
    booking = await pool.fetchrow(
        "SELECT id, paid_minor, total_minor, platform_commission_minor, payment_fee_minor, calc_version FROM bookings WHERE payment_reference = $1", refund["payment_reference"])
    if booking is None:
        return 0
    paid = int(booking["paid_minor"] or booking["total_minor"])
    # Pricing v5: the platform fee and the payment fee are not refundable, so the markup is reversed against what CAN be refunded.
    refundable_base = max(paid - int(booking["platform_commission_minor"] or 0) - int(booking["payment_fee_minor"] or 0), 1) if str(booking["calc_version"]).isdigit() and int(booking["calc_version"]) >= 5 else paid
    amount = int(refund.get("approved_cents") or refund["requested_cents"])
    written = 0
    agency_id = await pool.fetchval("SELECT agency_id FROM bookings WHERE id = $1", booking["id"])
    accrual_rows = await pool.fetch(
        "SELECT beneficiary, kind, COALESCE(sum(amount_minor) FILTER (WHERE entry_type = 'accrual'), 0) AS original, COALESCE(sum(amount_minor), 0) AS remaining "
        "FROM earnings_ledger WHERE booking_id = $1 GROUP BY beneficiary, kind", booking["id"])
    for row in accrual_rows:
        beneficiary, kind, original, accrued = row["beneficiary"], row["kind"], int(row["original"]), int(row["remaining"])
        if original <= 0:
            continue
        if kind == "traveller_platform_fee":
            continue                                    # Plan To Travel keeps the fee the traveller paid, whatever the supplier refunds
        base = refundable_base if kind == "agency_markup" else paid
        share = min(pricing.refundable_share(amount, base, original), max(accrued, 0))      # never reverse more than remains
        if share <= 0:
            continue
        # The key keeps the old shape for rows that predate the platform-fee model (no kind), so a re-run never double-reverses them.
        key = f"reversal:{refund['id']}:{beneficiary}" + (f":{kind}" if kind in ("platform_fee", "direct_markup", "agency_markup", "traveller_platform_fee") else "")
        done = await pool.fetchval(
            """
            INSERT INTO earnings_ledger (booking_id, agency_id, beneficiary, entry_type, amount_minor, currency, refund_request_id, idempotency_key, kind)
            VALUES ($1, $2, $3, 'reversal', $4, $5, $6, $7, $8) ON CONFLICT (idempotency_key) DO NOTHING RETURNING 1
            """, booking["id"], agency_id, beneficiary, -share, refund["currency"], refund["id"], key, kind)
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


async def record_receipt(*, currency: str, amount_minor: int, reference: str, note: str | None, received_on: date | None, actor_id: int,
                         agency_id: int | None = None) -> dict:
    """Money Plan To Travel actually received. With `agency_id` it is a payment of that agency's platform fees (it reduces what the
    agency owes); without, it is a general platform receipt."""
    row = await get_pool().fetchrow(
        "INSERT INTO platform_receipts (currency, amount_minor, reference, note, received_on, created_by, agency_id) "
        "VALUES ($1, $2, $3, $4, COALESCE($5, CURRENT_DATE), $6, $7) RETURNING *",
        currency.upper(), amount_minor, reference.strip()[:200], (note or "")[:500] or None, received_on, actor_id, agency_id)
    return dict(row)


# --- platform fees (what agencies owe Plan To Travel) -----------------------------------------------------

_FEE_KIND = "platform_fee"


async def fee_position(agency_id: int | None = None) -> list[dict]:
    """Per agency and currency: platform fee accrued, reversed (refunds), paid by the agency (receipts recorded against it) and the
    outstanding balance. Ledger figures, not a bank balance; legacy commission rows are not part of it."""
    rows = await get_pool().fetch(
        """
        SELECT l.agency_id, a.name AS agency_name, l.currency,
               COALESCE(sum(l.amount_minor) FILTER (WHERE l.entry_type = 'accrual'), 0) AS accrued_minor,
               COALESCE(-sum(l.amount_minor) FILTER (WHERE l.entry_type = 'reversal'), 0) AS reversed_minor
        FROM earnings_ledger l JOIN agencies a ON a.id = l.agency_id
        WHERE l.kind = $2 AND ($1::bigint IS NULL OR l.agency_id = $1)
        GROUP BY l.agency_id, a.name, l.currency ORDER BY a.name, l.currency
        """, agency_id, _FEE_KIND)
    paid = {(r["agency_id"], r["currency"]): int(r["total"]) for r in await get_pool().fetch(
        "SELECT agency_id, currency, sum(amount_minor) AS total FROM platform_receipts WHERE agency_id IS NOT NULL "
        "AND ($1::bigint IS NULL OR agency_id = $1) GROUP BY agency_id, currency", agency_id)}
    out = []
    for r in rows:
        item = dict(r)
        item["paid_minor"] = paid.get((r["agency_id"], r["currency"]), 0)
        item["outstanding_minor"] = int(r["accrued_minor"]) - int(r["reversed_minor"]) - item["paid_minor"]
        out.append(item)
    return out


async def fee_entries(*, agency_id: int | None = None, limit: int = 100, offset: int = 0) -> tuple[list[dict], int]:
    """Fee transactions (accruals and reversals) with the booking they belong to, newest first."""
    pool = get_pool()
    total = await pool.fetchval("SELECT count(*) FROM earnings_ledger WHERE kind = $2 AND ($1::bigint IS NULL OR agency_id = $1)", agency_id, _FEE_KIND)
    rows = await pool.fetch(
        """
        SELECT l.id, l.booking_id, b.public_ref, b.product, l.agency_id, a.name AS agency_name, l.entry_type, l.amount_minor, l.currency, l.rate_bps,
               l.created_at, b.channel
        FROM earnings_ledger l JOIN bookings b ON b.id = l.booking_id JOIN agencies a ON a.id = l.agency_id
        WHERE l.kind = $3 AND ($1::bigint IS NULL OR l.agency_id = $1) ORDER BY l.id DESC LIMIT $2 OFFSET $4
        """, agency_id, limit, _FEE_KIND, offset)
    return [dict(r) for r in rows], int(total)


async def fee_periods(*, agency_id: int | None = None, unit: str = "month") -> list[dict]:
    """Fee accrued and reversed per month or year and currency (net = accrued - reversed)."""
    trunc = "year" if unit == "year" else "month"
    rows = await get_pool().fetch(
        f"""
        SELECT date_trunc('{trunc}', l.created_at) AS period, l.currency,
               COALESCE(sum(l.amount_minor) FILTER (WHERE l.entry_type = 'accrual'), 0) AS accrued_minor,
               COALESCE(-sum(l.amount_minor) FILTER (WHERE l.entry_type = 'reversal'), 0) AS reversed_minor
        FROM earnings_ledger l WHERE l.kind = $2 AND ($1::bigint IS NULL OR l.agency_id = $1)
        GROUP BY 1, 2 ORDER BY 1 DESC, 2
        """, agency_id, _FEE_KIND)
    return [{**dict(r), "net_minor": int(r["accrued_minor"]) - int(r["reversed_minor"])} for r in rows]


async def fee_receipts(agency_id: int, limit: int = 100) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT id, currency, amount_minor, reference, note, received_on, created_at FROM platform_receipts WHERE agency_id = $1 ORDER BY id DESC LIMIT $2",
        agency_id, limit)
    return [dict(r) for r in rows]


async def revenue_summary() -> dict:
    """Plan To Travel's own revenue from fees and direct markups, never agency-collected money: per currency and product, per
    agency (fees), and the collected / outstanding split of the platform fees. Legacy commission rows are shown apart, not as revenue."""
    pool = get_pool()
    by_product = await pool.fetch(
        """
        SELECT l.kind, b.product, l.currency,
               COALESCE(sum(l.amount_minor) FILTER (WHERE l.entry_type = 'accrual'), 0) AS accrued_minor,
               COALESCE(-sum(l.amount_minor) FILTER (WHERE l.entry_type = 'reversal'), 0) AS reversed_minor
        FROM earnings_ledger l JOIN bookings b ON b.id = l.booking_id
        WHERE l.beneficiary = 'platform' GROUP BY l.kind, b.product, l.currency ORDER BY l.currency, l.kind, b.product
        """)
    rows = []
    for r in by_product:
        item = dict(r)
        item["kind"] = item["kind"] or "legacy_platform_commission"
        item["net_minor"] = int(r["accrued_minor"]) - int(r["reversed_minor"])
        item["is_revenue"] = item["kind"] in ("platform_fee", "direct_markup", "traveller_platform_fee")
        rows.append(item)
    positions = await fee_position()
    collected: dict[str, int] = {}
    outstanding: dict[str, int] = {}
    for p in positions:
        collected[p["currency"]] = collected.get(p["currency"], 0) + p["paid_minor"]
        outstanding[p["currency"]] = outstanding.get(p["currency"], 0) + p["outstanding_minor"]
    return {
        "by_kind_and_product": rows,
        "fee_by_agency": positions,
        "fee_collected_minor": collected,
        "fee_outstanding_minor": outstanding,
        "monthly": await fee_periods(unit="month"),
        "yearly": await fee_periods(unit="year"),
    }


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
