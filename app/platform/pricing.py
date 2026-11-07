"""The booking price, calculated once, on the server, in exact arithmetic.

Everything the customer pays is built here and nowhere else (the frontend, the checkout, the invoice and the webhook all
read the stored result). Money is `Decimal` while calculating and integer minor units (cents) when stored; binary floats
are never used for a monetary amount.

The formula (every percentage is in basis points, 100 bps = 1 %):

    supplier                     what the airline / hotel charges (revalidated server-side)
  + agency commission            commission base x agency rate       (Super Admin's policy; default 1.8 %)
  + platform commission          commission base x platform rate     (Super Admin's policy; default 1.2 %)
  = subtotal
  + tax                          subtotal x tax rate                 (configured, default 0: "taxes if any")
  + payment fee                  disclosed processing fee            (configured, default 0)
  = total                        what the customer is charged

Platform-fee model (agency bookings): the agency's own price to its customer is the agency's business and is not modelled here;
Plan To Travel's fee is `platform_fee = fee base x platform fee rate` (default 3 %, per agency and product), recorded beside the price and
owed by the agency. Direct bookings on the main site instead carry a platform markup in `platform_commission` (default 3 %).

Both commissions are a share of the commission base (not of each other and not compounded): by default the supplier's quoted
total, or, where a policy says so and the supplier itemises it, the base fare without the supplier's own taxes. Changing one
rate never moves the other, and the combined markup is exactly the sum (1.8 % + 1.2 % = 3.0 %, never 3 % twice). The payment fee is grossed up (so the fee is paid out of itself): with a fee rate r and a fixed part f,
total = (subtotal + tax + f) / (1 - r), and fee = total - (subtotal + tax). Rounding is half-up to the currency's minor unit,
applied to each component once; the total is the exact sum of its stored components, so an invoice always adds up.

The rates come from the Super Admin's commission policy (platform/commission_policy.py), never from the browser or an agency.
"""
from dataclasses import asdict, dataclass
from decimal import ROUND_HALF_UP, Decimal

from app.config import settings

CALC_VERSION = "5"
COMMISSION_BASES = ("supplier_total", "supplier_base_excl_tax")
_TEN_THOUSAND = Decimal(10_000)

_ZERO_DECIMAL = frozenset({"BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"})
_THREE_DECIMAL = frozenset({"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"})


class PricingError(ValueError):
    """The price cannot be calculated safely (bad rate, bad amount). Checkout must not proceed."""


def exponent(currency: str) -> int:
    code = currency.upper()
    return 0 if code in _ZERO_DECIMAL else 3 if code in _THREE_DECIMAL else 2


