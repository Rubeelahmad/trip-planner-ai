"""Secure customer payment links.

The old link was `/pay?txn=<provider reference>&agency=<key>`: any holder of the reference could open the checkout, with
no expiry, no check that it was still payable and no protection against paying again. Now:

* a link is `/pay?t=<token>`: 256 bits of randomness, stored only as a hash, bound to one transaction and lead,
  expiring after `payment_link_ttl_minutes`, superseded when a newer link is issued, dead once the payment settles;
* the page asks the server what state the payment is in (`resolve`) and only opens the provider's checkout when the server
  says it can be paid. The server decides from its own records and from the payment provider's authoritative payment (see
  travel_payments), never from the browser or from a redirect;
* the old `txn=` form still resolves, through the same checks.
"""
import logging
from datetime import datetime, timedelta, timezone

from app.config import settings
from app.platform import finance_repo, repo, travel_payments
from app.platform.travel_payments import ProviderError, TravelPaymentsUnavailable, service as tp_service

logger = logging.getLogger("trip_planner.platform.payment_links")

# States shown to the customer. Only "ready" ever opens a checkout.
READY, PROCESSING, PAID, EXPIRED, FAILED, CANCELLED, INVALID, UNAVAILABLE = (
    "ready", "processing", "paid", "expired", "failed", "cancelled", "invalid", "unavailable")



def _outcome(ctx: dict) -> str:
    """What the booking looks like once paid: kept separate from the payment itself."""
    if ctx.get("order_status") == "failed":
        return "issue"
    if ctx.get("order_status") == "booked":
        return "confirmed"
    if ctx.get("source") == "hotel_booking":
        return "hotel"
    return "pending" if ctx.get("order_id") else "hotel"


def _paid_response(ctx: dict, transaction_id: str) -> dict:
    return {"state": PAID, "can_pay": False, "agency_name": ctx["agency_name"], "reference": transaction_id,
            "amount_cents": ctx.get("booking_value_cents"), "currency": ctx.get("booking_currency"),
            "booking_outcome": _outcome(ctx), "booking_reference": ctx.get("booking_reference")}


async def create_link(*, agency: dict, lead: dict, transaction_id: str, amount_cents: int | None, currency: str | None,
                      provider: str | None = None, checkout_url: str | None = None, success_url: str | None = None,
                      cancel_url: str | None = None) -> str:
    """A new link for a freshly created payment. Returns the raw token (the only time it exists in the clear)."""
    return await finance_repo.create_payment_link(
        agency_id=agency["id"], lead_id=lead["id"], transaction_id=transaction_id, amount_cents=amount_cents,
        currency=currency, ttl_minutes=settings.payment_link_ttl_minutes, provider=provider, checkout_url=checkout_url,
        success_url=success_url, cancel_url=cancel_url,
    )


