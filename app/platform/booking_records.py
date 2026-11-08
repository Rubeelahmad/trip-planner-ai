"""The unified booking record (`bookings`): one row per booking attempt, created when checkout starts, with the price breakdown
snapshotted at that moment and SEPARATE payment / supplier / refund statuses.

The row is a read model kept in step with the sources of truth (the lead, the flight order, the reconciliation cases and the
refund requests) by `sync_booking`, which is idempotent and safe to call from any place that changes one of them. The price
snapshot is written once and never recomputed, so a later commission change cannot alter a booking that already exists.

Statuses are deliberately separate: payment (did we collect money), supplier (is there a real airline / hotel booking) and
refund (what happened to a refund request). A paid booking whose ticket could not be issued is `succeeded` + `failed`, never a
single ambiguous "failed"."""
import logging
import secrets

import asyncpg

from app.db.pool import get_pool
from app.platform import earnings, finance_repo, invoices, pricing

logger = logging.getLogger("trip_planner.platform.booking_records")

_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"        # no 0/O/1/I: the reference is read out over the phone
_ORDER_SUPPLIER = {"booked": "confirmed", "failed": "failed", "on_hold": "on_hold", "cancelled": "cancelled", "pending": "pending"}
_REFUND_STATUS = {"requested": "requested", "under_review": "under_review", "needs_info": "under_review", "approved": "approved",
                  "processing": "processing", "failed": "failed", "rejected": "rejected", "cancelled": "none"}


def _new_ref() -> str:
    return "PTT-" + "".join(secrets.choice(_ALPHABET) for _ in range(8))


def _channel(agency: dict | None, source: str | None, hint: str | None) -> str:
    if hint:
        return hint
    if (source or "").startswith("whatsapp"):
        return "whatsapp"
    return "main_site" if agency and agency.get("is_platform_owned") else "agency_site"


def _product(source: str | None, order: dict | None, hint: str | None) -> str:
    if hint:
        return hint
    return "hotel" if (source or "").startswith("hotel") and not order else "flight"


def _legacy_pricing(order: dict, currency: str) -> dict:
    """Price components of an order created before the itemised model (no tax / fee columns). There the platform fee was carved
    out of the agency markup, so the agency's own part is markup - platform fee and the components still add up to the total."""
    m = lambda v: pricing.to_minor(v or 0, currency)
    supplier, markup, platform, total = m(order["total_amount"]), m(order.get("agency_markup_amount")), m(order.get("platform_fee_amount")), m(order.get("customer_facing_amount") or order["total_amount"])
    modern = order.get("tax_amount") is not None
    agency = markup if modern else max(markup - platform, 0)
    tax, fee = m(order.get("tax_amount")), m(order.get("payment_fee_amount"))
    if supplier + agency + platform + tax + fee != total:      # keep the invoice adding up whatever an old row held
        agency = max(total - supplier - platform - tax - fee, 0)
        total = supplier + agency + platform + tax + fee
    return {
        "supplier_minor": supplier, "agency_commission_bps": int(order.get("markup_bps") or 0), "agency_commission_minor": agency,
        "platform_commission_bps": int(order.get("platform_fee_bps") or 0), "platform_commission_minor": platform,
        "tax_bps": 0, "tax_minor": tax, "payment_fee_minor": fee, "total_minor": total, "calc_version": "2" if modern else "1",
        "pricing": {"source": "order" if modern else "legacy_order", "currency": currency},
    }


def _from_quote(quote, extra: dict | None = None) -> dict:
    b = quote.breakdown
    snapshot = b.as_dict()
    snapshot.update({
        "quote_created_at": quote.quote_created_at.isoformat() if quote.quote_created_at else None,
        "quote_expires_at": quote.quote_expires_at.isoformat() if quote.quote_expires_at else None,
        **(extra or {}),
    })
    return {
        "supplier_minor": b.supplier_minor, "agency_commission_bps": b.agency_commission_bps, "agency_commission_minor": b.agency_commission_minor,
        "platform_commission_bps": b.platform_commission_bps, "platform_commission_minor": b.platform_commission_minor, "tax_bps": b.tax_bps,
        "tax_minor": b.tax_minor, "payment_fee_minor": b.payment_fee_minor, "total_minor": b.total_minor, "calc_version": b.version,
        "pricing": snapshot, "policy_id": b.policy_id, "platform_fee_bps": b.platform_fee_bps, "platform_fee_minor": b.platform_fee_minor,
        "platform_fee_base_minor": b.platform_fee_base_minor,
    }


