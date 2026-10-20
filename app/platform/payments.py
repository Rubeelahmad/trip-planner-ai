"""The one place a customer payment is created.

Paddle is the platform's only payment gateway for now. Stripe stays in the
codebase, dormant, behind ALLOW_STRIPE (off by default) — if Paddle ever
declines the business model, turning that one switch on and setting
BOOKING_PAYMENT_GATEWAY=stripe is the whole migration. Until then nothing
here, and nothing that calls this, can create a Stripe checkout.
"""
from app.config import settings
from app.platform import paddle_gateway, storage


class PaymentsUnavailable(Exception):
    """Paddle isn't configured (or can't be reached) so no payment can be
    started. Callers hand the customer to a person instead of improvising."""


def public_web_base() -> str | None:
    """The website's public origin for links sent to customers, or None when
    it is only reachable on this machine (localhost)."""
    base = (settings.public_web_base_url or settings.frontend_base_url or "").rstrip("/")
    return base if storage.is_publicly_reachable(base) else None


def payment_link(hosted_url: str | None, transaction_id: str, agency_key: str) -> str | None:
    """The link to send a customer for a Paddle transaction. Paddle's own
    hosted link is used only if it is reachable from outside (its default can
    point at localhost:3000 in development, which opens the customer's own
    phone); otherwise our public /pay page, which opens Paddle's checkout
    overlay. None when neither can be reached from a customer's phone."""
    if hosted_url and storage.is_publicly_reachable(hosted_url):
        return hosted_url
    base = public_web_base()
    return f"{base}/pay?txn={transaction_id}&agency={agency_key}" if base else None


async def create_booking_payment(
    lead: dict, agency: dict, *, amount_cents: int, currency: str, description: str,
) -> tuple[str, str, str | None]:
    """Starts a Paddle transaction. Returns (gateway, transaction id, link for
    the customer or None if no publicly reachable link exists)."""
    if not settings.paddle_enabled:
        raise PaymentsUnavailable("Online payment isn't set up yet.")
    try:
        transaction_id, hosted = await paddle_gateway.create_lead_booking_transaction(
            lead, agency, amount_cents=amount_cents, currency=currency, description=description,
        )
    except paddle_gateway.PaddleGatewayError as e:
        raise PaymentsUnavailable(str(e)) from e
    return "paddle", transaction_id, payment_link(hosted, transaction_id, agency["public_key"])
