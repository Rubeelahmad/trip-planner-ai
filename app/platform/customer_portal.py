"""Manage my booking: what a customer can see and do about their own booking without calling anyone.

Proof of ownership is the booking reference + the e-mail on it + a one-time code e-mailed to that address. The code is short-lived, limited
to a few attempts, stored only as a keyed hash, and the answers never reveal whether a booking exists. Every action then re-checks, on the
server, that the booking's e-mail is the one the customer proved: a booking id from the browser is never trusted by itself.

A flight can be cancelled by the customer: we read the live Duffel order, ask the airline for its cancellation quote, work out exactly what comes
back (the platform fee is kept; see pricing.cancellation_breakdown), show it, and only when the customer confirms that same quote do we cancel with
the airline and refund the original payment, through the existing refund pipeline (booking_refunds) so a retry can never cancel twice or refund
twice. Where the airline answer is uncertain (a timeout, an unexpected status) nothing is retried blindly: the order is re-read, and if it is
still unclear the case goes to a person. Hotels cannot be cancelled through the API yet, so a customer asks and a person handles it."""
import hashlib
import hmac
import logging
import re
import secrets
from datetime import datetime, timedelta, timezone

import httpx

from app.platform import admin_alerts, booking_refunds, finance_repo, notifications, pricing, repo
from app.platform.security import resolve_jwt_secret
from app.tools import flights as flights_tool

logger = logging.getLogger("trip_planner.platform.customer_portal")

CODE_MINUTES = 10
MAX_CODE_ATTEMPTS = 5
QUOTE_MINUTES = 10
_EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")


class PortalError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code, self.message = status_code, message


def _now() -> datetime:
    return datetime.now(timezone.utc)


def normalise_email(email: str) -> str:
    value = (email or "").strip().lower()
    if not _EMAIL.fullmatch(value) or len(value) > 254:
        raise PortalError(422, "Enter a valid email address.")
    return value


def _hash_code(email: str, booking_id: int, code: str) -> str:
    return hmac.new(resolve_jwt_secret().encode(), f"{email}|{booking_id}|{code}".encode(), hashlib.sha256).hexdigest()


# ---------------------------------------------------------------- booking lookup and ownership

_BOOKING_SELECT = """
    SELECT b.*, a.name AS agency_name, a.slug AS agency_slug, a.is_platform_owned, a.contact_email AS agency_contact_email,
           a.contact_phone AS agency_contact_phone, a.brand_color AS agency_brand_color
    FROM bookings b JOIN agencies a ON a.id = b.agency_id
"""


async def find_booking(reference: str, email: str) -> dict | None:
    """The booking with this reference (our PTT- reference or the payment reference) whose e-mail is this one, else None."""
    row = await repo.get_pool().fetchrow(
        f"{_BOOKING_SELECT} WHERE (b.public_ref = $1 OR b.payment_reference = $1) AND lower(b.customer->>'email') = $2",
        reference.strip(), email)
    return dict(row) if row else None


async def owned_booking(public_ref: str, email: str) -> dict:
    """The booking, only if the verified e-mail owns it. A wrong reference and someone else's booking give the same answer."""
    row = await repo.get_pool().fetchrow(f"{_BOOKING_SELECT} WHERE b.public_ref = $1 AND lower(b.customer->>'email') = $2", public_ref.strip(), email)
    if row is None:
        raise PortalError(404, "We couldn't find that booking.")
    return dict(row)


# ---------------------------------------------------------------- one-time codes

