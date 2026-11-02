"""Hotel search via the Duffel Stays API — Amadeus's free sandbox
replacement, see config.py and duffel_client.py.

Test-mode caveat (real Duffel API limitation, not something we can work
around): Duffel's hotel sandbox inventory only exists at one fixed
location (lat -24.38, lon -128.32) — searching real coordinates in test
mode returns nothing. So in test mode this always searches that fixed
location instead of wherever the traveler actually asked about, clearly
labeled via the "note" field. Flights don't have this limitation (see
flights.py) — only Stays' test data is location-locked."""
import logging
from datetime import date, timedelta

import httpx

from app.config import settings
from app.platform import repo
from app.tools.duffel_client import DuffelNotConfigured, duffel_post, resolve_place
from app.tools.search_cache import DEFAULT_TTL_SECONDS, cached_search

logger = logging.getLogger("trip_planner.tools.hotels")

_TEST_MODE_COORDINATES = {"latitude": -24.38, "longitude": -128.32}


def _hotel_cache_key(city: str, check_in: str, check_out: str, adults: int, max_results: int) -> str:
    return f"search:hotel:{city.strip().lower()}:{check_in}:{check_out}:{adults}:{max_results}"


async def search_hotels(
    city: str,
    check_in: str,
    check_out: str,
    adults: int = 1,
    max_results: int = 5,
) -> dict:
    """Search hotel offers in a city for a given date range — Redis-cached
    (see search_cache.cached_search) so the public HTTP endpoints, the
    agentic planner, and WhatsApp all share one cache instead of each
    hitting Duffel fresh."""
    cache_key = _hotel_cache_key(city, check_in, check_out, adults, max_results)
    return await cached_search(
        cache_key,
        lambda: _search_hotels_uncached(city, check_in, check_out, adults, max_results),
        is_cacheable=lambda r: bool(r.get("hotels")) and "mock" not in r,
        ttl_seconds=DEFAULT_TTL_SECONDS,
    )


_DEFAULT_UNAVAILABLE_MESSAGE = "Hotel search is temporarily unavailable. Please check back shortly."


async def _search_hotels_uncached(city: str, check_in: str, check_out: str, adults: int, max_results: int) -> dict:
    # Platform-wide kill switch (see repo.set_provider_status, the admin
    # /admin/providers page) — deliberately returns NO "mock" key when
    # tripped, unlike the exception handlers below: this is an admin
    # choosing to show every traveler a clear "unavailable" message instead
    # of the usual best-effort mock fallback, not a transient API hiccup.
    provider_status = await repo.get_provider_status("duffel_stays")
    if not provider_status["enabled"]:
        return {"error": provider_status.get("message") or _DEFAULT_UNAVAILABLE_MESSAGE, "hotels": []}

    try:
        if settings.duffel_test_mode:
            coordinates = _TEST_MODE_COORDINATES
            radius = 2
            resolved_label = city
        else:
            place = await resolve_place(city)
            if not place or place.get("latitude") is None:
                return {"error": f"Could not resolve a location for {city}"}
            coordinates = {"latitude": place["latitude"], "longitude": place["longitude"]}
            radius = 10
            resolved_label = place.get("name") or city

        data = await duffel_post(
            "/stays/search",
            {
                "location": {"radius": radius, "geographic_coordinates": coordinates},
                "check_in_date": check_in,
                "check_out_date": check_out,
                "guests": [{"type": "adult"} for _ in range(max(1, adults))],
                "rooms": 1,
            },
        )
    except DuffelNotConfigured as e:
        return {"error": str(e), "mock": await _mock_hotels(city, check_in, check_out)}
    except httpx.HTTPStatusError as e:
        # Most notably: Stays is a separately-gated Duffel product (403
        # "This feature is not enabled for your account") — a standing
        # account-level state, not a transient blip, but still something
        # the traveler must get *a* real answer for rather than a 502.
        # Any other live API error degrades the same way: best-effort,
        # never crash the search over an upstream hiccup.
        logger.warning("Duffel Stays search failed (%s), falling back to mock data", e.response.status_code)
        return {
            "error": f"Hotel search unavailable: {e.response.text[:200]}",
            "mock": await _mock_hotels(city, check_in, check_out),
        }
    except httpx.RequestError as e:
        logger.warning("Duffel Stays search request failed: %s", e)
        return {"error": "Hotel search temporarily unavailable.", "mock": await _mock_hotels(city, check_in, check_out)}

    hotels = []
    for result in ((data.get("data") or {}).get("results") or [])[:max_results]:
        accommodation = result.get("accommodation") or {}
        location = accommodation.get("location") or {}
        coords = location.get("geographic_coordinates") or {}
        hotels.append({
            "name": accommodation.get("name"),
            "hotel_id": accommodation.get("id"),
            # Needed to re-fetch this property's live rates right before payment.
            "search_result_id": result.get("id"),
            "price": result.get("cheapest_rate_total_amount"),
            "currency": result.get("cheapest_rate_currency"),
            # Not broken out by room type at search time (that needs a
            # separate per-result "fetch rates" call) — None here, same
            # as Amadeus's optional field, which select_hotel/itinerary
            # already treat as "unspecified" rather than requiring it.
            "room_type": None,
            "rating": accommodation.get("rating"),
            "review_score": accommodation.get("review_score"),
            "review_count": accommodation.get("review_count"),
            "address": (location.get("address") or {}).get("line_one"),
            "latitude": coords.get("latitude"),
            "longitude": coords.get("longitude"),
            "amenities": [a.get("description") for a in (accommodation.get("amenities") or []) if a.get("description")][:8],
            "photo_url": next((p.get("url") for p in (accommodation.get("photos") or []) if p.get("url")), None),
            "detail": _detail_from_accommodation(accommodation),
        })

    result = {"city": resolved_label, "hotels": hotels}
    if settings.duffel_test_mode:
        result["note"] = (
            "Duffel test-mode data — sandbox inventory only exists at one fixed demo "
            "location, not the city actually searched. Switch to a live API key for real per-city results."
        )
    return result