async def resolve(*, token: str | None = None, transaction_id: str | None = None, agency_key: str | None = None) -> dict:
    """The one authority on whether a payment can be made. Returns a customer-safe dict: state, can_pay, amounts, and (only
    when can_pay) the transaction id the checkout needs. Never reveals other customers' data or provider details."""
    link = None
    if token:
        link = await finance_repo.get_payment_link(token)
        if link is None:
            return {"state": INVALID, "can_pay": False}
        transaction_id = link["payment_reference"]
    if not transaction_id:
        return {"state": INVALID, "can_pay": False}

    ctx = await finance_repo.payment_context(transaction_id)
    if ctx is None:
        return {"state": INVALID, "can_pay": False}
    # A legacy link states its agency; it must be the one that owns this payment (no reaching into another tenant's).
    if agency_key and agency_key != ctx["agency_key"]:
        return {"state": INVALID, "can_pay": False}
    if link is None:
        link = await finance_repo.latest_link_for_transaction(transaction_id)

    # 1. Already paid, as far as our own records know (webhook or earlier sync applied it).
    if ctx["lead_status"] == "booked" or ctx.get("order_status") in ("booked", "failed", "on_hold"):
        if link and link["status"] in ("active", "expired"):
            await finance_repo.set_link_status(link["id"], "paid")
        return _paid_response(ctx, transaction_id)

    # 2. A newer link replaced this one, or it was cancelled.
    if link and link["status"] in ("superseded", "cancelled"):
        return {"state": CANCELLED, "can_pay": False, "agency_name": ctx["agency_name"]}

    # 3. Ask the payment provider: the authority on whether money was collected.
    try:
        provider = travel_payments.get_provider()
        payment = await provider.get_payment(transaction_id)
    except (TravelPaymentsUnavailable, ProviderError):
        logger.warning("payment state check failed for a payment", exc_info=True)
        return {"state": UNAVAILABLE, "can_pay": False, "agency_name": ctx["agency_name"]}
    if payment is None:
        return {"state": INVALID, "can_pay": False}
    amount = payment.amount_minor if payment.amount_minor is not None else ctx.get("booking_value_cents")
    currency = payment.currency or ctx.get("booking_currency")
    base = {"agency_name": ctx["agency_name"], "amount_cents": amount, "currency": currency, "reference": transaction_id,
            "provider": provider.name}

    if payment.status == "paid":
        # Collected but not yet applied here (the webhook is late or missing): apply it now, idempotently.
        try:
            await tp_service.sync_payment(transaction_id)
        except Exception:  # noqa: BLE001
            logger.exception("could not apply a collected payment during link resolution")
        ctx = await finance_repo.payment_context(transaction_id) or ctx
        await finance_repo.mark_transaction_links(transaction_id, "paid")
        return {**_paid_response(ctx, transaction_id), "amount_cents": amount, "currency": currency}
    if payment.status == "cancelled":
        await finance_repo.mark_transaction_links(transaction_id, "cancelled")
        return {"state": CANCELLED, "can_pay": False, **base}
    if payment.status == "failed":
        return {"state": FAILED, "can_pay": False, **base}
    if payment.status == "processing":
        # A payment is being collected right now: do not open a second checkout; the customer checks again shortly.
        return {"state": PROCESSING, "can_pay": False, **base}

    # 4. Expiry. A link past its expiry cannot start a payment; the provider payment is cancelled best-effort.
    now = datetime.now(timezone.utc)
    expires_at = link["expires_at"] if link else _legacy_expiry(payment)
    if payment.status == "expired" or (expires_at is not None and now > expires_at):
        if link and link["status"] == "active":
            await finance_repo.set_link_status(link["id"], "expired")
            await provider.cancel_payment(transaction_id)
        return {"state": EXPIRED, "can_pay": False, **base}

    # 5. Payable. A previous attempt that failed leaves it payable (a retry is allowed once the provider confirms it did not collect).
    if link:
        await finance_repo.touch_link_opened(link["id"])
    return {"state": READY, "can_pay": True, "transaction_id": transaction_id, "previous_attempt_failed": payment.attempt_failed,
            "checkout_url": (link or {}).get("checkout_url"), "success_url": (link or {}).get("success_url"),
            "cancel_url": (link or {}).get("cancel_url"), "sandbox": provider.name == "sandbox",
            "expires_at": expires_at.isoformat() if expires_at else None, **base}


def _legacy_expiry(payment) -> datetime | None:
    """A link with no stored expiry (the old `txn=` form): the same lifetime, counted from when the payment was created."""
    created = payment.created_at
    return created + timedelta(minutes=settings.payment_link_ttl_minutes) if created else None


async def expire_old_links() -> int:
    """Housekeeping for the reconciler: expire links past their time and ask the provider to cancel their unpaid payments."""
    n = 0
    try:
        provider = travel_payments.get_provider()
    except TravelPaymentsUnavailable:
        provider = None
    for link in await finance_repo.expired_active_links():
        await finance_repo.set_link_status(link["id"], "expired")
        if provider is not None:
            try:
                await provider.cancel_payment(link["payment_reference"])
            except ProviderError:
                logger.warning("could not cancel an expired payment at the provider", exc_info=True)
        n += 1
    return n


_ = repo  # imported for callers that patch it in tests
