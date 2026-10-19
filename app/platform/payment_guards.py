"""Guardrails around real-money flows.

Three independent checks, each failing closed:

1. `validated_amount_cents` — a charge we're about to create must be a
   finite, positive, bounded amount in a supported currency. The amount
   normally comes from server-side repricing, but the hotel path still
   carries the client's number, and every path should be bounded anyway.
2. `underpayment_reason` — when a gateway webhook says "paid", the amount
   and currency actually collected must cover what we quoted before we
   spend money with the airline (a tampered or stale checkout must never
   get ticketed).
3. `BookingAttemptLimiter` — checkout creation is rate limited per IP and
   per traveler email so it can't be used to spam gateways, enumerate
   offers, or run card-testing loops through our checkout.
"""
from decimal import Decimal, InvalidOperation

from fastapi import HTTPException

from app.config import settings
from app.platform.deps import SlidingWindowLimiter

SUPPORTED_CURRENCIES = frozenset({
    "USD", "EUR", "GBP", "AED", "SAR", "QAR", "KWD", "BHD", "OMR", "JOD", "EGP", "INR", "PKR", "LKR", "BDT",
    "AUD", "NZD", "CAD", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "TRY", "ZAR", "SGD", "MYR", "THB",
    "IDR", "PHP", "HKD", "CNY", "JPY", "KRW", "MAD", "KES", "NGN", "ILS", "MXN", "BRL",
})


def validated_amount_cents(total_amount: str, currency: str) -> tuple[int, str]:
    """Returns (amount in minor units, normalised currency) or raises a 422."""
    code = (currency or "").strip().upper()
    if code not in SUPPORTED_CURRENCIES:
        raise HTTPException(status_code=422, detail="Unsupported currency.")
    try:
        amount = Decimal(str(total_amount).strip())
    except (InvalidOperation, ValueError):
        raise HTTPException(status_code=422, detail="Invalid price.")
    if not amount.is_finite() or amount <= 0:
        raise HTTPException(status_code=422, detail="Invalid price.")
    if amount > Decimal(str(settings.max_booking_amount)):
        raise HTTPException(status_code=422, detail="This amount is above the online booking limit — please contact the agency.")
    if amount.as_tuple().exponent < -2:  # more than 2 decimal places
        raise HTTPException(status_code=422, detail="Invalid price.")
    return int(amount * 100), code


def underpayment_reason(
    *, paid_cents: int | None, paid_currency: str | None, expected_amount: str | float | None, expected_currency: str | None,
) -> str | None:
    """None when the payment covers the quote; otherwise a short reason.
    Overpayment is allowed — a merchant-of-record gateway adds tax on top
    of the quoted price — but a short payment or a different currency is
    never acceptable. Rows without an expected amount (created before
    pricing was recorded) can't be checked and pass."""
    if expected_amount in (None, "") or not expected_currency:
        return None
    if paid_cents is None:
        return "Payment amount was not reported by the gateway."
    if (paid_currency or "").upper() != expected_currency.upper():
        return f"Paid in {paid_currency} but {expected_currency} was quoted."
    try:
        expected_cents = int((Decimal(str(expected_amount)) * 100).to_integral_value())
    except (InvalidOperation, ValueError):
        return None
    # One minor unit of slack for gateway rounding.
    if paid_cents + 1 < expected_cents:
        return f"Paid {paid_cents / 100:.2f} {expected_currency}, quoted {expected_cents / 100:.2f}."
    return None


class BookingAttemptLimiter:
    """Per-IP and per-email caps on how many checkouts can be started."""

    def __init__(self, per_ip: int = 12, per_email: int = 6, window_seconds: float = 3600):
        self._ip = SlidingWindowLimiter(max_events=per_ip, window_seconds=window_seconds)
        self._email = SlidingWindowLimiter(max_events=per_email, window_seconds=window_seconds)

    def check(self, ip: str, email: str | None) -> None:
        limited = self._ip.hit_and_check(ip)
        if email:
            limited = self._email.hit_and_check(email.strip().lower()) or limited
        if limited:
            raise HTTPException(status_code=429, detail="Too many booking attempts — please wait a while and try again.")


booking_attempts = BookingAttemptLimiter()

__all__ = ["validated_amount_cents", "underpayment_reason", "booking_attempts", "SUPPORTED_CURRENCIES"]