def _unitemised(total_minor: int, currency: str) -> dict:
    return {
        "supplier_minor": total_minor, "agency_commission_bps": 0, "agency_commission_minor": 0, "platform_commission_bps": 0,
        "platform_commission_minor": 0, "tax_bps": 0, "tax_minor": 0, "payment_fee_minor": 0, "total_minor": total_minor, "calc_version": "1",
        "pricing": {"source": "unitemised", "currency": currency},
    }


_INSERT = """
    INSERT INTO bookings (public_ref, agency_id, lead_id, flight_order_request_id, channel, product, currency, supplier_minor,
                          agency_commission_bps, agency_commission_minor, platform_commission_bps, platform_commission_minor,
                          tax_bps, tax_minor, payment_fee_minor, total_minor, calc_version, pricing, details, customer,
                          payment_reference, policy_id, platform_fee_bps, platform_fee_minor, platform_fee_base_minor, booked_by, booked_by_user_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
    ON CONFLICT (payment_reference) DO NOTHING RETURNING id
"""


async def _insert(*, agency_id, lead, order_id, channel, product, currency, price: dict, details: dict, transaction_id: str, booked_by_user_id: int | None = None) -> None:
    customer = {"name": (lead or {}).get("name"), "email": (lead or {}).get("email"), "phone": (lead or {}).get("phone")}
    for _ in range(5):
        try:
            await get_pool().fetchval(
                _INSERT, _new_ref(), agency_id, (lead or {}).get("id"), order_id, channel, product, currency, price["supplier_minor"],
                price["agency_commission_bps"], price["agency_commission_minor"], price["platform_commission_bps"], price["platform_commission_minor"],
                price["tax_bps"], price["tax_minor"], price["payment_fee_minor"], price["total_minor"], price["calc_version"],
                price["pricing"], details, customer, transaction_id, price.get("policy_id"),
                price.get("platform_fee_bps", 0), price.get("platform_fee_minor", 0), price.get("platform_fee_base_minor", 0),
                "agency_staff" if booked_by_user_id else "customer", booked_by_user_id,
            )
            return
        except asyncpg.UniqueViolationError as e:
            if "public_ref" in str(e):
                continue                        # a reference collision: draw another reference
            if await get_pool().fetchval("SELECT 1 FROM bookings WHERE payment_reference = $1", transaction_id):
                return                          # a concurrent sync of the same payment created the row first (it also owns the flight order): done
            raise                               # a different unique key with no booking behind it: a real problem
    raise RuntimeError("could not allocate a unique booking reference")


async def record_checkout(*, lead: dict, agency: dict, transaction_id: str, product: str | None = None, channel: str | None = None,
                          quote=None, details: dict | None = None, total_cents: int | None = None, currency: str | None = None, provider: str | None = None,
                          snapshot_extra: dict | None = None) -> dict | None:
    """Creates the booking row when a payment is started. `quote` (a BookingQuote) is the exact price the customer is charged;
    without one the order row, or failing that `total_cents`, is used. Never raises: the payment must not fail over a record."""
    try:
        existing = await get_pool().fetchval("SELECT id FROM bookings WHERE payment_reference = $1", transaction_id)
        if existing is None and quote is not None:
            currency = quote.currency
            await _insert(agency_id=agency["id"], lead=lead, order_id=await get_pool().fetchval("SELECT id FROM flight_order_requests WHERE payment_reference = $1", transaction_id),
                          channel=_channel(agency, lead.get("source"), channel), product=_product(lead.get("source"), None, product), currency=currency,
                          price=_from_quote(quote, snapshot_extra), details=details or {}, transaction_id=transaction_id,
                          booked_by_user_id=agency.get("_booked_by_staff"))
        elif existing is None and total_cents:
            await _insert(agency_id=agency["id"], lead=lead, order_id=None, channel=_channel(agency, lead.get("source"), channel),
                          product=_product(lead.get("source"), None, product), currency=(currency or "USD").upper(),
                          price=_unitemised(total_cents, (currency or "USD").upper()), details=details or {}, transaction_id=transaction_id)
        if provider:
            await get_pool().execute("UPDATE bookings SET payment_provider = $2 WHERE payment_reference = $1 AND payment_provider IS NULL", transaction_id, provider)
        return await sync_booking(transaction_id, channel=channel, product=product, details=details)
    except Exception:  # noqa: BLE001
        logger.exception("could not record the booking for transaction %s", transaction_id)
        return None