async def send_code(reference: str, email: str) -> None:
    """Issues and e-mails a code when the reference and e-mail match a booking. Silent otherwise (the caller answers the same either way,
    so this cannot be used to find out which bookings exist). One code a minute per booking."""
    booking = await find_booking(reference, email)
    if booking is None:
        return
    pool = repo.get_pool()
    recent = await pool.fetchval("SELECT 1 FROM booking_access_codes WHERE booking_id = $1 AND email = $2 AND created_at > $3 LIMIT 1",
                                 booking["id"], email, _now() - timedelta(seconds=60))
    if recent:
        return
    code = f"{secrets.randbelow(1_000_000):06d}"
    await pool.execute("UPDATE booking_access_codes SET used_at = now() WHERE booking_id = $1 AND email = $2 AND used_at IS NULL", booking["id"], email)   # only the newest works
    await pool.execute("INSERT INTO booking_access_codes (email, booking_id, code_hash, expires_at) VALUES ($1, $2, $3, $4)",
                       email, booking["id"], _hash_code(email, booking["id"], code), _now() + timedelta(minutes=CODE_MINUTES))
    try:
        await notifications.send_booking_code(email, code, CODE_MINUTES, booking)
    except Exception:  # noqa: BLE001 - never reveal, never crash
        logger.exception("could not send a booking access code for %s", booking.get("public_ref"))


async def verify_code(reference: str, email: str, code: str) -> bool:
    """True only for the newest unused, unexpired code of this booking, within the attempt limit. Every wrong try is counted."""
    booking = await find_booking(reference, email)
    if booking is None:
        return False
    pool = repo.get_pool()
    row = await pool.fetchrow(
        "SELECT id, code_hash, attempts FROM booking_access_codes WHERE booking_id = $1 AND email = $2 AND used_at IS NULL AND expires_at > now() "
        "ORDER BY id DESC LIMIT 1", booking["id"], email)
    if row is None or row["attempts"] >= MAX_CODE_ATTEMPTS:
        return False
    bumped = await pool.fetchval("UPDATE booking_access_codes SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2 RETURNING attempts", row["id"], MAX_CODE_ATTEMPTS)
    if bumped is None:
        return False
    if not hmac.compare_digest(row["code_hash"], _hash_code(email, booking["id"], (code or "").strip())):
        return False
    used = await pool.fetchval("UPDATE booking_access_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING 1", row["id"])
    return bool(used)


# ---------------------------------------------------------------- what the customer sees

_STATUS_FILTERS = ("all", "upcoming", "completed", "cancelled", "refund_processing", "refund_completed")


def _trip_date(booking: dict) -> str | None:
    d = booking.get("details") or {}
    return d.get("return_date") or d.get("departure_date") or d.get("check_out") or d.get("check_in")


def _status(b: dict) -> str:
    if b["supplier_status"] == "cancelled" or b["refund_status"] == "refunded":
        return "cancelled"
    if b["refund_status"] in ("requested", "under_review", "approved", "processing"):
        return "refund_processing"
    if b["payment_status"] != "succeeded":
        return "awaiting_payment"
    date = _trip_date(b)
    try:
        if date and datetime.fromisoformat(str(date)[:10]).date() < _now().date():
            return "completed"
    except ValueError:
        pass
    return "upcoming"


def _out(b: dict) -> dict:
    d = b.get("details") or {}
    return {
        "reference": b["public_ref"], "product": b["product"], "status": _status(b), "payment_status": b["payment_status"],
        "supplier_status": b["supplier_status"], "refund_status": b["refund_status"], "currency": b["currency"], "total_minor": int(b["total_minor"]),
        "paid_minor": int(b["paid_minor"] or 0), "refunded_minor": int(b["refunded_minor"] or 0), "booked_at": b["created_at"].isoformat(),
        "title": d.get("description") or d.get("hotel_name") or "Your booking", "origin": d.get("origin"), "destination": d.get("destination"),
        "departure_date": d.get("departure_date"), "return_date": d.get("return_date"), "hotel_name": d.get("hotel_name"), "city": d.get("city"),
        "check_in": d.get("check_in"), "check_out": d.get("check_out"), "travellers": d.get("passengers") or d.get("adults"),
        "brand": {"name": b["agency_name"], "is_main_site": bool(b.get("is_platform_owned"))},
    }


