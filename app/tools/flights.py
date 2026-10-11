"""Flight search via the Duffel Flights API ("Offer Requests") — Amadeus's
free sandbox replacement, see config.py and duffel_client.py."""
import asyncio
import logging
from datetime import datetime, timezone

import httpx

from app.config import settings
from app.tools.duffel_client import DuffelNotConfigured, duffel_post, resolve_place
from app.tools.search_cache import cached_search

logger = logging.getLogger("trip_planner.tools.flights")

_CABIN_CLASSES = ["economy", "premium_economy", "business"]


async def resolve_iata_code(keyword: str) -> str | None:
    """Look up an IATA city/airport code from a free-text city name."""
    place = await resolve_place(keyword)
    return place["iata_code"] if place else None


def _itinerary_key(offer: dict) -> str:
    """Identifies "the same physical flight(s)" independent of cabin/fare —
    same carrier, flight number and departure time on every slice. Two
    offers sharing this key are the same journey sold at different fare
    brands/cabins (see get_fare_options), not two different flights."""
    parts = []
    for slice_ in offer.get("slices", []):
        for seg in slice_.get("segments", []):
            carrier = (seg.get("marketing_carrier") or {}).get("iata_code", "")
            parts.append(f"{carrier}{seg.get('marketing_carrier_flight_number', '')}@{seg.get('departing_at', '')}")
    return "|".join(parts)


def _transform_offer(offer: dict) -> dict:
    itineraries = []
    for slice_ in offer.get("slices", []):
        segments = [
            {
                "from": seg["origin"]["iata_code"],
                "to": seg["destination"]["iata_code"],
                "from_country": seg["origin"].get("iata_country_code"),
                "to_country": seg["destination"].get("iata_country_code"),
                "departure": seg["departing_at"],
                "arrival": seg["arriving_at"],
                "carrier": (seg.get("marketing_carrier") or {}).get("iata_code", ""),
                "carrier_name": (seg.get("marketing_carrier") or {}).get("name", ""),
                # Duffel's real airline logo (SVG, transparent background,
                # designed for a light surface) — None for a carrier Duffel
                # doesn't have logo art for, which the frontend falls back
                # to its existing text-code badge for, same as today.
                "carrier_logo_url": (seg.get("marketing_carrier") or {}).get("logo_symbol_url"),
                "flight_number": seg.get("marketing_carrier_flight_number", ""),
                "aircraft": (seg.get("aircraft") or {}).get("name"),
            }
            for seg in slice_.get("segments", [])
        ]
        # Duffel's slice.duration is already ISO 8601 ("PT2H30M"), same
        # convention Amadeus used — app/agents/selection.py's
        # _duration_minutes parses this exact format for "fastest"
        # ranking, so it's passed through unchanged, not reformatted.
        itineraries.append({"duration": slice_.get("duration", ""), "segments": segments})

    first_slice = (offer.get("slices") or [{}])[0]
    first_segment_passengers = (first_slice.get("segments") or [{}])[0].get("passengers") or [{}]
    first_passenger = first_segment_passengers[0]
    conditions = offer.get("conditions") or {}
    change = conditions.get("change_before_departure") or {}
    refund = conditions.get("refund_before_departure") or {}

    return {
        "offer_id": offer.get("id"),
        # One Duffel passenger_id per traveler, in search order — Order
        # creation (flights.create_order) must reference these exact ids,
        # not arbitrary ones, to say "this passenger detail is for this
        # specific seat on this specific offer".
        "passenger_ids": [p.get("passenger_id") for p in first_segment_passengers if p.get("passenger_id")],
        "price": offer.get("total_amount"),
        "currency": offer.get("total_currency"),
        "itineraries": itineraries,
        "itinerary_key": _itinerary_key(offer),
        "fare_brand_name": first_slice.get("fare_brand_name"),
        "cabin_class": first_passenger.get("cabin_class"),
        "cabin_class_marketing_name": first_passenger.get("cabin_class_marketing_name"),
        "changeable": change.get("allowed", False),
        "change_fee": change.get("penalty_amount"),
        "refundable": refund.get("allowed", False),
        "refund_fee": refund.get("penalty_amount"),
        "fee_currency": change.get("penalty_currency") or refund.get("penalty_currency"),
        "passport_required": bool(offer.get("passenger_identity_documents_required")),
        "expires_at": offer.get("expires_at"),
    }


