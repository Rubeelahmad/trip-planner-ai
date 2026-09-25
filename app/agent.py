"""Agentic trip-planning core.

Exposes travel tools (flights, hotels, weather, geocoding, currency) through
an MCP-style tool registry, then drives an agentic loop:

- If ANTHROPIC_API_KEY is set, Claude autonomously decides which tools to
  call, in what order, and synthesizes the final itinerary (true agentic
  tool-use loop).
- Otherwise, a deterministic fallback planner calls the same tools in a
  sensible fixed sequence, so the app is fully usable with zero LLM key.
"""
import json
from typing import Any, Callable

from app.config import settings
from app.tools.currency import convert_currency
from app.tools.flights import search_flights
from app.tools.geocode import geocode_city
from app.tools.hotels import search_hotels
from app.tools.weather import get_weather_forecast

TOOLS: dict[str, Callable] = {
    "geocode_city": geocode_city,
    "get_weather_forecast": get_weather_forecast,
    "search_flights": search_flights,
    "search_hotels": search_hotels,
    "convert_currency": convert_currency,
}

TOOL_SCHEMAS = [
    {
        "name": "geocode_city",
        "description": "Resolve a free-text place/city name to latitude, longitude, and country.",
        "input_schema": {
            "type": "object",
            "properties": {"city": {"type": "string"}},
            "required": ["city"],
        },
    },
    {
        "name": "get_weather_forecast",
        "description": "Get the daily weather forecast (temp, precipitation, condition) for a location and date range.",
        "input_schema": {
            "type": "object",
            "properties": {
                "lat": {"type": "number"},
                "lon": {"type": "number"},
                "start_date": {"type": "string", "description": "YYYY-MM-DD"},
                "end_date": {"type": "string", "description": "YYYY-MM-DD"},
            },
            "required": ["lat", "lon", "start_date", "end_date"],
        },
    },
    {
        "name": "search_flights",
        "description": "Search round-trip or one-way flight offers between two cities/airports.",
        "input_schema": {
            "type": "object",
            "properties": {
                "origin": {"type": "string", "description": "City name or IATA code"},
                "destination": {"type": "string", "description": "City name or IATA code"},
                "departure_date": {"type": "string", "description": "YYYY-MM-DD"},
                "return_date": {"type": "string", "description": "YYYY-MM-DD, optional"},
                "adults": {"type": "integer", "default": 1},
            },
            "required": ["origin", "destination", "departure_date"],
        },
    },
    {
        "name": "search_hotels",
        "description": "Search hotel offers in a city for a given check-in/check-out date range.",
        "input_schema": {
            "type": "object",
            "properties": {
                "city": {"type": "string", "description": "City name or IATA city code"},
                "check_in": {"type": "string", "description": "YYYY-MM-DD"},
                "check_out": {"type": "string", "description": "YYYY-MM-DD"},
                "adults": {"type": "integer", "default": 1},
            },
            "required": ["city", "check_in", "check_out"],
        },
    },
    {
        "name": "convert_currency",
        "description": "Convert an amount from one currency to another using live exchange rates.",
        "input_schema": {
            "type": "object",
            "properties": {
                "amount": {"type": "number"},
                "from_currency": {"type": "string"},
                "to_currency": {"type": "string"},
            },
            "required": ["amount", "from_currency", "to_currency"],
        },
    },
]

SYSTEM_PROMPT = """You are an expert AI trip-planning agent. You have tools to \
geocode cities, fetch weather forecasts, search flights, search hotels, and \
convert currencies. Use the tools as needed to gather real data, then produce \
a clear, well-structured day-by-day trip plan including: recommended flights, \
recommended hotel, weather-appropriate packing advice, and a rough budget \
estimate converted into the traveler's home currency if given. Be concise but \
concrete — cite actual prices/dates/temperatures returned by the tools."""


async def _run_tool(name: str, tool_input: dict) -> Any:
    fn = TOOLS[name]
    return await fn(**tool_input)