async def revalidate_hotel(hotel: dict) -> tuple[str, float | None]:
    """Re-checks a shown hotel price with the provider (Duffel Stays: fetch
    the search result's CURRENT rates and take the cheapest total).

    Returns (status, live price): 'ok' within BOOKING_PRICE_TOLERANCE_BPS,
    'changed' when it moved more, 'expired' when the result is gone,
    'unavailable' when the provider can't be reached, and 'unverified' for
    sample data or an offer that carries no search result to re-check (the
    caller must then say the rate is confirmed by a person, never imply it
    was checked)."""
    result_id = hotel.get("search_result_id")
    if not result_id or str(hotel.get("hotel_id") or "").upper().startswith("MOCK"):
        return "unverified", None
    try:
        data = await duffel_post(f"/stays/search_results/{result_id}/actions/fetch_all_rates", {})
    except DuffelNotConfigured:
        return "unverified", None
    except httpx.HTTPStatusError as e:
        return ("expired", None) if e.response.status_code == 404 else ("unavailable", None)
    except httpx.RequestError:
        return "unavailable", None
    totals = []
    for room in ((data.get("data") or {}).get("accommodation") or {}).get("rooms") or []:
        for rate in room.get("rates") or []:
            try:
                totals.append(float(rate.get("total_amount")))
            except (TypeError, ValueError):
                continue
    if not totals:
        return "expired", None
    live = min(totals)
    shown = _as_float(hotel.get("price"))
    if shown > 0 and abs(live - shown) / shown * 10_000 > settings.booking_price_tolerance_bps:
        return "changed", live
    return "ok", live


def _as_float(value) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


_MAX_PHOTOS = 12


