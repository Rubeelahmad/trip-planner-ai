"""Booking invoices and credit notes.

An invoice is a snapshot taken when a payment clears and is never edited afterwards. A refund does not change it: it adds a
credit note (its own number, linked to the invoice) and moves the invoice's status to partially_refunded / refunded. Numbers
come from database sequences (unique; a failed insert may skip a number, which is allowed, a duplicate is not).

Access to the PDF is by short-lived signed link (HMAC-signed JWT, 15 minutes, one invoice, one purpose), never by a guessable
id: agencies and Super Admin mint a link from the dashboard, the customer proves ownership with the booking's email."""
import logging
from datetime import datetime, timedelta, timezone

import jwt

from app.config import settings
from app.db.pool import get_pool
from app.platform import pricing, refund_policy
from app.platform.security import resolve_jwt_secret

logger = logging.getLogger("trip_planner.platform.invoices")

LINK_TTL = timedelta(minutes=15)
_PURPOSE = "booking-invoice-pdf"


class InvoiceError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code, self.message = status_code, message


def _money(minor: int, currency: str) -> str:
    return f"{currency} {pricing.from_minor(int(minor), currency):,.{pricing.exponent(currency)}f}"


def _lines(b: dict) -> list[dict]:
    cur = b["currency"]
    candidates = [
        ("Travel services (airline / hotel)", b["supplier_minor"], None),
        ("Agency service fee", b["agency_commission_minor"], b["agency_commission_bps"]),
        ("Platform service fee", b["platform_commission_minor"], b["platform_commission_bps"]),
        ("Taxes", b["tax_minor"], b["tax_bps"]),
        ("Payment processing fee", b["payment_fee_minor"], None),
    ]
    return [{"description": d, "rate_bps": r or None, "amount_minor": int(a), "amount": _money(a, cur)} for d, a, r in candidates if a or d.startswith("Travel")]


async def _number(prefix: str, sequence: str) -> str:
    n = await get_pool().fetchval(f"SELECT nextval('{sequence}')")
    return f"{prefix}-{datetime.now(timezone.utc).year}-{int(n):06d}"


async def _booking_context(booking_id: int) -> dict | None:
    row = await get_pool().fetchrow(
        """
        SELECT b.*, a.name AS agency_name, a.contact_email AS agency_email, a.contact_phone AS agency_phone, a.website AS agency_website,
               a.brand_color AS agency_color, a.is_platform_owned
        FROM bookings b JOIN agencies a ON a.id = b.agency_id WHERE b.id = $1
        """, booking_id)
    return dict(row) if row else None


async def ensure_invoice(booking_id: int) -> dict | None:
    """Issues the invoice for a paid booking exactly once (the unique index decides if two callers race) and returns it."""
    pool = get_pool()
    existing = await pool.fetchrow("SELECT * FROM booking_invoices WHERE booking_id = $1 AND kind = 'invoice'", booking_id)
    if existing:
        return dict(existing)
    b = await _booking_context(booking_id)
    if b is None or b["payment_status"] != "succeeded":
        return None
    snapshot = {
        "seller": {"name": b["agency_name"], "email": b["agency_email"], "phone": b["agency_phone"], "website": b["agency_website"], "brand_color": b["agency_color"]},
        "platform": "Plan To Travel",
        "customer": b["customer"],
        "booking": {"reference": b["public_ref"], "product": b["product"], "supplier_reference": b["supplier_reference"], "details": b["details"], "channel": b["channel"]},
        "lines": _lines(b),
        "currency": b["currency"], "total_minor": int(b["total_minor"]), "total": _money(b["total_minor"], b["currency"]),
        "payment": {"provider": (b.get("payment_provider") or "").title() or "Payment provider", "transaction_id": b["payment_reference"], "paid_minor": int(b["paid_minor"]), "paid": _money(b["paid_minor"], b["currency"]),
                    "paid_at": b["paid_at"].isoformat() if b["paid_at"] else None},
        "terms": refund_policy.invoice_terms(), "policy_version": refund_policy.POLICY_VERSION, "calc_version": b["calc_version"],
    }
    number = await _number("INV", "booking_invoice_seq")
    row = await pool.fetchrow(
        """
        INSERT INTO booking_invoices (invoice_number, kind, booking_id, agency_id, currency, total_minor, snapshot)
        VALUES ($1, 'invoice', $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING *
        """, number, booking_id, b["agency_id"], b["currency"], int(b["total_minor"]), snapshot)
    if row is None:                                       # lost a race: the other caller's invoice is the one
        row = await pool.fetchrow("SELECT * FROM booking_invoices WHERE booking_id = $1 AND kind = 'invoice'", booking_id)
    return dict(row) if row else None


