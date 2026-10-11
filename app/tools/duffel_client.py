"""Shared bearer-token client for the Duffel API (flights + hotels search)
— Amadeus's Self-Service sandbox replacement (that was permanently
decommissioned 2026-07-17; see config.py).

Sign up for a free, permanent "test mode" key (no credit card, no time
limit) at https://app.duffel.com/join — the key itself (prefixed
`duffel_test_`) is what puts every request in sandbox mode, there's no
separate flag to set.
"""
import httpx

from app.config import settings

_BASE_HEADERS = {
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "Accept": "application/json",
}


class DuffelNotConfigured(Exception):
    pass


def _headers() -> dict:
    if not settings.duffel_api_key:
        raise DuffelNotConfigured(
            "DUFFEL_API_KEY is not set. Get a free test-mode key at "
            "https://app.duffel.com/join and set it in .env."
        )
    return {**_BASE_HEADERS, "Authorization": f"Bearer {settings.duffel_api_key}"}


async def duffel_post(path: str, body: dict, params: dict | None = None) -> dict:
    async with httpx.AsyncClient(timeout=20) as client:
        resp = await client.post(
            f"{settings.duffel_base_url}{path}", headers=_headers(), json={"data": body}, params=params
        )
        resp.raise_for_status()
        return resp.json()


async def duffel_get(path: str, params: dict) -> dict:
    async with httpx.AsyncClient(timeout=20) as client:
        resp = await client.get(f"{settings.duffel_base_url}{path}", headers=_headers(), params=params)
        resp.raise_for_status()
        return resp.json()


async def suggest_places(query: str, limit: int = 8) -> list[dict]:
    """Every matching city/airport for free-text input ("dubai", "dxb") via
    Duffel's Places Suggestions API — the origin/destination autocomplete
    dropdown's data source (see routers/public.py's places_suggestions).
    A query like "dubai" returns both the CITY (iata_code "DXB", a valid
    search target covering every airport in the metro area) and each
    individual airport, same convention Duffel's own dashboard search
    uses — shown as distinct, separately-selectable rows, not collapsed."""
    data = await duffel_get("/places/suggestions", {"query": query})
    results = []
    for p in (data.get("data") or [])[:limit]:
        iata_code = p.get("iata_code") or p.get("iata_city_code")
        if not iata_code:
            continue
        results.append({
            "iata_code": iata_code,
            "name": p.get("name"),
            "city_name": p.get("city_name"),
            "country_code": p.get("iata_country_code"),
            "type": p.get("type"),
        })
    return results


async def resolve_place(query: str) -> dict | None:
    """Resolves free-text ("Dubai", "Heathrow") to an IATA code + lat/lon
    via Duffel's Places Suggestions API — used by both flights.py (just
    the code) and hotels.py (the coordinates, for the Stays location
    search, and the Popular Destinations map pins built from it). Returns
    None if nothing matches rather than raising, same as the old
    resolve_iata_code's "no results" case.

    A plain city query ("Dubai", "New York") matches its CITY-level entry
    first (iata_code "DXB"/"NYC", covering every airport in the metro
    area) — same convention Duffel's own dashboard search uses, and the
    right pick for `iata_code`/`name` here, since flights.py searches
    with it directly. But a city-level entry carries no coordinates of
    its own (it's an aggregate, not a point), while the very next result
    in the same list is reliably that city's main airport WITH real
    coordinates (e.g. "Dubai" → DXB city, then Dubai International
    Airport). Backfilling latitude/longitude from there — without
    changing which iata_code/name this resolves to — is what makes a
    plain city name usable as a map pin/Stays search location instead of
    silently resolving to "no coordinates" for every ordinary city."""
    data = await duffel_get("/places/suggestions", {"query": query})
    results = data.get("data") or []
    if not results:
        return None
    best = results[0]
    latitude, longitude = best.get("latitude"), best.get("longitude")
    if latitude is None:
        with_coords = next((r for r in results if r.get("latitude") is not None), None)
        if with_coords:
            latitude, longitude = with_coords.get("latitude"), with_coords.get("longitude")
    return {
        "iata_code": best.get("iata_code") or best.get("iata_city_code"),
        "latitude": latitude,
        "longitude": longitude,
        "name": best.get("name"),
    }
