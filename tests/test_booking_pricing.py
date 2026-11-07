"""Unit tests for the server-side booking price (app/platform/pricing.py, wrapped by booking_pricing.quote_booking).

The supplier price, the agency commission, the platform commission, the tax and the payment fee are separate, itemised
figures in exact integer minor units; the total is the exact sum of its stored components. Rates outside the allowed range
never produce a price (they raise PricingError and checkout stops). The rates themselves come from the Super Admin's commission
policy (see test_commission_policy_db.py)."""
import pytest

from app.config import settings
from app.platform import pricing
from app.platform.booking_pricing import PricingError, quote_booking
from app.platform.pricing import build_breakdown, refundable_share, to_minor


def test_no_rate_adds_nothing_to_the_supplier_price():
    q = quote_booking(provider_base=1000.0, currency="usd", agency_markup_bps=None)
    assert q.currency == "USD"
    assert (q.markup_bps, q.platform_fee_bps) == (0, 0)
    assert q.agency_markup == q.platform_fee == q.tax == q.payment_fee == 0.0
    assert q.customer_facing == 1000.0


def test_the_default_policy_rates_make_a_three_percent_markup_not_six():
    """1.8 % for the agency and 1.2 % for the platform are the two halves of ONE 3 % markup."""
    q = quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=180, platform_fee_bps_override=120)
    assert (q.agency_markup, q.platform_fee) == (18.0, 12.0)
    assert q.customer_facing == 1030.0


def test_worked_example_from_the_spec():
    """1000 supplier + 3 % agency (30) + 1 % platform (10) + 5 % tax on the subtotal (52) + a fixed 20 fee = 1112."""
    b = build_breakdown(supplier_amount="1000.00", currency="USD", agency_bps=300, platform_bps=100,
                        tax_bps=500, fee_bps=0, fee_fixed_minor=2000)
    assert (b.agency_commission_minor, b.platform_commission_minor) == (3000, 1000)
    assert b.subtotal_minor == 104_000
    assert b.tax_minor == 5200
    assert b.payment_fee_minor == 2000
    assert b.total_minor == 111_200


def test_both_commissions_are_shares_of_the_base_not_of_each_other():
    low = build_breakdown(supplier_amount=1000, currency="USD", agency_bps=100, platform_bps=100)
    high = build_breakdown(supplier_amount=1000, currency="USD", agency_bps=300, platform_bps=100)
    assert low.platform_commission_minor == high.platform_commission_minor == 1000
    assert (low.agency_commission_minor, high.agency_commission_minor) == (1000, 3000)


def test_the_commission_base_can_exclude_the_suppliers_own_taxes():
    """A policy may commission only the base fare: 1000 total of which 200 is airline tax -> 3 % of 800."""
    total_base = build_breakdown(supplier_amount=1000, supplier_tax_amount=200, currency="USD", agency_bps=180, platform_bps=120)
    excl = build_breakdown(supplier_amount=1000, supplier_tax_amount=200, currency="USD", agency_bps=180, platform_bps=120, commission_base="supplier_base_excl_tax")
    assert total_base.commission_base_minor == 100_000 and total_base.agency_commission_minor + total_base.platform_commission_minor == 3000
    assert excl.commission_base_minor == 80_000 and excl.agency_commission_minor + excl.platform_commission_minor == 2400
    assert excl.total_minor == 100_000 + 2400                                              # the supplier's taxes are inside its price, never added again


def test_without_an_itemised_supplier_tax_the_excl_tax_base_falls_back_to_the_total():
    b = build_breakdown(supplier_amount=1000, currency="USD", agency_bps=180, platform_bps=120, commission_base="supplier_base_excl_tax")
    assert b.commission_base_minor == 100_000


@pytest.mark.parametrize("bad", [-100, settings.commission_max_bps + 1, 5000])
def test_a_rate_outside_the_allowed_range_is_refused(bad):
    with pytest.raises(PricingError):
        quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=bad)
    with pytest.raises(PricingError):
        quote_booking(provider_base=1000.0, currency="USD", agency_markup_bps=0, platform_fee_bps_override=bad)


def test_an_invalid_commission_base_or_tax_is_refused():
    with pytest.raises(PricingError):
        build_breakdown(supplier_amount=100, currency="USD", agency_bps=0, platform_bps=0, commission_base="everything")
    with pytest.raises(PricingError):
        build_breakdown(supplier_amount=100, supplier_tax_amount=200, currency="USD", agency_bps=0, platform_bps=0)