async def issue_credit_note(refund: dict) -> dict | None:
    """A credit note for a completed refund, once per refund. The commissions and tax are reversed in the refunded proportion.
    Also moves the invoice's status to partially_refunded or refunded."""
    pool = get_pool()
    booking_id = refund.get("booking_id") or await pool.fetchval("SELECT id FROM bookings WHERE payment_reference = $1", refund["payment_reference"])
    if booking_id is None:
        return None
    invoice = await ensure_invoice(booking_id)
    if invoice is None:
        return None
    b = await _booking_context(booking_id)
    cur, amount, paid = b["currency"], int(refund["approved_cents"] or refund["requested_cents"]), int(b["paid_minor"] or b["total_minor"])
    share = lambda component: pricing.refundable_share(amount, paid, int(component))
    snapshot = {
        "seller": invoice["snapshot"]["seller"], "platform": "Plan To Travel", "customer": b["customer"],
        "booking": invoice["snapshot"]["booking"], "currency": cur, "total_minor": amount, "total": _money(amount, cur),
        "credits_invoice": invoice["invoice_number"], "refund_reference": refund["public_ref"], "reason": refund.get("reason"),
        "reversed": {"agency_commission_minor": share(b["agency_commission_minor"]), "platform_commission_minor": share(b["platform_commission_minor"]),
                     "tax_minor": share(b["tax_minor"])},
        "lines": [{"description": f"Refund of {invoice['invoice_number']} (request {refund['public_ref']})", "rate_bps": None, "amount_minor": -amount, "amount": "-" + _money(amount, cur)}],
        "payment": {"provider": (b.get("payment_provider") or "").title() or "Payment provider", "transaction_id": b["payment_reference"], "refund_id": refund.get("provider_refund_id"),
                    "refunded_to": "the original payment method"},
        "terms": refund_policy.invoice_terms(),
    }
    number = await _number("CN", "booking_credit_note_seq")
    row = await pool.fetchrow(
        """
        INSERT INTO booking_invoices (invoice_number, kind, booking_id, agency_id, related_invoice_id, refund_request_id, currency, total_minor, snapshot)
        VALUES ($1, 'credit_note', $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING *
        """, number, booking_id, b["agency_id"], invoice["id"], refund["id"], cur, amount, snapshot)
    if row is None:
        row = await pool.fetchrow("SELECT * FROM booking_invoices WHERE refund_request_id = $1 AND kind = 'credit_note'", refund["id"])
    credited = int(await pool.fetchval("SELECT COALESCE(sum(total_minor), 0) FROM booking_invoices WHERE related_invoice_id = $1 AND kind = 'credit_note'", invoice["id"]))
    await pool.execute("UPDATE booking_invoices SET status = $2 WHERE id = $1", invoice["id"], "refunded" if credited >= int(invoice["total_minor"]) else "partially_refunded")
    return dict(row) if row else None


# --- listing -------------------------------------------------------------------------------------------

_LIST_SELECT = """
    SELECT i.id, i.invoice_number, i.kind, i.status, i.currency, i.total_minor, i.issued_at, i.booking_id, i.agency_id, i.related_invoice_id,
           b.public_ref AS booking_ref, b.payment_reference, b.customer, b.product, a.name AS agency_name,
           ri.invoice_number AS related_invoice_number
    FROM booking_invoices i JOIN bookings b ON b.id = i.booking_id JOIN agencies a ON a.id = i.agency_id
    LEFT JOIN booking_invoices ri ON ri.id = i.related_invoice_id
"""


async def list_invoices(agency_id: int | None, *, q: str | None = None, kind: str | None = None, status: str | None = None,
                        limit: int = 25, offset: int = 0) -> dict:
    conditions, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"i.agency_id = ${len(values)}")
    if kind in ("invoice", "credit_note"):
        values.append(kind)
        conditions.append(f"i.kind = ${len(values)}")
    if status:
        values.append(status)
        conditions.append(f"i.status = ${len(values)}")
    if q and q.strip():
        values.append(f"%{q.strip().lower()}%")
        n = len(values)
        conditions.append(f"(lower(i.invoice_number) LIKE ${n} OR lower(b.public_ref) LIKE ${n} OR lower(b.customer->>'name') LIKE ${n} "
                          f"OR lower(b.customer->>'email') LIKE ${n} OR lower(b.payment_reference) LIKE ${n})")
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    total = await get_pool().fetchval(f"SELECT count(*) FROM booking_invoices i JOIN bookings b ON b.id = i.booking_id {where}", *values)
    rows = await get_pool().fetch(f"{_LIST_SELECT} {where} ORDER BY i.issued_at DESC, i.id DESC LIMIT ${len(values) + 1} OFFSET ${len(values) + 2}", *values, limit, offset)
    return {"total": int(total), "items": [dict(r) for r in rows]}


async def get_invoice(invoice_id: int, *, agency_id: int | None = None) -> dict | None:
    row = await get_pool().fetchrow(
        "SELECT * FROM booking_invoices WHERE id = $1 AND ($2::bigint IS NULL OR agency_id = $2)", invoice_id, agency_id)
    return dict(row) if row else None


async def invoices_for_booking(booking_id: int) -> list[dict]:
    rows = await get_pool().fetch("SELECT id, invoice_number, kind, status, total_minor, currency, issued_at FROM booking_invoices WHERE booking_id = $1 ORDER BY id", booking_id)
    return [dict(r) for r in rows]


# --- signed access -------------------------------------------------------------------------------------

def make_link_token(invoice_id: int) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({"iid": invoice_id, "purpose": _PURPOSE, "iat": now, "exp": now + LINK_TTL}, resolve_jwt_secret(), algorithm="HS256")


def read_link_token(token: str) -> int:
    try:
        claims = jwt.decode(token, resolve_jwt_secret(), algorithms=["HS256"], options={"require": ["exp", "iid"]})
    except jwt.ExpiredSignatureError as e:
        raise InvoiceError(410, "This invoice link has expired. Open it again from your dashboard or email.") from e
    except jwt.PyJWTError as e:
        raise InvoiceError(404, "Invoice not found.") from e
    if claims.get("purpose") != _PURPOSE:
        raise InvoiceError(404, "Invoice not found.")
    return int(claims["iid"])


def link_url(invoice_id: int) -> str:
    base = settings.public_api_base_url.rstrip("/") if getattr(settings, "public_api_base_url", "") else ""
    return f"{base}/api/public/invoices/{make_link_token(invoice_id)}/pdf"
