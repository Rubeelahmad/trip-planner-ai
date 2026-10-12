"""Stripe Checkout for agency plan/credit-pack purchases.

Only active once `settings.stripe_enabled` (STRIPE_SECRET_KEY is set —
free TEST key at https://dashboard.stripe.com/test/apikeys). Every call
site in the routers checks that flag first and falls back to the original
"checkout creates a pending invoice, the platform team marks it paid" flow
when Stripe isn't configured — nothing here is required to run the rest of
the app. STRIPE_WEBHOOK_SECRET is a separate, optional flag
(`settings.stripe_webhooks_enabled`) — see its docstring in config.py for
why the core payment flow doesn't depend on it.

Idempotency / resumability (the actual hard part of "don't lose a payment
if the connection drops mid-checkout"):

- Stripe's own hosted Checkout page is what the buyer is actually
  interacting with once redirected there — a dropped connection to *our*
  server after that point doesn't affect Stripe's side at all. Stripe
  completes (or doesn't) independently and tells us via a webhook.
- `create_checkout_session` reuses an invoice's existing *open* Session
  instead of creating a new one if called again before payment completes
  (a double-click, the agency navigating back and retrying) — Stripe
  Sessions aren't naturally idempotent to *retrieve* by our own key, so
  this checks the one we already stored on the invoice.
- The webhook handler (routers/stripe_webhook.py) and `sync_invoice_status`
  (used right after the success redirect, in case the webhook hasn't
  arrived yet) both funnel through `repo.mark_invoice_paid_via_stripe`,
  which is transactionally idempotent per Stripe event id — see its
  docstring.
"""
import asyncio
import logging

import stripe

from app.config import settings
from app.platform import notifications, repo

logger = logging.getLogger("trip_planner.platform.stripe_gateway")

_configured = False


def _ensure_configured() -> None:
    global _configured
    if not _configured:
        stripe.api_key = settings.stripe_secret_key
        _configured = True


class StripeGatewayError(Exception):
    """Wraps a stripe.StripeError for callers that don't want to import
    the stripe package themselves."""


async def create_checkout_session(invoice: dict, *, agency: dict) -> str:
    """Returns a hosted Stripe Checkout URL for a pending invoice, storing
    the session id on it. Reuses an existing still-open session for the
    same invoice rather than creating a duplicate."""
    _ensure_configured()

    existing_id = invoice.get("stripe_checkout_session_id")
    if existing_id:
        try:
            session = await asyncio.to_thread(stripe.checkout.Session.retrieve, existing_id)
            if session.status == "open":
                return session.url
        except stripe.error.StripeError:
            logger.info("could not retrieve existing Stripe session %s; creating a new one", existing_id)

    base = settings.frontend_base_url.rstrip("/")
    success_url = f"{base}/agency/billing?stripe=success&invoice={invoice['id']}&session_id={{CHECKOUT_SESSION_ID}}"
    cancel_url = f"{base}/agency/billing?stripe=cancelled&invoice={invoice['id']}"

    try:
        session = await asyncio.to_thread(
            stripe.checkout.Session.create,
            mode="payment",
            payment_method_types=["card"],
            line_items=[
                {
                    "price_data": {
                        "currency": invoice["currency"].lower(),
                        "product_data": {"name": invoice["description"][:250]},
                        "unit_amount": invoice["amount_cents"],
                    },
                    "quantity": 1,
                }
            ],
            success_url=success_url,
            cancel_url=cancel_url,
            client_reference_id=str(invoice["id"]),
            metadata={"invoice_id": str(invoice["id"]), "agency_id": str(agency["id"])},
            customer_email=(agency.get("contact_email") or None),
        )
    except stripe.error.StripeError as e:
        raise StripeGatewayError(f"Could not start checkout with Stripe: {e.user_message or e}") from e

    await repo.set_invoice_stripe_session(invoice["id"], session.id)
    return session.url


async def create_lead_booking_checkout_session(
    lead: dict, agency: dict, *, amount_cents: int, currency: str, description: str,
    success_url: str | None = None, cancel_url: str | None = None,
) -> tuple[str, str]:
    """Returns (session_id, hosted Checkout URL) for a traveler to pay for
    their trip directly — the WhatsApp "Book Now" flow (see
    routers/whatsapp.py) and the public flights/hotels "Book now" flow
    (see routers/public.py) both call this. Unlike create_checkout_session
    (agency billing), the money here lands in the platform's own Stripe
    account and the metadata key is booking_lead_id, not invoice_id — the
    webhook branches on which one is present (see routers/stripe_webhook.py).
    The session_id matters beyond this call for the flights flow
    specifically: public.py stores it on flight_order_requests before
    redirecting, so the webhook can find the right real-Duffel-order-to-
    create once payment clears.

    success_url/cancel_url default to the WhatsApp flow's plain redirect
    back to the agency's planner homepage; the public search pages pass
    their own so the traveler lands back on the specific flight/hotel
    detail page with a booking confirmation, not just the homepage."""
    _ensure_configured()

    base = settings.frontend_base_url.rstrip("/")
    success_url = success_url or f"{base}/?agency={agency['public_key']}&booked=1"
    cancel_url = cancel_url or f"{base}/?agency={agency['public_key']}&booked=0"

    try:
        session = await asyncio.to_thread(
            stripe.checkout.Session.create,
            mode="payment",
            payment_method_types=["card"],
            line_items=[
                {
                    "price_data": {
                        "currency": currency.lower(),
                        "product_data": {"name": description[:250]},
                        "unit_amount": amount_cents,
                    },
                    "quantity": 1,
                }
            ],
            success_url=success_url,
            cancel_url=cancel_url,
            client_reference_id=f"lead:{lead['id']}",
            metadata={"booking_lead_id": str(lead["id"]), "agency_id": str(agency["id"])},
            customer_email=(lead.get("email") or None),
        )
    except stripe.error.StripeError as e:
        raise StripeGatewayError(f"Could not start checkout with Stripe: {e.user_message or e}") from e

    await repo.set_lead_stripe_checkout_session(lead["id"], session.id)
    return session.id, session.url


