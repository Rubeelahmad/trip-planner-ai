"""What the rest of the platform calls to take and check a traveller's payment (never a provider SDK directly)."""
import logging

from app.platform import repo
from app.platform.travel_payments import CheckoutSession, ProviderError, TravelPaymentsUnavailable, get_provider

logger = logging.getLogger("trip_planner.platform.travel_payments")


async def start_checkout(lead: dict, agency: dict, *, amount_minor: int, currency: str, description: str,
                         success_url: str | None = None, cancel_url: str | None = None) -> tuple[str, CheckoutSession]:
    """Creates the provider payment and links it to the lead. Returns (provider name, session). Raises TravelPaymentsUnavailable
    when no provider is enabled or the provider refuses to start one."""
    provider = get_provider()
    try:
        session = await provider.create_checkout(lead=lead, agency=agency, amount_minor=amount_minor, currency=currency,
                                                 description=description, success_url=success_url, cancel_url=cancel_url)
    except ProviderError as e:
        raise TravelPaymentsUnavailable(str(e)) from e
    await repo.set_lead_payment_reference(lead["id"], session.reference)
    return provider.name, session


async def sync_payment(reference: str) -> None:
    """If the provider says this payment was collected, applies it (idempotently: the same call the provider's webhook makes).
    Does nothing, and is not an error, while the payment is still open. Safe to call any number of times."""
    from app.platform.booking_payments import apply_lead_booking_payment

    provider = get_provider()
    payment = await provider.get_payment(reference)
    if payment is None or payment.status != "paid":
        return
    if payment.amount_minor is None or not payment.currency:
        logger.error("payment %s is paid but the provider reported no amount or currency", reference)
        return
    await apply_lead_booking_payment(gateway=provider.name, reference=reference, amount_cents=payment.amount_minor, currency=payment.currency)