async def list_bookings(email: str, status: str = "all") -> list[dict]:
    rows = await repo.get_pool().fetch(f"{_BOOKING_SELECT} WHERE lower(b.customer->>'email') = $1 AND b.payment_status IN ('succeeded', 'processing') ORDER BY b.created_at DESC LIMIT 200", email)
    items = [_out(dict(r)) for r in rows]
    if status == "all" or status not in _STATUS_FILTERS:
        return items
    if status == "refund_completed":
        return [i for i in items if i["refund_status"] in ("refunded", "partially_refunded")]
    return [i for i in items if i["status"] == status]


async def booking_detail(public_ref: str, email: str) -> dict:
    b = await owned_booking(public_ref, email)
    out = _out(b)
    breakdown = {
        "supplier_minor": int(b["supplier_minor"]), "agency_markup_minor": int(b["agency_commission_minor"] or 0) if _is_v5(b) else 0,
        "platform_fee_minor": int(b["platform_commission_minor"] or 0) if _is_v5(b) else 0, "tax_minor": int(b["tax_minor"] or 0),
        "payment_fee_minor": int(b["payment_fee_minor"] or 0), "total_minor": int(b["total_minor"]),
    }
    out["breakdown"] = breakdown
    out["refunds"] = [
        {"status": r["status"], "requested_minor": int(r["requested_cents"]), "approved_minor": int(r["approved_cents"]) if r.get("approved_cents") is not None else None,
         "created_at": r["created_at"].isoformat()}
        for r in await finance_repo.list_refunds_for_transaction(b["payment_reference"])]
    out["actions"] = await available_actions(b)
    out["support"] = {"email": b.get("agency_contact_email"), "phone": b.get("agency_contact_phone")}
    return out


def _is_v5(b: dict) -> bool:
    try:
        return int(b["calc_version"]) >= 5
    except (TypeError, ValueError):
        return False


async def _flight_order(b: dict) -> dict | None:
    row = await repo.get_pool().fetchrow("SELECT id, duffel_order_id, status FROM flight_order_requests WHERE payment_reference = $1", b["payment_reference"])
    return dict(row) if row else None


async def available_actions(b: dict) -> list[dict]:
    """What the customer can do now. A flight with a live airline order can be cancelled by the customer; everything else that is paid and not
    already closed can be asked for ('request'), with the reason it is not instant. Nothing is offered for a closed or unpaid booking."""
    if b["payment_status"] != "succeeded" or _status(b) in ("cancelled", "completed", "refund_processing"):
        return []
    if b["product"] == "flight":
        order = await _flight_order(b)
        if order and order["status"] == "booked" and order["duffel_order_id"]:
            return [{"action": "cancel", "mode": "instant", "label": "Cancel this flight"}]
        return [{"action": "cancel", "mode": "request", "label": "Ask us to cancel", "reason": "This booking cannot be cancelled automatically, so our team will handle it."}]
    return [{"action": "cancel", "mode": "request", "label": "Request cancellation", "reason": "Hotel cancellations are confirmed with the hotel by our team."}]


# ---------------------------------------------------------------- cancelling a flight