def to_minor(amount, currency: str) -> int:
    """A provider amount ("352.72", 352.72, Decimal) to integer minor units, rounded half-up."""
    try:
        value = Decimal(str(amount))
    except Exception as e:  # noqa: BLE001
        raise PricingError("Invalid amount.") from e
    if not value.is_finite() or value < 0:
        raise PricingError("Invalid amount.")
    return int((value * (Decimal(10) ** exponent(currency))).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def from_minor(minor: int, currency: str) -> Decimal:
    return (Decimal(minor) / (Decimal(10) ** exponent(currency))).quantize(Decimal(1).scaleb(-exponent(currency)))


def _share(base: int, bps: int) -> int:
    return int((Decimal(base) * Decimal(bps) / _TEN_THOUSAND).quantize(Decimal(1), rounding=ROUND_HALF_UP))


@dataclass(frozen=True)
class PriceBreakdown:
    currency: str
    supplier_minor: int
    supplier_tax_minor: int
    commission_base: str
    commission_base_minor: int
    agency_commission_bps: int
    agency_commission_minor: int
    platform_commission_bps: int
    platform_commission_minor: int
    subtotal_minor: int
    tax_bps: int
    tax_minor: int
    payment_fee_bps: int
    payment_fee_fixed_minor: int
    payment_fee_minor: int
    total_minor: int
    policy_id: int | None = None
    version: str = CALC_VERSION
    # The platform fee owed by the agency (never part of the total) and what it was applied to.
    platform_fee_bps: int = 0
    platform_fee_minor: int = 0
    platform_fee_base_minor: int = 0

    def as_dict(self) -> dict:
        return asdict(self)


def validate_commission_bps(bps: int | None, label: str) -> int:
    value = 0 if bps is None else bps
    if value < 0 or value > settings.commission_max_bps:
        raise PricingError(f"The {label} commission setting is invalid, so checkout is unavailable until it is corrected.")
    return value


def build_breakdown(*, supplier_amount, currency: str, agency_bps: int | None, platform_bps: int | None, supplier_tax_amount=None,
                    commission_base: str = "supplier_total", policy_id: int | None = None,
                    tax_bps: int | None = None, fee_bps: int | None = None, fee_fixed_minor: int | None = None,
                    platform_fee_bps: int | None = None) -> PriceBreakdown:
    """`supplier_amount` must be a server-revalidated provider price (taxes the supplier already includes are part of it), never a
    client-submitted one. `supplier_tax_amount` is the part of it that is the supplier's own tax, used only when the policy's
    commission base excludes it."""
    cur = currency.upper()
    if len(cur) != 3:
        raise PricingError("Invalid currency.")
    if commission_base not in COMMISSION_BASES:
        raise PricingError("Invalid commission base.")
    supplier = to_minor(supplier_amount, cur)
    supplier_tax = to_minor(supplier_tax_amount, cur) if supplier_tax_amount not in (None, "") else 0
    if supplier_tax > supplier:
        raise PricingError("Invalid supplier tax.")
    a_bps = validate_commission_bps(agency_bps, "agency")
    p_bps = validate_commission_bps(platform_bps, "platform")
    t_bps = settings.booking_tax_bps if tax_bps is None else tax_bps
    f_bps = settings.booking_payment_fee_bps if fee_bps is None else fee_bps
    f_fixed = settings.booking_payment_fee_fixed_minor if fee_fixed_minor is None else fee_fixed_minor
    if not (0 <= t_bps <= 5000 and 0 <= f_bps <= 2000 and f_fixed >= 0):
        raise PricingError("The tax or payment-fee configuration is invalid.")

    # By default the supplier's quoted total is the base. The excl-tax base is used only when the supplier really itemised its tax;
    # otherwise the whole total is the base, so a missing breakdown never silently shrinks (or inflates) the commission.
    base = supplier - supplier_tax if commission_base == "supplier_base_excl_tax" and supplier_tax else supplier
    agency_c, platform_c = _share(base, a_bps), _share(base, p_bps)
    # Agency booking under the platform-fee model: the fee is a share of the same base, owed by the agency and recorded beside the
    # price, never inside it (the traveller is not charged it).
    fee_rate = validate_commission_bps(platform_fee_bps, "platform fee") if platform_fee_bps is not None else 0
    platform_fee_minor = _share(base, fee_rate) if platform_fee_bps is not None else 0
    subtotal = supplier + agency_c + platform_c
    tax = _share(subtotal, t_bps)
    before_fee = subtotal + tax
    if f_bps == 0:
        fee = f_fixed
    else:
        gross = ((Decimal(before_fee) + Decimal(f_fixed)) / (Decimal(1) - Decimal(f_bps) / _TEN_THOUSAND)).quantize(Decimal(1), rounding=ROUND_HALF_UP)
        fee = int(gross) - before_fee
    return PriceBreakdown(
        currency=cur, supplier_minor=supplier, supplier_tax_minor=supplier_tax, commission_base=commission_base, commission_base_minor=base,
        agency_commission_bps=a_bps, agency_commission_minor=agency_c, platform_commission_bps=p_bps, platform_commission_minor=platform_c,
        subtotal_minor=subtotal, tax_bps=t_bps, tax_minor=tax, payment_fee_bps=f_bps, payment_fee_fixed_minor=f_fixed, payment_fee_minor=fee,
        total_minor=before_fee + fee, policy_id=policy_id,
        platform_fee_bps=fee_rate, platform_fee_minor=platform_fee_minor, platform_fee_base_minor=base if platform_fee_bps is not None else 0,
    )


def refundable_share(refund_minor: int, paid_minor: int, component_minor: int) -> int:
    """A component (a commission, the tax) reversed in proportion to the refunded share of what was paid."""
    if paid_minor <= 0:
        return 0
    return int((Decimal(component_minor) * Decimal(min(refund_minor, paid_minor)) / Decimal(paid_minor)).quantize(Decimal(1), rounding=ROUND_HALF_UP))



@dataclass(frozen=True)
class CancellationBreakdown:
    """What a cancelled booking returns to the customer and what is kept, from the booking's own snapshot and the supplier's refund."""
    currency: str
    method: str                        # "v5" (platform fee kept, markup in proportion) or "proportional" (bookings priced before v5)
    supplier_paid_minor: int           # what we paid the supplier for it
    supplier_refund_minor: int         # what the supplier confirmed it refunds
    supplier_penalty_minor: int        # what the supplier keeps
    agency_markup_refund_minor: int
    tax_refund_minor: int
    platform_fee_retained_minor: int   # Plan To Travel's fee: never refunded
    payment_fee_retained_minor: int
    customer_refund_minor: int
    paid_minor: int

    def as_dict(self) -> dict:
        return asdict(self)


def cancellation_breakdown(*, currency: str, supplier_minor: int, supplier_refund_minor: int, agency_commission_minor: int, platform_commission_minor: int,
                           tax_minor: int, payment_fee_minor: int, paid_minor: int, calc_version: str | int) -> CancellationBreakdown:
    """The customer's refund for a cancellation, in exact integer minor units (Decimal for the shares, half-up).

    From pricing version 5 the customer paid supplier + agency markup + platform fee (+ tax and a payment fee, when configured):
      * the supplier's refund goes back in full (its own penalty stays with the supplier);
      * the agency markup and the tax come back in the same proportion as the supplier refund;
      * Plan To Travel's platform fee and any payment-processing fee are kept, whatever the supplier refunds;
    and the total can never exceed what was paid less those two. Before version 5 the traveller paid one blended price, so the refund is
    the same share of the whole payment as the supplier's refund is of its price (the earlier behaviour)."""
    supplier = max(int(supplier_minor), 0)
    refund = max(min(int(supplier_refund_minor), supplier), 0)
    ratio = (Decimal(refund) / Decimal(supplier)) if supplier else Decimal(0)
    half_up = lambda v: int(Decimal(v).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    try:
        v5 = int(calc_version) >= 5
    except (TypeError, ValueError):
        v5 = False
    if not v5:
        customer = min(half_up(Decimal(int(paid_minor)) * ratio), int(paid_minor))
        return CancellationBreakdown(currency=currency.upper(), method="proportional", supplier_paid_minor=supplier, supplier_refund_minor=refund,
                                     supplier_penalty_minor=supplier - refund, agency_markup_refund_minor=0, tax_refund_minor=0, platform_fee_retained_minor=0,
                                     payment_fee_retained_minor=0, customer_refund_minor=customer, paid_minor=int(paid_minor))
    markup_refund = half_up(Decimal(int(agency_commission_minor)) * ratio)
    subtotal = supplier + int(agency_commission_minor) + int(platform_commission_minor)
    tax_refund = half_up(Decimal(int(tax_minor)) * Decimal(refund + markup_refund) / Decimal(subtotal)) if subtotal and tax_minor else 0
    ceiling = max(int(paid_minor) - int(platform_commission_minor) - int(payment_fee_minor), 0)
    customer = min(refund + markup_refund + tax_refund, ceiling)
    return CancellationBreakdown(currency=currency.upper(), method="v5", supplier_paid_minor=supplier, supplier_refund_minor=refund, supplier_penalty_minor=supplier - refund,
                                 agency_markup_refund_minor=markup_refund, tax_refund_minor=tax_refund, platform_fee_retained_minor=int(platform_commission_minor),
                                 payment_fee_retained_minor=int(payment_fee_minor), customer_refund_minor=customer, paid_minor=int(paid_minor))
