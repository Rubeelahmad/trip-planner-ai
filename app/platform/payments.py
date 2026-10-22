"""The one place a payment link for a traveller is created outside the website checkout (WhatsApp, agent-sent links).

Traveller payments go through the configured travel payment provider (see platform/travel_payments); Paddle is never used for
travel. A link is always our own secure, expiring `/pay?t=<token>` page, which asks the server whether the payment can be
made and then opens the provider's checkout (see payment_links.resolve)."""
from app.config import settings
from app.platform import payment_links, storage
from app.platform.travel_payments import TravelPaymentsUnavailable, service as tp_service


class PaymentsUnavailable(Exception):
    """No travel payment provider is enabled (or it cannot be reached) so no payment can be started. Callers hand the
    customer to a person instead of improvising."""


def public_web_base() -> str | None:
    """The website's public origin for links sent to customers, or None when
    it is only reachable on this machine (localhost)."""
    base = (settings.public_web_base_url or settings.frontend_base_url or "").rstrip("/")
    return base if storage.is_publicly_reachable(base) else None


async def create_booking_payment(
    lead: dict, agency: dict, *, amount_cents: int, currency: str, description: str,
) -> tuple[str, str, str | None]:
    """Starts a payment with the configured provider. Returns (provider, payment reference, link for the customer or None if
    no publicly reachable link exists)."""
    base = public_web_base()
    try:
        provider, session = await tp_service.start_checkout(
            lead, agency, amount_minor=amount_cents, currency=currency, description=description,
            success_url=f"{(base or settings.frontend_base_url).rstrip('/')}/?agency={agency['public_key']}&booked=1",
            cancel_url=f"{(base or settings.frontend_base_url).rstrip('/')}/?agency={agency['public_key']}&booked=0",
        )
    except TravelPaymentsUnavailable as e:
        raise PaymentsUnavailable(str(e)) from e
    if not base:
        return provider, session.reference, None
    token = await payment_links.create_link(
        agency=agency, lead=lead, transaction_id=session.reference, amount_cents=amount_cents, currency=currency, provider=provider,
        checkout_url=session.checkout_url, success_url=None, cancel_url=None,
    )
    slug = agency.get("slug")
    return provider, session.reference, f"{base}/pay?t={token}" + (f"&agy={slug}" if slug else "")      # the slug only brands the page; it grants nothing
