"""Geocoding + place lookup via OpenStreetMap Nominatim (free, no API key)."""
import httpx
from app.tools.http import new_client

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
# Nominatim's usage policy wants a distinctive User-Agent identifying the
# app; it now actively 403s the placeholder "example.com" contact that was
# here before (confirmed live against the real API) rather than silently
# ignoring it. Set a real contact URL/email here if you have one — Nominatim
# prefers it for high-volume use — this is deliberately just a distinctive
# app identifier, not a fabricated contact.
HEADERS = {"User-Agent": "PlanToTravel-TripPlanner/1.0"}


async def geocode_city(city: str) -> dict:
    """Resolve a free-text place name to lat/lon + display name."""
    params = {"q": city, "format": "json", "limit": 1, "addressdetails": 1}
    try:
        async with new_client(timeout=15) as client:
            resp = await client.get(NOMINATIM_URL, params=params, headers=HEADERS)
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPError as e:
        return {"error": f"Geocoding service unavailable: {e}"}

    if not data:
        return {"error": f"Could not find location: {city}"}

    place = data[0]
    return {
        "query": city,
        "display_name": place.get("display_name"),
        "lat": float(place["lat"]),
        "lon": float(place["lon"]),
        "country": place.get("address", {}).get("country"),
        "country_code": (place.get("address", {}).get("country_code") or "").upper(),
    }