def _dedupe_cheapest_per_itinerary(offers: list[dict]) -> list[dict]:
    """The raw search can return dozens of offers (every fare brand on
    every matching flight) — the results LIST shows one row per distinct
    physical flight (its cheapest fare), with the other fare brands for
    that same flight surfaced on the fare-options step (get_fare_options)
    instead of flooding the list."""
    best: dict[str, dict] = {}
    for offer in offers:
        key = offer["itinerary_key"]
        existing = best.get(key)
        if existing is None or _price_float(offer) < _price_float(existing):
            best[key] = offer
    return list(best.values())


def _price_float(offer: dict) -> float:
    try:
        return float(offer["price"])
    except (TypeError, ValueError, KeyError):
        return float("inf")


def _build_passengers(adults: int, children: int = 0, infants: int = 0) -> list[dict]:
    """Duffel has no literal "child"/"infant" passenger type — it infers the
    fare-eligible age band from an `age` instead (infant: under 2, child:
    2-11, adult: 12+), see
    https://duffel.com/docs/api/overview/key-concepts#passengers. The search
    step only collects *counts* per band (not each traveler's exact age —
    that's collected at checkout, see FlightCheckoutView), so each band is
    represented here by one age squarely inside it."""
    passengers = [{"type": "adult"} for _ in range(max(1, adults))]
    passengers += [{"age": 8} for _ in range(max(0, children))]
    passengers += [{"age": 1} for _ in range(max(0, infants))]
    return passengers


def _flight_cache_key(origin: str, destination: str, departure_date: str, return_date: str | None,
                       adults: int, children: int, infants: int, cabin_class: str, max_results: int) -> str:
    return (
        f"search:flight:{origin.strip().upper()}:{destination.strip().upper()}:{departure_date}:"
        f"{return_date or '-'}:{adults}:{children}:{infants}:{cabin_class}:{max_results}"
    )


# Same route+dates+passengers searched twice (very common — a traveler
# re-opening results, two travelers on the same route, the agentic
# planner and the web widget both searching it independently, "Top
# searches" preview cards) shouldn't re-hit Duffel every time. This is a
# ceiling, not a promise of freshness — flight prices are live quotes,
# not stable facts, so staleness risk doesn't track how far away the
# travel date is. Booking never trusts this cache: the fare-options step
# (get_fare_options) always makes its own fresh, uncached Duffel call
# before checkout, so a cache hit can only ever make the results LIST
# briefly stale, never a broken/un-bookable checkout.
_SEARCH_CACHE_TTL_SECONDS = 30 * 60


def _flight_cache_ttl(result: dict) -> int:
    """Caps _SEARCH_CACHE_TTL_SECONDS at the soonest `expires_at` among
    this search's own returned offers, so a cache hit never serves an
    offer_id past the point Duffel itself already considers it
    unbookable (~30min after a search, create_order would otherwise fail
    at checkout with an expired-offer error). Returns 0 (don't cache) if
    every offer is already past its expiry by the time we're about to
    cache it."""
    now = datetime.now(timezone.utc)
    soonest: datetime | None = None
    for offer in result.get("offers", []):
        raw = offer.get("expires_at")
        if not raw:
            continue
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            continue
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        if soonest is None or dt < soonest:
            soonest = dt
    if soonest is None:
        return _SEARCH_CACHE_TTL_SECONDS
    seconds_until_expiry = int((soonest - now).total_seconds())
    return max(0, min(_SEARCH_CACHE_TTL_SECONDS, seconds_until_expiry))


async def search_flights(
    origin: str,
    destination: str,
    departure_date: str,
    return_date: str | None = None,
    adults: int = 1,
    children: int = 0,
    infants: int = 0,
    cabin_class: str = "economy",
    max_results: int = 5,
) -> dict:
    """Search flight offers (origin/destination may be city names or IATA
    codes) — Redis-cached (see search_cache.cached_search) so the public
    HTTP endpoints, the agentic planner, and WhatsApp (which runs the same
    planner) all share one cache instead of each hitting Duffel fresh."""
    cache_key = _flight_cache_key(origin, destination, departure_date, return_date, adults, children, infants, cabin_class, max_results)
    return await cached_search(
        cache_key,
        lambda: _search_flights_uncached(origin, destination, departure_date, return_date, adults, children, infants, cabin_class, max_results),
        is_cacheable=lambda r: bool(r.get("offers")) and "mock" not in r,
        ttl_seconds=_flight_cache_ttl,
    )


