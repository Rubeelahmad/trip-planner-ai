"""LangChain tool wrappers around the existing free-API clients in
`app/tools/`. Kept as a thin adapter layer so the underlying HTTP clients
stay framework-agnostic (they're also used by the legacy `/plan-trip`
endpoint and are exposed directly as MCP tools in `app/main.py`)."""
from langchain_core.tools import tool
from app.guardrails.input_guardrails import sanitize_untrusted

from app.tools.currency import convert_currency
from app.tools.flights import search_flights
from app.tools.geocode import geocode_city
from app.tools.hotels import search_hotels, without_detail
from app.tools.weather import get_weather_forecast


@tool
async def geocode_city_tool(city: str) -> dict:
    """Resolve a free-text place/city name to latitude, longitude, and country.
    Call this before get_weather_tool, since weather needs coordinates."""
    return sanitize_untrusted(await geocode_city(city))


@tool
async def get_weather_tool(lat: float, lon: float, start_date: str, end_date: str) -> dict:
    """Get the daily weather forecast (max/min temp in C, precipitation, condition)
    for a location and date range. Dates must be YYYY-MM-DD."""
    return sanitize_untrusted(await get_weather_forecast(lat, lon, start_date, end_date))


@tool
async def search_flights_tool(
    origin: str,
    destination: str,
    departure_date: str,
    return_date: str | None = None,
    adults: int = 1,
) -> dict:
    """Search round-trip or one-way flight offers between two cities/airports.
    origin/destination may be city names or IATA codes. Dates are YYYY-MM-DD."""
    return sanitize_untrusted(await search_flights(origin, destination, departure_date, return_date, adults))


@tool
async def search_hotels_tool(
    city: str, check_in: str, check_out: str, adults: int = 1
) -> dict:
    """Search hotel offers in a city for a given check-in/check-out date range
    (YYYY-MM-DD)."""
    return sanitize_untrusted(without_detail(await search_hotels(city, check_in, check_out, adults)))


@tool
async def convert_currency_tool(amount: float, from_currency: str, to_currency: str) -> dict:
    """Convert an amount from one 3-letter currency code to another using live
    exchange rates."""
    return await convert_currency(amount, from_currency, to_currency)


WEATHER_TOOLS = [geocode_city_tool, get_weather_tool]
FLIGHT_TOOLS = [search_flights_tool, convert_currency_tool]
HOTEL_TOOLS = [search_hotels_tool, convert_currency_tool]