async def sync_booking(transaction_id: str, *, channel: str | None = None, product: str | None = None, details: dict | None = None) -> dict | None:
    """Brings the booking row for a payment in line with the lead, order, cases and refunds; creates it from the order or lead if
    it does not exist yet (older payments). Returns the row, or None if the payment is unknown. Idempotent."""
    pool = get_pool()
    order = await pool.fetchrow("SELECT * FROM flight_order_requests WHERE payment_reference = $1 ORDER BY id DESC LIMIT 1", transaction_id)
    order = dict(order) if order else None
    lead_id = order["lead_id"] if order else None
    lead = await pool.fetchrow(
        "SELECT * FROM leads WHERE id = $1 OR payment_reference = $2 ORDER BY (payment_reference = $2) DESC LIMIT 1", lead_id, transaction_id)
    lead = dict(lead) if lead else None
    booking = await pool.fetchrow("SELECT * FROM bookings WHERE payment_reference = $1", transaction_id)
    if booking is None:
        if lead is None and order is None:
            return None
        agency_id = (order or lead)["agency_id"]
        agency = dict(await pool.fetchrow("SELECT id, is_platform_owned FROM agencies WHERE id = $1", agency_id))
        if order:
            currency = (order["currency"] or "USD").upper()
            price = _legacy_pricing(order, currency)
        else:
            currency = (lead.get("booking_currency") or "USD").upper()
            price = _unitemised(int(lead.get("booking_value_cents") or 0), currency)
        await _insert(agency_id=agency_id, lead=lead, order_id=order["id"] if order else None, channel=_channel(agency, (lead or {}).get("source"), channel),
                      product=_product((lead or {}).get("source"), order, product), currency=currency, price=price, details=details or {}, transaction_id=transaction_id)
        booking = await pool.fetchrow("SELECT * FROM bookings WHERE payment_reference = $1", transaction_id)
        if booking is None:
            return None
        derived = (order or {}).get("payment_gateway") or ((lead or {}).get("payment_collected_by") or "").replace("platform_", "") or None
        if derived:
            await pool.execute("UPDATE bookings SET payment_provider = $2 WHERE id = $1 AND payment_provider IS NULL", booking["id"], derived)
    booking = dict(booking)

    lead_is_current = lead is not None and lead.get("payment_reference") == transaction_id
    paid = booking["payment_status"] == "succeeded" or (lead_is_current and lead.get("status") == "booked") or (order and order["status"] == "booked")
    if paid:
        payment_status = "succeeded"
    else:
        link = await finance_repo.latest_link_for_transaction(transaction_id)
        payment_status = "expired" if link and link.get("status") == "expired" else booking["payment_status"] if booking["payment_status"] in ("processing", "failed") else "awaiting_payment"
    paid_minor = booking["paid_minor"]
    if payment_status == "succeeded":
        paid_minor = int(lead["booking_value_cents"]) if lead_is_current and lead.get("booking_value_cents") else (paid_minor or booking["total_minor"])

    refunds = [dict(r) for r in await pool.fetch(
        "SELECT status, approved_cents, supplier_cancellation FROM booking_refund_requests WHERE payment_reference = $1 ORDER BY id DESC", transaction_id)]
    refunded = sum(int(r["approved_cents"] or 0) for r in refunds if r["status"] == "succeeded")
    refund_status = "none"
    if refunds:
        latest = refunds[0]["status"]
        if refunded > 0 and (latest in ("succeeded", "rejected", "cancelled")):
            refund_status = "refunded" if refunded >= paid_minor > 0 else "partially_refunded"
        else:
            refund_status = _REFUND_STATUS.get(latest, "none")

    case = await pool.fetchrow(
        "SELECT resolution FROM booking_cases WHERE payment_reference = $1 AND status = 'resolved' AND resolution IN ('confirmed', 'cancelled') "
        "ORDER BY resolved_at DESC NULLS LAST LIMIT 1", transaction_id)
    if order:
        supplier_status = _ORDER_SUPPLIER.get(order["status"], "pending")
    else:
        supplier_status = "manual_review" if payment_status == "succeeded" else "pending"
    if case and supplier_status in ("manual_review", "failed", "pending"):
        supplier_status = "confirmed" if case["resolution"] == "confirmed" else "cancelled"
    if any(r["supplier_cancellation"] == "confirmed" and r["status"] in ("approved", "processing", "succeeded") for r in refunds):
        supplier_status = "cancelled"

    updated = await pool.fetchrow(
        """
        UPDATE bookings SET payment_status = $2::text, supplier_status = $3::text, refund_status = $4::text, paid_minor = $5::bigint, refunded_minor = $6::bigint,
               supplier_reference = COALESCE($7::text, supplier_reference), flight_order_request_id = COALESCE(flight_order_request_id, $8::bigint),
               lead_id = COALESCE(lead_id, $9::bigint), paid_at = CASE WHEN $2::text = 'succeeded' THEN COALESCE(paid_at, now()) ELSE paid_at END,
               details = CASE WHEN $10::jsonb = '{}'::jsonb THEN details ELSE details || $10::jsonb END, updated_at = now()
        WHERE id = $1
        RETURNING *
        """,
        booking["id"], payment_status, supplier_status, refund_status, paid_minor, refunded, order["booking_reference"] if order else None,
        order["id"] if order else None, lead["id"] if lead else None, details or {},
    )
    row = dict(updated)
    await _tell_super_admin(booking, row)
    await pool.execute("UPDATE booking_refund_requests SET booking_id = $1 WHERE payment_reference = $2 AND booking_id IS NULL", row["id"], transaction_id)
    if row["payment_status"] == "succeeded":
        try:
            await earnings.accrue(row)
        except Exception:  # noqa: BLE001 — the accrual is idempotent and is retried by the next sync
            logger.exception("could not record the earnings for booking %s", row["public_ref"])
        try:
            await invoices.ensure_invoice(row["id"])
        except Exception:  # noqa: BLE001 — the booking row is correct; the invoice is retried by the next sync
            logger.exception("could not issue the invoice for booking %s", row["public_ref"])
    return row