def _detail_from_accommodation(accommodation: dict) -> dict:
    """The page-only detail for one property, from a Duffel Stays `accommodation` object (search results carry the whole
    object): description, photos, chain/brand, check-in and check-out times, contact, structured address and the full amenity
    list. Field names follow Duffel's Stays documentation and are NOT yet verified against live data (Stays returns 403 for our
    account); every read is defensive so a missing field simply leaves that part of the page out.

    Rooms and rates are not in search results: Duffel returns them from `fetch_all_rates`, so `detail["room"]` is only filled
    for sample data until live rates are wired to the hotel page. The planner and itinerary prompts never see this (see
    `without_detail`), so richer pages cannot raise AI cost."""
    location = accommodation.get("location") or {}
    address = location.get("address") or {}
    info = accommodation.get("check_in_information") or {}
    photos = [{"url": p["url"]} for p in (accommodation.get("photos") or []) if isinstance(p, dict) and p.get("url")][:_MAX_PHOTOS]
    amenities = [
        {"type": a.get("type"), "description": a.get("description")}
        for a in (accommodation.get("amenities") or []) if isinstance(a, dict) and a.get("description")
    ][:30]
    detail = {
        "description": (accommodation.get("description") or "")[:1500] or None,
        "photos": photos,
        "chain": (accommodation.get("chain") or {}).get("name"),
        "brand": (accommodation.get("brand") or {}).get("name"),
        "check_in_after": info.get("check_in_after_time"),
        "check_in_before": info.get("check_in_before_time"),
        "check_out_before": info.get("check_out_before_time"),
        "phone": accommodation.get("phone_number"),
        "email": accommodation.get("email"),
        "address": {
            "line_one": address.get("line_one"), "city": address.get("city_name"), "region": address.get("region"),
            "postal_code": address.get("postal_code"), "country_code": address.get("country_code"),
        },
        "amenities": amenities,
    }
    detail["address"] = {k: v for k, v in detail["address"].items() if v}
    return {k: v for k, v in detail.items() if v not in (None, "", [], {})}


def hotel_for_llm(hotel: dict) -> dict:
    """A hotel without its page-only `detail` (photos, description, rooms): prompts never need it and it costs tokens."""
    return {k: v for k, v in hotel.items() if k != "detail"}


def without_detail(result: dict) -> dict:
    """A hotel search result with `detail` removed from every hotel, live or sample, for anything an LLM will read."""
    out = dict(result)
    if isinstance(out.get("hotels"), list):
        out["hotels"] = [hotel_for_llm(h) for h in out["hotels"]]
    mock = out.get("mock")
    if isinstance(mock, dict) and isinstance(mock.get("hotels"), list):
        out["mock"] = {**mock, "hotels": [hotel_for_llm(h) for h in mock["hotels"]]}
    return out


_MOCK_AMENITIES = [
    ["Free WiFi", "Air conditioning", "24-hour front desk"],
    ["Free WiFi", "Breakfast included", "Fitness centre", "Airport shuttle"],
    ["Free WiFi", "Swimming pool", "Spa", "Room service", "Bar"],
    ["Free WiFi", "Swimming pool", "Spa", "Concierge", "Valet parking", "Private beach"],
]


def _mock_details(city_name: str, check_in: str) -> list[dict]:
    """Sample page detail for the four mock hotels, in the same shape `_detail_from_accommodation` produces for live data
    (plus a `room` block that live data will get from Duffel's rates call). No photos on purpose: invented pictures would be
    misleading, so the page shows its illustrated placeholder with a "sample" note until real photos arrive."""
    try:
        start = date.fromisoformat(check_in)
    except ValueError:
        start = None

    def free_until(days_before: int) -> str | None:
        return f"{(start - timedelta(days=days_before)).isoformat()}T18:00:00" if start else None

    def room(name: str, beds: list[dict], board: str, payment: str, refundable_days: int | None) -> dict:
        cancellation = {"refundable": refundable_days is not None}
        if refundable_days is not None and free_until(refundable_days):
            cancellation["free_until"] = free_until(refundable_days)
        return {"name": name, "beds": beds, "board_type": board, "payment_type": payment, "cancellation": cancellation}

    double, twin, king = {"type": "double", "count": 1}, {"type": "single", "count": 2}, {"type": "king", "count": 1}
    return [
        {
            "description": f"Simple, clean rooms a short walk from the centre of {city_name}. A good base when you plan to spend your days out exploring.",
            "chain": None, "check_in_after": "14:00", "check_out_before": "11:00", "phone": "+1 555 0101",
            "amenities": [{"type": "wifi", "description": a} if a == "Free WiFi" else {"type": None, "description": a} for a in _MOCK_AMENITIES[0]],
            "room": room("Standard room", [double], "room_only", "pay_now", None),
        },
        {
            "description": f"A well-placed, good-value hotel in central {city_name}, with breakfast every morning and a shuttle to the airport.",
            "chain": "Sample Hotels Group", "check_in_after": "15:00", "check_out_before": "11:00", "phone": "+1 555 0102",
            "amenities": [{"type": None, "description": a} for a in _MOCK_AMENITIES[1]],
            "room": room("Standard twin room", [twin], "breakfast", "pay_now", 2),
        },
        {
            "description": f"A polished four-star on {city_name}'s main boulevard with a rooftop pool, spa and bar, close to shopping and dining.",
            "chain": "Sample Hotels Group", "brand": "Grand", "check_in_after": "15:00", "check_in_before": "23:00",
            "check_out_before": "12:00", "phone": "+1 555 0103",
            "amenities": [{"type": None, "description": a} for a in _MOCK_AMENITIES[2]],
            "room": room("Deluxe king room", [king], "breakfast", "pay_now", 2),
        },
        {
            "description": f"All-suite luxury on the {city_name} waterfront: private terraces, a spa, a private beach and a concierge who plans the days for you.",
            "chain": "Sample Resorts", "brand": "Luxury Suites", "check_in_after": "15:00", "check_out_before": "12:00", "phone": "+1 555 0104",
            "amenities": [{"type": None, "description": a} for a in _MOCK_AMENITIES[3]],
            "room": room("One-bedroom suite", [king], "half_board", "pay_now", 7),
        },
    ]