async def _search_flights_uncached(
    origin: str,
    destination: str,
    departure_date: str,
    return_date: str | None,
    adults: int,
    children: int,
    infants: int,
    cabin_class: str,
    max_results: int,
) -> dict:
    try:
        origin_code = origin if len(origin) == 3 and origin.isalpha() else await resolve_iata_code(origin)
        dest_code = destination if len(destination) == 3 and destination.isalpha() else await resolve_iata_code(destination)

        if not origin_code or not dest_code:
            return {"error": f"Could not resolve airport codes for {origin} -> {destination}"}

        passengers = _build_passengers(adults, children, infants)
        raw_offers = await _search_offers(origin_code, dest_code, departure_date, return_date, passengers, cabin_class)
    except DuffelNotConfigured as e:
        return {"error": str(e), "mock": _mock_flights(origin, destination, departure_date, return_date)}
    except httpx.HTTPStatusError as e:
        logger.warning("Duffel flight search failed (%s), falling back to mock data", e.response.status_code)
        return {"error": f"Flight search unavailable: {e.response.text[:200]}", "mock": _mock_flights(origin, destination, departure_date, return_date)}
    except httpx.RequestError as e:
        logger.warning("Duffel flight search request failed: %s", e)
        return {"error": "Flight search temporarily unavailable.", "mock": _mock_flights(origin, destination, departure_date, return_date)}

    offers = _dedupe_cheapest_per_itinerary([_transform_offer(o) for o in raw_offers])[:max_results]

    result = {"origin": origin_code, "destination": dest_code, "offers": offers}
    if settings.duffel_test_mode:
        # Real route, but a simulated "Duffel Airways" offer at a fake
        # price — Duffel's test mode accepts any real IATA pair for
        # flights (unlike hotels, see hotels.py), it just never talks to
        # real airlines. Surfaced so an agent/traveler never mistakes this
        # for a live fare.
        result["note"] = "Duffel test-mode data (simulated offers, not live prices) — switch to a live API key for real fares."
    return result


async def _search_offers(
    origin_code: str, dest_code: str, departure_date: str, return_date: str | None, passengers: list[dict], cabin_class: str,
) -> list[dict]:
    slices = [{"origin": origin_code.upper(), "destination": dest_code.upper(), "departure_date": departure_date}]
    if return_date:
        slices.append({"origin": dest_code.upper(), "destination": origin_code.upper(), "departure_date": return_date})
    data = await duffel_post(
        "/air/offer_requests",
        {"slices": slices, "passengers": passengers, "cabin_class": cabin_class},
        params={"return_offers": "true"},
    )
    return (data.get("data") or {}).get("offers") or []


async def get_fare_options(
    origin: str, destination: str, departure_date: str, return_date: str | None, adults: int, itinerary_key: str,
    children: int = 0, infants: int = 0,
) -> list[dict]:
    """All fare brands/cabins available for one specific physical flight
    (matched by itinerary_key, from a search_flights result) — the "Fare
    options" step between picking a flight and checking out. Economy-only
    search can't surface Premium Economy/Business fares for the same
    flight (cabin_class is a request param, not a result filter), so this
    searches all three cabins in parallel and keeps only offers for the
    exact same flight(s)."""
    origin_code = origin if len(origin) == 3 and origin.isalpha() else await resolve_iata_code(origin)
    dest_code = destination if len(destination) == 3 and destination.isalpha() else await resolve_iata_code(destination)
    if not origin_code or not dest_code:
        return []

    passengers = _build_passengers(adults, children, infants)
    results = await asyncio.gather(
        *(_search_offers(origin_code, dest_code, departure_date, return_date, passengers, cabin) for cabin in _CABIN_CLASSES),
        return_exceptions=True,
    )
    seen_offer_ids: set[str] = set()
    fares = []
    for cabin_offers in results:
        if isinstance(cabin_offers, BaseException):
            continue
        for raw in cabin_offers:
            if _itinerary_key(raw) != itinerary_key:
                continue
            transformed = _transform_offer(raw)
            if transformed["offer_id"] in seen_offer_ids:
                continue
            seen_offer_ids.add(transformed["offer_id"])
            fares.append(transformed)
    fares.sort(key=_price_float)
    return fares