def test_the_total_is_the_exact_sum_of_its_components():
    b = build_breakdown(supplier_amount="333.33", currency="USD", agency_bps=300, platform_bps=137, tax_bps=725, fee_bps=290, fee_fixed_minor=30)
    assert b.total_minor == b.supplier_minor + b.agency_commission_minor + b.platform_commission_minor + b.tax_minor + b.payment_fee_minor


def test_gross_up_fee_leaves_the_provider_its_full_amount():
    """With a 2.9 % + 30c fee the customer pays enough that the fee is covered out of the total itself."""
    b = build_breakdown(supplier_amount="100.00", currency="USD", agency_bps=0, platform_bps=0, fee_bps=290, fee_fixed_minor=30)
    net_of_fee = b.total_minor - round(b.total_minor * 0.029) - 30
    assert abs(net_of_fee - 10_000) <= 1


def test_half_up_rounding_and_zero_decimal_currencies():
    assert to_minor("0.005", "USD") == 1
    assert to_minor("352.725", "USD") == 35_273
    assert to_minor("1000", "JPY") == 1000
    assert pricing.from_minor(1000, "JPY") == 1000
    assert to_minor("1.234", "KWD") == 1234
    jpy = build_breakdown(supplier_amount="10000", currency="JPY", agency_bps=180, platform_bps=120)
    assert jpy.agency_commission_minor == 180 and jpy.platform_commission_minor == 120 and jpy.total_minor == 10_300      # no decimals in yen
    kwd = build_breakdown(supplier_amount="10.000", currency="KWD", agency_bps=180, platform_bps=120)
    assert kwd.total_minor == 10_300                                                                                   # three decimals in dinars


@pytest.mark.parametrize("bad", [-1, "abc", float("nan"), float("inf")])
def test_invalid_supplier_amounts_are_refused(bad):
    with pytest.raises(PricingError):
        build_breakdown(supplier_amount=bad, currency="USD", agency_bps=0, platform_bps=0)


def test_refundable_share_is_proportional_and_never_exceeds_the_component():
    assert refundable_share(5000, 10_000, 3000) == 1500
    assert refundable_share(10_000, 10_000, 3000) == 3000
    assert refundable_share(99_999, 10_000, 3000) == 3000
    assert refundable_share(100, 0, 3000) == 0


# ---- platform fee model (agency bookings): the fee is beside the price, never in it ----

def test_the_platform_fee_is_a_share_of_the_supplier_total_and_not_added_to_the_price():
    b = pricing.build_breakdown(supplier_amount="1000.00", currency="EUR", agency_bps=0, platform_bps=0, platform_fee_bps=300)
    assert (b.platform_fee_bps, b.platform_fee_minor, b.platform_fee_base_minor) == (300, 3000, 100_000)
    assert b.total_minor == 100_000 and b.agency_commission_minor == 0 and b.platform_commission_minor == 0


def test_fee_examples_from_the_business_rules():
    flight = pricing.build_breakdown(supplier_amount="1000", currency="EUR", agency_bps=0, platform_bps=0, platform_fee_bps=300)
    hotel = pricing.build_breakdown(supplier_amount="2000", currency="EUR", agency_bps=0, platform_bps=0, platform_fee_bps=100)
    assert (flight.platform_fee_minor, hotel.platform_fee_minor) == (3000, 2000)           # EUR 30 on 1,000 at 3 %; EUR 20 on 2,000 at 1 %


def test_fee_rounding_is_half_up_and_currency_exponents_are_respected():
    assert pricing.build_breakdown(supplier_amount="1000.50", currency="USD", agency_bps=0, platform_bps=0, platform_fee_bps=300).platform_fee_minor == 3002   # 30.015 -> 30.02
    assert pricing.build_breakdown(supplier_amount="10000", currency="JPY", agency_bps=0, platform_bps=0, platform_fee_bps=300).platform_fee_minor == 300        # no decimals
    assert pricing.build_breakdown(supplier_amount="10.000", currency="KWD", agency_bps=0, platform_bps=0, platform_fee_bps=250).platform_fee_minor == 250      # 3 decimals: 0.250