async def quote_flight_cancellation(public_ref: str, email: str) -> dict:
    """Asks the airline what it would refund for cancelling (a preview: nothing is cancelled) and shows exactly what comes back."""
    b = await owned_booking(public_ref, email)
    if b["product"] != "flight":
        raise PortalError(409, "Only flights can be cancelled instantly.")
    if await finance_repo.open_refund_exists(b["payment_reference"]):
        raise PortalError(409, "A cancellation or refund is already in progress for this booking.")
    actions = await available_actions(b)
    if not actions or actions[0]["mode"] != "instant":
        raise PortalError(409, "This booking cannot be cancelled automatically. Please use the request option.")
    order = await _flight_order(b)
    try:
        live = await flights_tool.get_order(order["duffel_order_id"])
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        logger.warning("could not read the Duffel order for %s", public_ref, exc_info=True)
        raise PortalError(502, "We couldn't check this booking with the airline right now. Please try again in a moment.") from e
    if live["cancelled"]:
        raise PortalError(409, "The airline shows this booking as already cancelled. Our team will confirm your refund.")
    if live["available_actions"] is not None and "cancel" not in live["available_actions"]:
        raise PortalError(409, "The airline does not allow this ticket to be cancelled online. Please ask our team to help.")
    try:
        quote = await flights_tool.quote_order_cancellation(order["duffel_order_id"])
    except httpx.HTTPStatusError as e:
        logger.info("Duffel refused a cancellation quote for %s: %s", public_ref, e.response.status_code)
        raise PortalError(409, "The airline will not cancel this ticket online. Please ask our team to help.") from e
    except httpx.RequestError as e:
        raise PortalError(502, "We couldn't reach the airline right now. Please try again in a moment.") from e
    if (quote.get("refund_currency") or "").upper() != b["currency"].upper() or quote.get("refund_amount") is None:
        raise PortalError(409, "The airline's refund is in a different currency, so our team needs to confirm it. Please use the request option.")
    breakdown = pricing.cancellation_breakdown(
        currency=b["currency"], supplier_minor=int(b["supplier_minor"]), supplier_refund_minor=pricing.to_minor(quote["refund_amount"], b["currency"]),
        agency_commission_minor=int(b["agency_commission_minor"] or 0), platform_commission_minor=int(b["platform_commission_minor"] or 0),
        tax_minor=int(b["tax_minor"] or 0), payment_fee_minor=int(b["payment_fee_minor"] or 0), paid_minor=int(b["paid_minor"] or b["total_minor"]), calc_version=b["calc_version"])
    expires = _now() + timedelta(minutes=QUOTE_MINUTES)
    try:
        airline_expiry = datetime.fromisoformat(str(quote["expires_at"]).replace("Z", "+00:00"))
        expires = min(expires, airline_expiry if airline_expiry.tzinfo else airline_expiry.replace(tzinfo=timezone.utc))
    except (TypeError, ValueError):
        pass
    token = secrets.token_urlsafe(24)
    pool = repo.get_pool()
    await pool.execute("UPDATE customer_cancellation_quotes SET status = 'superseded' WHERE booking_id = $1 AND status = 'offered'", b["id"])
    await pool.execute(
        "INSERT INTO customer_cancellation_quotes (token, booking_id, supplier_cancellation_id, supplier_refund_minor, currency, breakdown, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        token, b["id"], quote["id"], breakdown.supplier_refund_minor, b["currency"], breakdown.as_dict(), expires)
    return {
        "quote_token": token, "expires_at": expires.isoformat(), "breakdown": breakdown.as_dict(),
        "conditions": {"refund_before_departure": live.get("refund_before_departure")},
        "notes": ["The platform fee is not refundable." if breakdown.platform_fee_retained_minor else None,
                  "The airline keeps its own cancellation penalty." if breakdown.supplier_penalty_minor else None],
    }


async def confirm_flight_cancellation(public_ref: str, email: str, quote_token: str) -> dict:
    """Cancels with the airline and refunds the customer, for the exact quote they were shown. Safe to call twice: the second call reports the
    first one's state. Never cancels with the airline twice and never refunds twice (the refund pipeline's own guards apply)."""
    b = await owned_booking(public_ref, email)
    pool = repo.get_pool()
    row = await pool.fetchrow("SELECT * FROM customer_cancellation_quotes WHERE token = $1 AND booking_id = $2", quote_token, b["id"])
    if row is None:
        raise PortalError(404, "That cancellation quote was not found. Please start again.")
    quote = dict(row)
    if quote["status"] == "accepted" and quote["refund_request_id"]:
        return await _state(quote["refund_request_id"], quote)                    # idempotent: the same confirmation again
    if quote["status"] != "offered" or quote["expires_at"] <= _now():
        raise PortalError(409, "That quote is no longer valid. Please get a new cancellation quote.")
    claimed = await pool.fetchrow("UPDATE customer_cancellation_quotes SET status = 'accepted', accepted_at = now() WHERE id = $1 AND status = 'offered' AND expires_at > now() RETURNING id", quote["id"])
    if claimed is None:
        raise PortalError(409, "That quote is no longer valid. Please get a new cancellation quote.")
    breakdown = quote["breakdown"] if isinstance(quote["breakdown"], dict) else {}
    customer_refund = int(breakdown.get("customer_refund_minor") or 0)
    if customer_refund <= 0:
        await pool.execute("UPDATE customer_cancellation_quotes SET status = 'failed' WHERE id = $1", quote["id"])
        raise PortalError(409, "The airline would not refund anything for this ticket, so cancelling would only lose it. Please talk to our team if you still want to cancel.")
    ctx = await finance_repo.payment_context(b["payment_reference"])
    if ctx is None:
        await pool.execute("UPDATE customer_cancellation_quotes SET status = 'failed' WHERE id = $1", quote["id"])
        raise PortalError(409, "We couldn't find the payment for this booking. Please contact support.")
    try:
        refund = await booking_refunds.open_self_service_request(ctx, transaction_id=b["payment_reference"], amount_cents=customer_refund, requester_email=email)
    except booking_refunds.RefundError as e:
        await pool.execute("UPDATE customer_cancellation_quotes SET status = 'failed' WHERE id = $1", quote["id"])
        raise PortalError(e.status_code, e.message) from e
    await pool.execute("UPDATE customer_cancellation_quotes SET refund_request_id = $2 WHERE id = $1", quote["id"], refund["id"])
    refund = await booking_refunds.run_self_service_cancellation(
        refund, supplier_cancellation_id=quote["supplier_cancellation_id"], supplier_refund_minor=int(quote["supplier_refund_minor"]),
        approved_cents=customer_refund, order_id=(await _flight_order(b))["duffel_order_id"])
    return await _state(refund["id"], quote)


async def _state(refund_id: int, quote: dict) -> dict:
    refund = await finance_repo.get_refund_any(refund_id) or {}
    status = refund.get("status")
    message = {
        "succeeded": "Your flight is cancelled and your refund has been sent to your original payment method.",
        "processing": "Your flight is cancelled. Your refund is being processed by the payment provider.",
        "approved": "Your flight is cancelled. Your refund is being prepared.",
        "failed": "Your flight is cancelled, but the refund did not go through yet. Our team has been told and will complete it; you do not need to do anything.",
        "under_review": "We are confirming the cancellation with the airline. You will get an email as soon as it is confirmed.",
        "rejected": "The airline did not confirm the cancellation, so nothing was cancelled and you have not been charged anything.",
    }.get(status, "Your cancellation is being handled.")
    return {"status": status, "message": message, "breakdown": quote.get("breakdown"), "refund_reference": refund.get("public_ref")}


# ---------------------------------------------------------------- a request a person handles (hotels, unsupported tickets)

async def request_manual_cancellation(public_ref: str, email: str, reason: str) -> dict:
    b = await owned_booking(public_ref, email)
    actions = await available_actions(b)
    if not actions:
        raise PortalError(409, "This booking can't be cancelled any more.")
    ctx = await finance_repo.payment_context(b["payment_reference"])
    if ctx is None:
        raise PortalError(409, "We couldn't find the payment for this booking. Please contact support.")
    kind = "Hotel" if b["product"] == "hotel" else "Flight (not cancellable online)"
    try:
        refund = await booking_refunds.open_self_service_request(
            ctx, transaction_id=b["payment_reference"], amount_cents=None, requester_email=email, manual_supplier=True,
            reason=f"[{kind} cancellation request] {reason.strip()[:800] or 'The customer asked to cancel this booking.'}")
    except booking_refunds.RefundError as e:
        raise PortalError(e.status_code, e.message) from e
    return {"status": refund["status"], "reference": refund.get("public_ref"),
            "message": "We have your request. Our team will confirm the cancellation terms with the supplier and email you what you will get back."}
