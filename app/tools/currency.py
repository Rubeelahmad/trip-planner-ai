"""Currency conversion via exchangerate.host / open.er-api.com (free, no API key)."""
import httpx
from app.tools.http import new_client

from app.platform import cache

RATES_URL = "https://open.er-api.com/v6/latest/{base}"

# Rates move slowly enough (open.er-api.com itself only refreshes roughly
# daily) that a long cache is fine — this is what lets the agency "display
# currency" feature (agencies.display_currency, see repo.py) convert prices
# without a live API call on every request.
_RATES_TTL_SECONDS = 6 * 60 * 60


async def get_rates(base: str = "USD") -> dict[str, float]:
    """All rates relative to `base`, cached in Redis (app/platform/cache.py)
    — falls back to a direct, uncached fetch if Redis isn't configured
    (cache.get_json/set_json already no-op in that case, so this still
    works, just without the caching benefit). Returns {} on any failure
    (unreachable API, bad response) rather than raising — callers treat a
    missing rate as "leave the amount unconverted", never as an error."""
    base = base.upper()
    key = f"fx:rates:{base}"
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    try:
        async with new_client(timeout=15) as client:
            resp = await client.get(RATES_URL.format(base=base))
            resp.raise_for_status()
            rates = resp.json().get("rates", {})
    except httpx.HTTPError:
        return {}
    await cache.set_json(key, rates, ttl_seconds=_RATES_TTL_SECONDS)
    return rates


async def convert_currency(amount: float, from_currency: str, to_currency: str) -> dict:
    rates = await get_rates(from_currency)
    rate = rates.get(to_currency.upper())
    if rate is None:
        return {"error": f"No rate found for {to_currency}"}

    return {
        "amount": amount,
        "from": from_currency.upper(),
        "to": to_currency.upper(),
        "rate": rate,
        "converted": round(amount * rate, 2),
    }
