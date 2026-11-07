"""The single authoritative server-side quote for a real booking. The browser is never the source of truth for a total:
every quote is built from a server-revalidated supplier price and the Super Admin's commission policy. The arithmetic (Decimal,
minor units, itemised, versioned) lives in platform/pricing.py; the rates come from platform/commission_policy.py; this module
joins them for the booking endpoints. See docs/COMMISSIONS_AND_EARNINGS.md."""
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone

from app.config import settings
from app.platform import commission_policy, pricing
from app.platform.pricing import PricingError  # noqa: F401  (re-exported for callers that map it to an HTTP error)


@dataclass(frozen=True)
class BookingQuote:
    """The decimal price breakdown (`breakdown`, integer minor units) plus the figures in major units that older callers use.

    provider_base      the airline / hotel's own price: the only amount owed to the supplier
    agency_markup      the agency's commission (policy), added on top
    platform_fee       the platform's commission (policy), added on top
    tax, payment_fee   disclosed components (0 unless configured)
    customer_facing    the total the customer is charged
    quote_expires_at   after this the supplier price must be re-checked before charging
    """
    provider_base: float
    currency: str
    markup_bps: int
    platform_fee_bps: int
    agency_markup: float
    platform_fee: float
    customer_facing: float
    tax: float
    payment_fee: float
    breakdown: pricing.PriceBreakdown
    policy_id: int | None = None
    quote_created_at: datetime | None = None
    quote_expires_at: datetime | None = None
    # Platform-fee model: what the agency owes Plan To Travel for this booking (NOT in `customer_facing`).
    fee_owed_bps: int = 0
    fee_owed: float = 0.0

    def to_dict(self) -> dict:
        """A JSON-safe copy (the WhatsApp booking draft stores the quote): datetimes become ISO strings."""
        data = asdict(self)
        for key in ("quote_created_at", "quote_expires_at"):
            data[key] = data[key].isoformat() if data[key] else None
        return data


def quote_booking(
    *, provider_base: float, currency: str, agency_markup_bps: int | None, platform_fee_bps_override: int | None = None,
    supplier_tax: float | None = None, commission_base: str = "supplier_total", policy_id: int | None = None,
    platform_fee_bps: int | None = None,
) -> BookingQuote:
    """`provider_base` must be a server-revalidated Duffel / hotel price, never a client-submitted total. The rates are passed in
    explicitly (use `quote_for_agency` to get them from the policy). Raises PricingError for an invalid rate or amount:
    checkout must not proceed on one."""
    b = pricing.build_breakdown(
        supplier_amount=provider_base, currency=currency, agency_bps=agency_markup_bps, platform_bps=platform_fee_bps_override,
        supplier_tax_amount=supplier_tax, commission_base=commission_base, policy_id=policy_id, platform_fee_bps=platform_fee_bps,
    )
    major = lambda minor: float(pricing.from_minor(minor, b.currency))
    created = datetime.now(timezone.utc)
    return BookingQuote(
        provider_base=major(b.supplier_minor), currency=b.currency, markup_bps=b.agency_commission_bps,
        platform_fee_bps=b.platform_commission_bps, agency_markup=major(b.agency_commission_minor),
        platform_fee=major(b.platform_commission_minor), customer_facing=major(b.total_minor), tax=major(b.tax_minor),
        payment_fee=major(b.payment_fee_minor), breakdown=b, policy_id=policy_id,
        quote_created_at=created, quote_expires_at=created + timedelta(minutes=settings.quote_ttl_minutes),
        fee_owed_bps=b.platform_fee_bps, fee_owed=major(b.platform_fee_minor),
    )


async def quote_for_agency(agency: dict | None, *, product: str, provider_base: float, currency: str, supplier_tax: float | None = None) -> BookingQuote:
    """The quote for a booking.

    * Direct booking on the main website (the platform's own agency): the traveller pays the supplier price plus the direct markup
      (policy model 'direct_markup'), which is platform revenue. No agency is involved and no agency fee or commission exists.
    * Any other agency: the traveller pays the supplier price + the agency's markup (policy model 'agency_markup', set per agency by the
      Super Admin, default 0 %) + Plan To Travel's platform fee (policy model 'platform_fee', default 3 %). The fee is non-refundable;
      the markup is refunded in proportion to the supplier refund.
    A booking placed by the agency's own signed-in staff (the dependency marks the agency dict) has no agency markup: supplier + platform fee.
    The rates come from the policy table, never from the browser."""
    if (agency or {}).get("is_platform_owned"):
        policy = await commission_policy.resolve_direct(product)
        return quote_booking(
            provider_base=provider_base, currency=currency, agency_markup_bps=0, platform_fee_bps_override=policy["platform_bps"],
            supplier_tax=supplier_tax, commission_base=policy["commission_base"], policy_id=policy["id"],
        )
    fee = await commission_policy.resolve((agency or {}).get("id"), product)
    # A booking placed by the agency's own signed-in staff for a customer the agency has already charged carries no agency markup: the
    # agency set its own price, so only the supplier price and Plan To Travel's platform fee are payable.
    staff_booking = bool((agency or {}).get("_booked_by_staff"))
    markup = {"platform_bps": 0} if staff_booking else await commission_policy.resolve((agency or {}).get("id"), product, model="agency_markup")
    return quote_booking(
        provider_base=provider_base, currency=currency, agency_markup_bps=markup["platform_bps"], platform_fee_bps_override=fee["platform_bps"],
        supplier_tax=supplier_tax, commission_base=fee["commission_base"], policy_id=fee["id"],
    )
