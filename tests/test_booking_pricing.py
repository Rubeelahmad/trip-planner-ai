"""Unit tests for the authoritative server-side booking pricing service
(app/platform/booking_pricing.py) — provider price, agency markup and
platform fee are modeled as three separate figures, never combined, and
the agency markup is always clamped to the platform-wide range
regardless of what's stored on the agency row."""
from app.config import settings
from app.platform.booking_pricing import clamp_markup_bps, quote_booking


def test_quote_uses_agency_markup_within_range():
    quote = quote_booking(provider_base=1000.0, currency="usd", agency_markup_bps=500)
    assert quote.currency == "USD"
    assert quote.markup_bps == 500
    assert quote.agency_markup == 50.0
    assert quote.platform_fee_bps == settings.booking_platform_fee_bps
    assert quote.platform_fee == 10.0  # 1% of provider_base, not of the customer-facing total
    assert quote.customer_facing == 1050.0


def test_quote_falls_back_to_default_markup_when_agency_has_none():
    quote = quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=None)
    assert quote.markup_bps == settings.booking_markup_default_bps


def test_quote_clamps_markup_above_the_max():
    quote = quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=5000)  # 50%, way over the 10% ceiling
    assert quote.markup_bps == settings.booking_markup_max_bps
    assert quote.agency_markup == 100.0


def test_quote_clamps_markup_below_the_min():
    quote = quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=0)
    assert quote.markup_bps == settings.booking_markup_min_bps
    assert quote.agency_markup == 30.0


def test_clamp_markup_bps_matches_quote_booking():
    assert clamp_markup_bps(None) == settings.booking_markup_default_bps
    assert clamp_markup_bps(50) == settings.booking_markup_min_bps
    assert clamp_markup_bps(9999) == settings.booking_markup_max_bps
    assert clamp_markup_bps(700) == 700


def test_platform_fee_is_never_a_share_of_the_customer_facing_total():
    """Regression guard: the platform fee's base must stay provider_base
    even as the agency markup varies — otherwise changing one agency's
    markup would silently change the platform's own revenue formula."""
    low_markup = quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=300)
    high_markup = quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=1000)
    assert low_markup.platform_fee == high_markup.platform_fee == 10.0


def test_quote_rounds_to_cents():
    quote = quote_booking(provider_base=333.333, currency="USD", agency_markup_bps=333)
    assert quote.provider_base == 333.33
    assert round(quote.agency_markup, 2) == quote.agency_markup
    assert round(quote.customer_facing, 2) == quote.customer_facing