async def _tell_super_admin(before: dict, after: dict) -> None:
    """Step-by-step booking notices for the Super Admin team (the agency is told by the payment flow itself): payment received, the
    airline/hotel side failed, or a booking that needs a person. Sent once per booking and step; never raises."""
    from app.platform import notifications, repo

    events = []
    if before["payment_status"] != "succeeded" and after["payment_status"] == "succeeded":
        events.append("paid")
    if before["supplier_status"] != after["supplier_status"] and after["supplier_status"] in ("failed", "manual_review", "confirmed"):
        events.append(f"supplier_{after['supplier_status']}")
    for event in events:
        try:
            if await repo.claim_notice(after["agency_id"], f"booking_admin_{event}", after["public_ref"]):
                await notifications.notify_admin_booking(after, event)
        except Exception:  # noqa: BLE001
            logger.exception("could not tell Super Admin about booking %s (%s)", after["public_ref"], event)


async def backfill(limit: int = 500) -> int:
    """Creates / refreshes booking rows for payments that have none (bookings made before this table existed), and issues the
    missing invoices for paid ones. Idempotent; run at startup and by the reconciler."""
    rows = await get_pool().fetch(
        """
        SELECT payment_reference AS txn FROM flight_order_requests o
        WHERE payment_reference IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.payment_reference = o.payment_reference)
        UNION
        SELECT payment_reference FROM leads l
        WHERE payment_reference IS NOT NULL AND status = 'booked' AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.payment_reference = l.payment_reference)
        LIMIT $1
        """, limit)
    done = 0
    for r in rows:
        try:
            if await sync_booking(r["txn"]):
                done += 1
        except Exception:  # noqa: BLE001
            logger.exception("backfill failed for transaction %s", r["txn"])
    missing = await get_pool().fetch(
        "SELECT b.id FROM bookings b WHERE b.payment_status = 'succeeded' AND NOT EXISTS (SELECT 1 FROM booking_invoices i WHERE i.booking_id = b.id AND i.kind = 'invoice') LIMIT $1", limit)
    for r in missing:
        try:
            await invoices.ensure_invoice(r["id"])
        except Exception:  # noqa: BLE001
            logger.exception("invoice backfill failed for booking %s", r["id"])
    unaccrued = await get_pool().fetch(
        "SELECT * FROM bookings b WHERE b.payment_status = 'succeeded' AND (b.agency_commission_minor + b.platform_commission_minor) > 0 "
        "AND NOT EXISTS (SELECT 1 FROM earnings_ledger e WHERE e.booking_id = b.id) LIMIT $1", limit)
    for r in unaccrued:                     # payments from before the earnings ledger existed: accrue what their snapshot says (idempotent)
        try:
            await earnings.accrue(dict(r))
        except Exception:  # noqa: BLE001
            logger.exception("earnings backfill failed for booking %s", r["id"])
    return done