async def sync_invoice_status(invoice: dict) -> dict | None:
    """Called when the agency's browser returns from Stripe (the success
    redirect) — proactively checks the Session's actual payment status and
    applies it immediately, rather than making the dashboard show "pending"
    until the webhook happens to arrive first. Safe to call any number of
    times: funnels through the same idempotent mark-paid path the webhook
    uses. Returns the updated invoice, or None if nothing changed."""
    if not invoice.get("stripe_checkout_session_id"):
        return None
    _ensure_configured()
    try:
        session = await asyncio.to_thread(stripe.checkout.Session.retrieve, invoice["stripe_checkout_session_id"])
    except stripe.error.StripeError:
        logger.warning("Stripe session lookup failed during status sync for invoice %s", invoice["id"], exc_info=True)
        return None
    if session.payment_status != "paid":
        return None
    paid_invoice = await repo.mark_invoice_paid_via_stripe(
        invoice["id"],
        event_id=f"sync:{session.id}",
        event_type="checkout.session.sync",
        payment_intent_id=session.payment_intent,
    )
    if paid_invoice:
        try:
            agency = await repo.get_agency(paid_invoice["agency_id"])
            if agency:
                await notifications.notify_invoice_paid(paid_invoice, agency)
        except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not fail this sync
            logger.exception("invoice-paid email failed for invoice_id=%s", invoice["id"])
    return paid_invoice


async def refund_payment(payment_intent_id: str, amount_cents: int) -> str:
    """Refunds `amount_cents` of a captured PaymentIntent — almost always
    less than the original charge, since the refund policy (see
    app/platform/refunds.py) prorates to unused credits, not a flat full
    refund. Returns Stripe's refund id."""
    _ensure_configured()
    try:
        refund = await asyncio.to_thread(stripe.Refund.create, payment_intent=payment_intent_id, amount=amount_cents)
    except stripe.error.StripeError as e:
        raise StripeGatewayError(f"Could not refund via Stripe: {e.user_message or e}") from e
    return refund.id


async def get_refund_status(refund_id: str) -> str:
    """'pending' | 'succeeded' | 'failed' | 'canceled' — used by
    refunds.sync_refund_request to confirm a refund actually completed
    before our own system claws back credits/reverts the invoice (see
    refunds.py's module docstring for why that's a separate step from
    creating the refund)."""
    _ensure_configured()
    try:
        refund = await asyncio.to_thread(stripe.Refund.retrieve, refund_id)
    except stripe.error.StripeError as e:
        raise StripeGatewayError(f"Could not check refund status: {e.user_message or e}") from e
    return refund.status


async def get_original_charge_fee_cents(payment_intent_id: str) -> int | None:
    """Stripe's own non-refundable processing fee on the ORIGINAL charge —
    unlike Paddle (which prorates its retained fee to the refunded
    fraction), Stripe keeps its entire original fee regardless of refund
    size, full or partial (confirmed Stripe policy: refunded payments
    never get their processing fee back). So this is what Stripe actually
    keeps for ANY refund on this payment intent, not just this one — used
    by refunds.sync_refund_request purely to reconcile/display Paddle's-
    equivalent `retained_fee_cents` figure, not to change what's refunded."""
    _ensure_configured()
    try:
        intent = await asyncio.to_thread(
            stripe.PaymentIntent.retrieve, payment_intent_id, expand=["latest_charge.balance_transaction"]
        )
    except stripe.error.StripeError as e:
        raise StripeGatewayError(f"Could not look up the original charge's fee: {e.user_message or e}") from e
    charge = intent.get("latest_charge")
    balance_transaction = charge.get("balance_transaction") if charge else None
    if not balance_transaction:
        return None
    return balance_transaction["fee"]


def construct_webhook_event(payload: bytes, signature_header: str) -> stripe.Event:
    """Verifies the webhook's Stripe-Signature and returns the parsed
    event. Raises stripe.error.SignatureVerificationError on a bad/forged
    signature — the router turns that into a 400 without processing
    anything, since an unverified webhook body must never be trusted."""
    _ensure_configured()
    return stripe.Webhook.construct_event(payload, signature_header, settings.stripe_webhook_secret)