async def _mock_hotels(city: str, check_in: str, check_out: str) -> dict:
    """Illustrative fallback used only when Duffel credentials are absent
    (or Stays isn't yet enabled on the account, see search_hotels above) —
    four options spanning price and rating, so select_hotel (app/agents/
    selection.py) has a real "cheapest vs. top-rated" choice to present,
    and the hotel detail page / map has real-enough data (a genuine city
    centre point, scattered pins around it) to be fully usable before any
    live provider is connected."""
    name = city.title()
    # A real city centre via Duffel's free (non-gated) Places lookup, so
    # the map centres correctly even for entirely mock listings — falls
    # back to no coordinates (map just doesn't render) if the place can't
    # be resolved, e.g. DUFFEL_API_KEY is also unset.
    center = None
    try:
        place = await resolve_place(city)
        if place and place.get("latitude") is not None:
            center = (place["latitude"], place["longitude"])
    except Exception:  # noqa: BLE001 — the mock must render even if this lookup fails
        logger.debug("mock hotel geocoding failed for %r", city, exc_info=True)

    offsets = [(0.004, -0.006), (-0.003, 0.005), (0.006, 0.003), (-0.005, -0.004)]
    hotels = [
        {
            "name": f"Budget Inn {name}", "hotel_id": "MOCK1", "price": "79.00", "currency": "USD",
            "room_type": "STANDARD", "rating": "3", "review_score": 7.2, "review_count": 412,
            "address": f"12 Market Street, {name}", "amenities": _MOCK_AMENITIES[0], "photo_url": None,
        },
        {
            "name": f"Central Hotel {name}", "hotel_id": "MOCK2", "price": "120.00", "currency": "USD",
            "room_type": "STANDARD", "rating": "3.5", "review_score": 8.0, "review_count": 896,
            "address": f"45 Central Avenue, {name}", "amenities": _MOCK_AMENITIES[1], "photo_url": None,
        },
        {
            "name": f"{name} Grand Plaza", "hotel_id": "MOCK3", "price": "185.00", "currency": "USD",
            "room_type": "DELUXE", "rating": "4.2", "review_score": 8.9, "review_count": 1530,
            "address": f"8 Plaza Boulevard, {name}", "amenities": _MOCK_AMENITIES[2], "photo_url": None,
        },
        {
            "name": f"{name} Luxury Suites", "hotel_id": "MOCK4", "price": "265.00", "currency": "USD",
            "room_type": "SUITE", "rating": "4.8", "review_score": 9.4, "review_count": 2108,
            "address": f"1 Harbourfront Drive, {name}", "amenities": _MOCK_AMENITIES[3], "photo_url": None,
        },
    ]
    for hotel, (dlat, dlng) in zip(hotels, offsets):
        if center:
            hotel["latitude"] = center[0] + dlat
            hotel["longitude"] = center[1] + dlng
        else:
            hotel["latitude"] = None
            hotel["longitude"] = None

    for hotel, extra in zip(hotels, _mock_details(name, check_in)):
        hotel["detail"] = extra

    return {
        "note": "Sample data — configure DUFFEL_API_KEY for test-mode prices (free, see https://app.duffel.com/join).",
        "hotels": hotels,
    }
