"""Weather forecast via Open-Meteo (free, no API key)."""
import logging
from datetime import date, timedelta

import httpx
from app.tools.http import new_client

logger = logging.getLogger("trip_planner.tools.weather")

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

# Open-Meteo's free forecast endpoint only covers roughly the next 16 days
# from today — requesting further out 400s. Kept one day under the observed
# live limit as a safety margin.
MAX_FORECAST_DAYS_AHEAD = 15

# When the travel dates are entirely out of forecast range, show this many
# of the nearest upcoming days as a "preview" instead of nothing at all.
NEAREST_PREVIEW_DAYS = 5

WEATHER_CODES = {
    0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Depositing rime fog",
    51: "Light drizzle", 53: "Moderate drizzle", 55: "Dense drizzle",
    61: "Slight rain", 63: "Moderate rain", 65: "Heavy rain",
    71: "Slight snow", 73: "Moderate snow", 75: "Heavy snow",
    80: "Rain showers", 81: "Moderate rain showers", 82: "Violent rain showers",
    95: "Thunderstorm", 96: "Thunderstorm with hail",
}


def _preview_note() -> str:
    return (
        f"Your travel dates are more than {MAX_FORECAST_DAYS_AHEAD} days away, "
        "too far out for an exact forecast yet — here's the nearest available "
        "outlook instead so you're not left with nothing. Check back closer to "
        "the trip for the real conditions on your actual dates."
    )


def _partial_range_note() -> str:
    return (
        f"Forecast only covers the next {MAX_FORECAST_DAYS_AHEAD} days — the "
        "later part of the trip is too far out to forecast yet."
    )


async def _fetch_range(lat: float, lon: float, start_date: str, end_date: str) -> dict | None:
    """Raw Open-Meteo call for a date range already known to be within the
    forecastable window. Returns None (instead of raising) on any rejection
    from the API, so callers can fall back gracefully."""
    params = {
        "latitude": lat,
        "longitude": lon,
        "start_date": start_date,
        "end_date": end_date,
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum,weathercode",
        "timezone": "auto",
    }
    async with new_client(timeout=15) as client:
        resp = await client.get(FORECAST_URL, params=params)
        try:
            resp.raise_for_status()
        except httpx.HTTPStatusError:
            logger.warning("Open-Meteo rejected forecast request: %s", resp.text[:300])
            return None
        data = resp.json()

    daily = data.get("daily", {})
    days = []
    for i, day in enumerate(daily.get("time", [])):
        code = daily["weathercode"][i]
        days.append({
            "date": day,
            "temp_max_c": daily["temperature_2m_max"][i],
            "temp_min_c": daily["temperature_2m_min"][i],
            "precipitation_mm": daily["precipitation_sum"][i],
            "condition": WEATHER_CODES.get(code, "Unknown"),
        })
    return {"days": days}


async def get_weather_forecast(lat: float, lon: float, start_date: str, end_date: str) -> dict:
    """Daily forecast (temp, precipitation, conditions) for a date range.

    Open-Meteo's free tier can't forecast far-future dates. Rather than
    surfacing a raw HTTP error — or an empty, dead-end "come back later"
    message — for the very common "trip is a few weeks out" case, this:
    - clamps the request to the supported window when the range only
      partially overlaps it, with a note about the truncation;
    - falls back to the nearest ``NEAREST_PREVIEW_DAYS`` upcoming days,
      clearly labeled as a preview (not the actual travel-date forecast),
      when the whole range is out of reach.
    """
    today = date.today()
    horizon = today + timedelta(days=MAX_FORECAST_DAYS_AHEAD)

    try:
        start = date.fromisoformat(start_date)
        end = date.fromisoformat(end_date)
    except ValueError:
        start = end = None

    if start and start > horizon:
        preview_end = today + timedelta(days=NEAREST_PREVIEW_DAYS - 1)
        result = await _fetch_range(lat, lon, today.isoformat(), preview_end.isoformat())
        if result is None:
            return {"days": [], "note": _preview_note()}
        result["note"] = _preview_note()
        result["preview"] = True
        return result

    effective_end_date = end_date
    range_note = None
    if end and end > horizon:
        effective_end_date = horizon.isoformat()
        range_note = _partial_range_note()

    result = await _fetch_range(lat, lon, start_date, effective_end_date)
    if result is None:
        return {"days": [], "note": range_note or _preview_note()}
    if range_note:
        result["note"] = range_note
    return result