async def create_order(offer_id: str, passenger_ids: list[str], passengers: list[dict], amount: str, currency: str) -> dict:
    """Creates a REAL Duffel order — an actual PNR, even in test mode (test
    mode just means it's "Duffel Airways" and the payment draws from an
    unlimited fake balance, not that the order itself is fake). Called
    once Stripe payment has succeeded, never before (see
    routers/stripe_webhook.py) — Duffel offers expire in ~30 minutes, so
    attempting this before payment risks booking against a stale offer_id
    for someone who hasn't actually paid.

    `passenger_ids` are Duffel's own ids from the search offer (see
    _transform_offer's passenger_ids) — order creation must reference
    these, not arbitrary ones, to say which traveler detail is for which
    seat. `passengers` are what the traveler entered at checkout, same
    order. Raises httpx.HTTPStatusError on failure (e.g. the offer
    expired, or a validation error) — the caller (stripe_webhook.py)
    handles that as "payment succeeded but booking failed", never silently."""
    payload_passengers = []
    for pid, p in zip(passenger_ids, passengers):
        entry = {
            "id": pid,
            "title": p["title"],
            "gender": p["gender"],
            "given_name": p["given_name"],
            "family_name": p["family_name"],
            "born_on": p["born_on"],
            "email": p["email"],
            "phone_number": p["phone_number"],
        }
        if p.get("passport_number"):
            entry["identity_documents"] = [{
                "type": "passport",
                "unique_identifier": p["passport_number"],
                "expires_on": p.get("passport_expiry"),
                "issuing_country_code": p.get("passport_country"),
            }]
        payload_passengers.append(entry)

    data = await duffel_post("/air/orders", {
        "type": "instant",
        "selected_offers": [offer_id],
        "payments": [{"type": "balance", "amount": amount, "currency": currency}],
        "passengers": payload_passengers,
    })
    return data.get("data") or {}


def _mock_itinerary(origin: str, destination: str, date: str, dep_time: str, arr_time: str,
                     carrier: str, carrier_name: str, flight_number: str, aircraft: str, duration: str) -> dict:
    return {
        "duration": duration,
        "segments": [{
            "from": origin, "to": destination,
            "departure": f"{date}T{dep_time}:00", "arrival": f"{date}T{arr_time}:00",
            "carrier": carrier, "carrier_name": carrier_name, "flight_number": flight_number, "aircraft": aircraft,
        }],
    }


def _mock_flights(origin: str, destination: str, departure_date: str, return_date: str | None) -> dict:
    """Illustrative fallback used only when Duffel credentials are absent —
    three offers with deliberately different price/duration tradeoffs, so
    select_flight (app/agents/selection.py) has a real choice to present
    (cheapest vs. fastest vs. a nonstop-but-pricier middle option) instead
    of a single-option auto-pick. Each offer gets a return itinerary too
    when `return_date` is given — a round-trip request must not silently
    turn into one-way data just because Duffel isn't configured."""
    # (carrier, carrier_name, flight_number, aircraft, outbound dep/arr, duration)
    specs = [
        ("XX", "Sample Air", "482", "Boeing 777-300ER", "06:10", "17:30", "PT11H20M"),
        ("AB", "Alpha Airways", "123", "Airbus A350-900", "09:00", "17:15", "PT8H15M"),
        ("CD", "Crest Direct", "917", "Boeing 787-9", "14:45", "20:55", "PT6H10M"),
    ]
    prices = ["249.00", "412.50", "589.00"]
    fare_brands = ["Basic", "Standard", "Flex"]
    cabins = [("economy", "Economy"), ("economy", "Economy"), ("premium_economy", "Premium Economy")]
    conditions = [
        (False, None, False, None, None),
        (True, "45.00", False, None, "USD"),
        (True, "0.00", True, "0.00", "USD"),
    ]

    offers = []
    for i, (carrier, carrier_name, flight_number, aircraft, dep, arr, duration) in enumerate(specs, start=1):
        changeable, change_fee, refundable, refund_fee, fee_currency = conditions[i - 1]
        cabin_class, cabin_marketing = cabins[i - 1]
        itineraries = [_mock_itinerary(origin, destination, departure_date, dep, arr, carrier, carrier_name, flight_number, aircraft, duration)]
        if return_date:
            itineraries.append(
                _mock_itinerary(destination, origin, return_date, dep, arr, carrier, carrier_name, flight_number, aircraft, duration)
            )
        offers.append({
            "offer_id": f"mock-{i}", "price": prices[i - 1], "currency": "USD",
            "itinerary_key": f"MOCK{i}@{departure_date}", "fare_brand_name": fare_brands[i - 1],
            "cabin_class": cabin_class, "cabin_class_marketing_name": cabin_marketing,
            "changeable": changeable, "change_fee": change_fee, "refundable": refundable, "refund_fee": refund_fee,
            "fee_currency": fee_currency, "passport_required": False, "expires_at": None,
            "itineraries": itineraries,
        })

    return {
        "note": "Sample data — configure DUFFEL_API_KEY for test-mode prices (free, see https://app.duffel.com/join).",
        "offers": offers,
    }
