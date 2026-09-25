"""Currency conversion via exchangerate.host / open.er-api.com (free, no API key)."""
import httpx

RATES_URL = "https://open.er-api.com/v6/latest/{base}"


async def convert_currency(amount: float, from_currency: str, to_currency: str) -> dict:
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.get(RATES_URL.format(base=from_currency.upper()))
        resp.raise_for_status()
        data = resp.json()

    rates = data.get("rates", {})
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