# --- listing and detail (the Bookings tables) ---------------------------------------------------------

_SORTS = {"created": "b.created_at", "total": "b.total_minor", "paid": "b.paid_minor", "ref": "b.public_ref", "customer": "lower(b.customer->>'name')",
          "payment": "b.payment_status", "supplier": "b.supplier_status", "refund": "b.refund_status"}
_SUPPLIER_PRODUCTS = {"duffel": ("flight",), "duffel_stays": ("hotel",)}
_LIST_SELECT = """
    SELECT b.*, a.name AS agency_name, a.is_platform_owned,
           inv.invoice_number, inv.id AS invoice_id, inv.status AS invoice_status,
           (SELECT count(*) FROM booking_invoices c WHERE c.booking_id = b.id AND c.kind = 'credit_note') AS credit_notes,
           (SELECT COALESCE(sum(e.amount_minor), 0) FROM earnings_ledger e WHERE e.booking_id = b.id AND e.beneficiary = 'agency') AS agency_earned_minor,
           (SELECT COALESCE(sum(e.amount_minor), 0) FROM earnings_ledger e WHERE e.booking_id = b.id AND e.beneficiary = 'platform') AS platform_earned_minor,
           (SELECT COALESCE(-sum(e.amount_minor), 0) FROM earnings_ledger e WHERE e.booking_id = b.id AND e.entry_type = 'reversal') AS commission_reversed_minor,
           (SELECT CASE WHEN count(*) = 0 THEN 'none'
                        WHEN bool_and(COALESCE(s.status, '') = 'paid') THEN 'settled'
                        WHEN bool_or(COALESCE(s.status, '') = 'draft') THEN 'in_settlement'
                        ELSE 'unsettled' END
              FROM earnings_ledger e LEFT JOIN earnings_settlements s ON s.id = e.settlement_id
             WHERE e.booking_id = b.id AND e.beneficiary = 'agency' AND e.entry_type = 'accrual') AS settlement_status
    FROM bookings b
    JOIN agencies a ON a.id = b.agency_id
    LEFT JOIN booking_invoices inv ON inv.booking_id = b.id AND inv.kind = 'invoice'
"""


def _net_revenue(row: dict) -> int:
    """What the platform keeps from this booking after refunds: its own commission (plus the agency commission on the platform's
    own agency, which is the platform's revenue), reduced in the refunded proportion."""
    earned = (int(row["platform_commission_minor"]) + int(row.get("platform_fee_minor") or 0)
              + (int(row["agency_commission_minor"]) if row.get("is_platform_owned") else 0))
    paid = int(row["paid_minor"] or 0)
    kept = 1 - min(int(row["refunded_minor"] or 0), paid) / paid if paid else 1
    return round(earned * kept) if row["payment_status"] == "succeeded" else 0


