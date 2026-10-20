"""The single authoritative server-side pricing service for a real
flight booking. The browser is never the source of truth for a booking
total — every quote here is built from a server-revalidated provider
price (see routers/public.py's _revalidate_flight_offer), never a
client-submitted figure.

Three distinct financial concepts, modeled separately rather than
combined into one ambiguous "commission" field, per the product's
business rules:

- provider_base: the real Duffel/airline price — the ONLY amount
  actually owed to the provider. flights.create_order's own `payments`
  (and pay_for_held_order's payment) always reference this, never the
  marked-up customer-facing amount.
- agency_markup: the agency's own customer-facing margin, a percentage
  of provider_base (agencies.booking_markup_bps, clamped to
  [booking_markup_min_bps, booking_markup_max_bps] regardless of what's
  stored — a modified/stale value can never push a booking outside the
  platform-wide range).
- platform_fee: the platform's own cut, settings.booking_platform_fee_bps
  of provider_base — explicitly NOT a percentage of the customer-facing
  total, and NOT a percentage of the agency's markup. This is a
  documented, explicit choice (the repo didn't establish an existing
  rule for this) rather than an assumption: provider price is the one
  amount that's unambiguous and doesn't move if the agency later changes
  its own markup percentage.

customer_facing = provider_base + agency_markup. The platform fee is a
share OF that markup revenue (effectively the agency's net on a booking
is agency_markup - platform_fee) — it is never added on top of what the
traveler is actually charged.
"""
from dataclasses import dataclass

from app.config import settings


@dataclass(frozen=True)
class BookingQuote:
    provider_base: float
    currency: str
    markup_bps: int
    platform_fee_bps: int
    agency_markup: float
    platform_fee: float
    customer_facing: float


def clamp_markup_bps(agency_markup_bps: int | None) -> int:
    """`agency_markup_bps` is whatever's stored on the agency row (or None
    if it hasn't configured one) — always clamped here, so a stale/
    tampered/misconfigured value can never put a real booking's markup
    outside the platform-wide permitted range."""
    bps = agency_markup_bps if agency_markup_bps is not None else settings.booking_markup_default_bps
    return max(settings.booking_markup_min_bps, min(settings.booking_markup_max_bps, bps))


def quote_booking(
    *, provider_base: float, currency: str, agency_markup_bps: int | None, platform_owned: bool = False,
    platform_fee_bps_override: int | None = None,
) -> BookingQuote:
    """`provider_base` must be a server-revalidated Duffel/offer price —
    never a client-submitted total_amount. Rounds every money figure to
    cents (2dp) using ordinary rounding, consistent with how the rest of
    this codebase already formats prices (no integer-minor-unit
    arithmetic elsewhere to stay consistent with), applied to a single
    provider_base figure rather than per-line-item to avoid compounding
    rounding error."""
    markup_bps = clamp_markup_bps(agency_markup_bps)
    agency_markup = round(provider_base * markup_bps / 10_000, 2)
    # The platform's own agency IS the platform: it owes itself no platform fee, so its whole markup is
    # simply the platform's revenue and nothing is double counted between "agency" and "platform".
    # A plan can set its own platform fee (tiered by plan); otherwise the global default applies.
    fee_bps = 0 if platform_owned else (settings.booking_platform_fee_bps if platform_fee_bps_override is None else platform_fee_bps_override)
    platform_fee = round(provider_base * fee_bps / 10_000, 2)
    customer_facing = round(provider_base + agency_markup, 2)
    return BookingQuote(
        provider_base=round(provider_base, 2), currency=currency.upper(), markup_bps=markup_bps,
        platform_fee_bps=fee_bps, agency_markup=agency_markup,
        platform_fee=platform_fee, customer_facing=customer_facing,
    )