async def plan_trip_with_agent(request: dict) -> dict:
    """Agentic loop: Claude decides tool calls until it has a final answer."""
    from anthropic import AsyncAnthropic

    client = AsyncAnthropic(api_key=settings.anthropic_api_key)
    user_message = (
        f"Plan a trip with these details: {json.dumps(request)}. "
        "Gather real flight, hotel, and weather data via tools before answering."
    )
    messages = [{"role": "user", "content": user_message}]
    tool_calls_made = []

    for _ in range(8):  # bounded agentic loop
        response = await client.messages.create(
            model="claude-sonnet-5",
            max_tokens=4096,
            system=SYSTEM_PROMPT,
            tools=TOOL_SCHEMAS,
            messages=messages,
        )

        if response.stop_reason != "tool_use":
            final_text = "".join(
                block.text for block in response.content if block.type == "text"
            )
            return {"itinerary": final_text, "tool_calls": tool_calls_made, "mode": "agentic"}

        messages.append({"role": "assistant", "content": response.content})
        tool_results = []
        for block in response.content:
            if block.type != "tool_use":
                continue
            result = await _run_tool(block.name, block.input)
            tool_calls_made.append({"tool": block.name, "input": block.input})
            tool_results.append({
                "type": "tool_result",
                "tool_use_id": block.id,
                "content": json.dumps(result, default=str),
            })
        messages.append({"role": "user", "content": tool_results})

    return {"itinerary": "Could not complete planning within step limit.", "tool_calls": tool_calls_made, "mode": "agentic"}


async def plan_trip_fallback(request: dict) -> dict:
    """Deterministic tool pipeline used when no ANTHROPIC_API_KEY is configured."""
    origin = request["origin"]
    destination = request["destination"]
    start_date = request["start_date"]
    end_date = request.get("end_date") or start_date
    adults = request.get("adults", 1)
    home_currency = request.get("home_currency")

    tool_calls_made = []

    async def call(name, **kwargs):
        tool_calls_made.append({"tool": name, "input": kwargs})
        try:
            return await TOOLS[name](**kwargs)
        except Exception as e:  # noqa: BLE001 - keep one failing tool from sinking the whole plan
            return {"error": f"{name} failed: {e}"}

    geo = await call("geocode_city", city=destination)
    weather = {"error": "skipped: geocoding failed"}
    if "error" not in geo:
        weather = await call(
            "get_weather_forecast",
            lat=geo["lat"], lon=geo["lon"], start_date=start_date, end_date=end_date,
        )

    flights = await call(
        "search_flights",
        origin=origin, destination=destination,
        departure_date=start_date, return_date=end_date, adults=adults,
    )
    hotels = await call(
        "search_hotels",
        city=destination, check_in=start_date, check_out=end_date, adults=adults,
    )

    budget = None
    if home_currency and flights.get("offers"):
        cheapest = min(flights["offers"], key=lambda o: float(o["price"]))
        budget = await call(
            "convert_currency",
            amount=float(cheapest["price"]), from_currency=cheapest["currency"], to_currency=home_currency,
        )

    itinerary_lines = [
        f"Trip plan: {origin} -> {destination}, {start_date} to {end_date} ({adults} traveler(s))",
        "",
        "## Destination",
        json.dumps(geo, indent=2, default=str),
        "",
        "## Weather forecast",
        json.dumps(weather, indent=2, default=str),
        "",
        "## Flight options",
        json.dumps(flights, indent=2, default=str),
        "",
        "## Hotel options",
        json.dumps(hotels, indent=2, default=str),
    ]
    if budget:
        itinerary_lines += ["", "## Estimated flight cost in home currency", json.dumps(budget, indent=2, default=str)]

    return {
        "itinerary": "\n".join(itinerary_lines),
        "tool_calls": tool_calls_made,
        "mode": "fallback",
        "data": {"geocode": geo, "weather": weather, "flights": flights, "hotels": hotels, "budget": budget},
    }


async def plan_trip(request: dict) -> dict:
    if settings.anthropic_api_key:
        return await plan_trip_with_agent(request)
    return await plan_trip_fallback(request)