async def list_bookings(agency_id: int | None, *, q: str | None = None, payment_status: str | None = None, supplier_status: str | None = None,
                        refund_status: str | None = None, product: str | None = None, channel: str | None = None, filter_agency_id: int | None = None,
                        date_from=None, date_to=None, sort: str = "created", descending: bool = True, limit: int = 25, offset: int = 0,
                        include_unpaid: bool = True, settlement_status: str | None = None, supplier: str | None = None) -> dict:
    conditions, values = [], []

    def add(sql: str, value) -> None:
        values.append(value)
        conditions.append(sql.replace("?", f"${len(values)}"))

    scope = agency_id if agency_id is not None else filter_agency_id
    if scope is not None:
        add("b.agency_id = ?", scope)
    for column, value in (("payment_status", payment_status), ("supplier_status", supplier_status), ("refund_status", refund_status), ("product", product), ("channel", channel)):
        if value:
            add(f"b.{column} = ?", value)
    if not include_unpaid:
        conditions.append("b.payment_status = 'succeeded'")
    if supplier in _SUPPLIER_PRODUCTS:
        add("b.product = ANY(?::text[])", list(_SUPPLIER_PRODUCTS[supplier]))
    if settlement_status:
        # the same expression the select exposes, so the filter and the column can never disagree
        add("""(SELECT CASE WHEN count(*) = 0 THEN 'none' WHEN bool_and(COALESCE(s.status, '') = 'paid') THEN 'settled'
                           WHEN bool_or(COALESCE(s.status, '') = 'draft') THEN 'in_settlement' ELSE 'unsettled' END
                  FROM earnings_ledger e LEFT JOIN earnings_settlements s ON s.id = e.settlement_id
                 WHERE e.booking_id = b.id AND e.beneficiary = 'agency' AND e.entry_type = 'accrual') = ?""", settlement_status)
    if date_from:
        add("b.created_at >= ?", date_from)
    if date_to:
        add("b.created_at < ?", date_to)
    if q and q.strip():
        add("(lower(b.public_ref) LIKE ? OR lower(b.customer->>'name') LIKE ? OR lower(b.customer->>'email') LIKE ? OR lower(b.payment_reference) LIKE ? "
            "OR lower(coalesce(b.supplier_reference, '')) LIKE ? OR lower(coalesce(inv.invoice_number, '')) LIKE ?)"
            , f"%{q.strip().lower()}%")        # one parameter, referenced six times
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    order = f"{_SORTS.get(sort, _SORTS['created'])} {'DESC' if descending else 'ASC'}, b.id DESC"
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM bookings b LEFT JOIN booking_invoices inv ON inv.booking_id = b.id AND inv.kind = 'invoice' {where}", *values)
    rows = await pool.fetch(f"{_LIST_SELECT} {where} ORDER BY {order} LIMIT ${len(values) + 1} OFFSET ${len(values) + 2}", *values, limit, offset)
    items = []
    for r in rows:
        item = dict(r)
        item["supplier"] = {"flight": "duffel", "hotel": "duffel_stays"}.get(item["product"], "duffel+duffel_stays")
        item["outstanding_minor"] = max(int(item["total_minor"]) - int(item["paid_minor"] or 0), 0) if item["payment_status"] != "succeeded" else 0
        item["net_revenue_minor"] = _net_revenue(item)
        items.append(item)
    return {"total": int(total), "items": items}


async def get_booking(booking_id: int, *, agency_id: int | None = None) -> dict | None:
    row = await get_pool().fetchrow(f"{_LIST_SELECT} WHERE b.id = $1 AND ($2::bigint IS NULL OR b.agency_id = $2)", booking_id, agency_id)
    if row is None:
        return None
    item = dict(row)
    item["net_revenue_minor"] = _net_revenue(item)
    return item
