"""Travel payment providers and the service that uses them. See docs/TRAVEL_PAYMENT_ARCHITECTURE.md.

`get_provider()` returns the configured adapter or raises TravelPaymentsUnavailable. Nothing outside this package (and the
provider-specific webhook routers) should import a payment provider's SDK for a traveller's money."""
from app.config import settings
from app.platform.travel_payments.base import (  # noqa: F401  (re-exported)
    CheckoutSession, ProviderError, ProviderPayment, ProviderRefund, TravelPaymentProvider, TravelPaymentsUnavailable,
)

_override: TravelPaymentProvider | None = None


def set_provider_for_tests(provider: TravelPaymentProvider | None) -> None:
    """Tests install a controllable provider here; None restores the configured one."""
    global _override
    _override = provider


def get_provider(name: str | None = None) -> TravelPaymentProvider:
    """The configured provider, or (for an existing payment) the one that collected it: a refund must go back through the same
    provider even if the configured one changed since."""
    if _override is not None:
        return _override
    name = name or settings.travel_payment_provider
    if name == "sandbox":
        from app.platform.travel_payments.sandbox import SandboxProvider

        return SandboxProvider()
    if name == "stripe":
        from app.platform.travel_payments.stripe_provider import StripeProvider

        provider = StripeProvider()
        if not provider.is_configured():
            raise TravelPaymentsUnavailable("The travel payment provider is not configured.")
        return provider
    raise TravelPaymentsUnavailable("Online payment for flights and hotels is not enabled yet.")


def can_execute(name: str | None) -> bool:
    """False for a payment collected by something the platform can no longer drive (legacy Paddle travel payments). Such a refund
    can never succeed by retrying, so callers send it to a person instead of looping."""
    return _override is not None or (name or settings.travel_payment_provider) in ("sandbox", "stripe")


def provider_name() -> str | None:
    """The active provider's name, or None when travel checkout is disabled (never raises)."""
    try:
        return get_provider().name
    except TravelPaymentsUnavailable:
        return None