def test_the_fee_base_can_exclude_the_suppliers_tax_and_falls_back_when_it_is_not_itemised():
    excl = pricing.build_breakdown(supplier_amount="1000", currency="USD", agency_bps=0, platform_bps=0, platform_fee_bps=300,
                                   supplier_tax_amount="200", commission_base="supplier_base_excl_tax")
    assert (excl.platform_fee_base_minor, excl.platform_fee_minor) == (80_000, 2400)
    fallback = pricing.build_breakdown(supplier_amount="1000", currency="USD", agency_bps=0, platform_bps=0, platform_fee_bps=300, commission_base="supplier_base_excl_tax")
    assert fallback.platform_fee_minor == 3000                                              # tax not itemised: the whole total is the base


def test_invalid_fee_rates_are_refused():
    for bad in (-1, 5_000_000):
        with pytest.raises(pricing.PricingError):
            pricing.build_breakdown(supplier_amount="100", currency="USD", agency_bps=0, platform_bps=0, platform_fee_bps=bad)


# ---- cancellation: what comes back to the customer (pricing v5 keeps the platform fee) ----

def _cancel(**kw):
    base = dict(currency="EUR", supplier_minor=50_000, supplier_refund_minor=50_000, agency_commission_minor=0, platform_commission_minor=0,
                tax_minor=0, payment_fee_minor=0, paid_minor=50_000, calc_version=5)
    base.update(kw)
    return pricing.cancellation_breakdown(**base)


def test_agency_example_supplier_500_markup_30_fee_15_refunds_530_and_keeps_15():
    b = _cancel(agency_commission_minor=3000, platform_commission_minor=1500, paid_minor=54_500)
    assert (b.supplier_refund_minor, b.agency_markup_refund_minor, b.platform_fee_retained_minor, b.customer_refund_minor) == (50_000, 3000, 1500, 53_000)


def test_direct_example_supplier_500_fee_15_refunds_500_and_keeps_15():
    b = _cancel(platform_commission_minor=1500, paid_minor=51_500)
    assert (b.agency_markup_refund_minor, b.platform_fee_retained_minor, b.customer_refund_minor) == (0, 1500, 50_000)


def test_a_partial_supplier_refund_returns_the_markup_in_the_same_proportion_and_never_the_fee():
    b = _cancel(supplier_refund_minor=30_000, agency_commission_minor=3000, platform_commission_minor=1500, paid_minor=54_500)       # the airline refunds 60 %
    assert (b.agency_markup_refund_minor, b.supplier_penalty_minor, b.customer_refund_minor) == (1800, 20_000, 31_800)
    assert b.platform_fee_retained_minor == 1500


def test_a_non_refundable_ticket_refunds_nothing():
    b = _cancel(supplier_refund_minor=0, agency_commission_minor=3000, platform_commission_minor=1500, paid_minor=54_500)
    assert (b.customer_refund_minor, b.supplier_penalty_minor) == (0, 50_000)


def test_the_refund_can_never_exceed_what_was_paid_less_the_non_refundable_amounts():
    b = _cancel(supplier_refund_minor=999_999, agency_commission_minor=3000, platform_commission_minor=1500, payment_fee_minor=500, paid_minor=54_500)
    assert b.supplier_refund_minor == 50_000 and b.customer_refund_minor <= 54_500 - 1500 - 500


def test_a_payment_fee_and_tax_follow_the_rules_and_rounding_is_half_up():
    b = _cancel(supplier_refund_minor=33_333, agency_commission_minor=1001, platform_commission_minor=1500, tax_minor=300, payment_fee_minor=200, paid_minor=52_901)
    assert b.payment_fee_retained_minor == 200 and b.platform_fee_retained_minor == 1500
    assert b.agency_markup_refund_minor == round(1001 * 33_333 / 50_000)
    assert b.customer_refund_minor == b.supplier_refund_minor + b.agency_markup_refund_minor + b.tax_refund_minor


def test_zero_decimal_currencies_work_and_an_older_booking_is_refunded_proportionally():
    jpy = _cancel(currency="JPY", supplier_minor=100_000, supplier_refund_minor=100_000, platform_commission_minor=3000, paid_minor=103_000)
    assert jpy.customer_refund_minor == 100_000 and jpy.platform_fee_retained_minor == 3000
    old = _cancel(calc_version=3, supplier_minor=50_000, supplier_refund_minor=25_000, agency_commission_minor=900, platform_commission_minor=600, paid_minor=51_500)
    assert old.method == "proportional" and old.customer_refund_minor == round(51_500 * 0.5) and old.platform_fee_retained_minor == 0
