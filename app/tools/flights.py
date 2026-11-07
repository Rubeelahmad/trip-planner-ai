"""Flight search via the Duffel Flights API ("Offer Requests") — Amadeus's
free sandbox replacement, see config.py and duffel_client.py."""
import asyncio
import logging
from datetime import datetime, timezone

import httpx

from app.config import settings
from app.platform import repo
from app.tools.duffel_client import DuffelNotConfigured, duffel_get, duffel_post, resolve_place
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
                # Duffel's segment id — what an extra-baggage service's
                # segment_ids refer to, so checkout can say which leg a bag is for.
                "id": seg.get("id"),
                "from": seg["origin"]["iata_code"],
                "to": seg["destination"]["iata_code"],
                "from_country": seg["origin"].get("iata_country_code"),
                "to_country": seg["destination"].get("iata_country_code"),
                # Duffel returns these as plain strings ("B", "5") when the
                # airport actually has named terminals, null otherwise —
                # never guessed/defaulted here.
                "origin_terminal": seg.get("origin_terminal"),
                "destination_terminal": seg.get("destination_terminal"),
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
                # The baggage allowance INCLUDED in the fare for this leg
                # (Duffel's segment.passengers[].baggages — {type, quantity},
                # no weight given, so none is invented here) — distinct from
                # baggage_services below, which is PURCHASABLE extra baggage.
                # Taken from the first passenger as representative, same
                # convention as cabin_class/fare_brand_name further down.
                "included_baggage": (seg.get("passengers") or [{}])[0].get("baggages") or [],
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
        # The fare/tax split behind that total — for the checkout page's
        # price breakdown (Fare / Fare taxes / Total), not used for any
        # calculation (booking_pricing.py's markup/fee always apply to
        # the combined total_amount, not to base_amount alone).
        "base_price": offer.get("base_amount"),
        "tax_price": offer.get("tax_amount"),
        "itineraries": itineraries,
        "baggage_services": _transform_baggage_services(offer.get("available_services") or []),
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
        # Whether Duffel will let this specific offer be booked as a "hold"
        # order (space+price held, paid later) instead of paid immediately
        # — see the "Holding Orders and Paying Later" guide. False for most
        # offers; only ever true/false per Duffel's own per-offer answer,
        # never inferred or assumed by this app.
        "requires_instant_payment": (offer.get("payment_requirements") or {}).get("requires_instant_payment", True),
        "payment_required_by": (offer.get("payment_requirements") or {}).get("payment_required_by"),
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


# Duffel's own default for an offer request with no `max_connections`: at
# most one connection per slice (verified against its API — omitting the
# field returns exactly the same offers as max_connections=1).
DEFAULT_MAX_STOPS = 1
VALID_MAX_STOPS = (0, 1, 2)


def _is_nonstop(offer: dict) -> bool:
    return all(len(itin.get("segments") or []) <= 1 for itin in offer.get("itineraries") or [])


def _select_results(offers: list[dict], max_results: int) -> list[dict]:
    """Which offers make the results list. Duffel returns them in no
    particular price order, so a plain `[:max_results]` could drop the
    cheapest fare — and nonstop flights, usually a small minority of a
    route's offers, are the ones travelers most want to see. So: always
    include the cheapest nonstop flights (up to half the list), fill the
    rest with the cheapest of everything else, and return the lot sorted
    by price."""
    ranked = sorted(offers, key=_price_float)
    if len(ranked) <= max_results:
        return ranked
    nonstop = [o for o in ranked if _is_nonstop(o)]
    reserved = nonstop[: max(1, max_results // 2)]
    chosen = {id(o) for o in reserved}
    rest = [o for o in ranked if id(o) not in chosen][: max_results - len(reserved)]
    return sorted(reserved + rest, key=_price_float)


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
                       adults: int, children: int, infants: int, cabin_class: str, max_results: int,
                       max_stops: int = DEFAULT_MAX_STOPS) -> str:
    return (
        f"search:flight:{origin.strip().upper()}:{destination.strip().upper()}:{departure_date}:"
        f"{return_date or '-'}:{adults}:{children}:{infants}:{cabin_class}:{max_results}:s{max_stops}"
    )


# Same route+dates+passengers searched twice (very common — a traveler
# re-opening results, two travelers on the same route, the agentic
# planner and the web widget both searching it independently, "Top
# searches" preview cards) shouldn't re-hit Duffel every time. This is a
# ceiling, not a promise of freshness — flight prices are live quotes,
# not stable facts, so staleness risk doesn't track how far away the
# travel date is. get_fare_options uses this same cache (its own TTL is
# likewise capped at the soonest fare's expires_at, see
# _soonest_expiry_ttl) — booking correctness still doesn't depend on
# freshness here either way, because book_flight's own revalidation
# (_revalidate_flight_offer in routers/public.py) always re-fetches the
# chosen offer from Duffel immediately before charging anyone, whether
# its offer_id came from a cache hit or a live call. A cache hit can only
# ever make the results list or fare-options briefly stale, never a
# broken/un-bookable checkout — a stale/expired offer_id just fails that
# revalidation with a clear "this fare has expired" instead.
_SEARCH_CACHE_TTL_SECONDS = 30 * 60


def _soonest_expiry_ttl(offers: list[dict]) -> int:
    """Caps _SEARCH_CACHE_TTL_SECONDS at the soonest `expires_at` among a
    batch of transformed offers, so a cache hit never serves an offer_id
    past the point Duffel itself already considers it unbookable (~30min
    after a search, create_order would otherwise fail at checkout with an
    expired-offer error). Returns 0 (don't cache) if every offer is
    already past its expiry by the time we're about to cache it. Shared
    by search_flights' and get_fare_options' cache TTLs."""
    now = datetime.now(timezone.utc)
    soonest: datetime | None = None
    for offer in offers:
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


def _flight_cache_ttl(result: dict) -> int:
    return _soonest_expiry_ttl(result.get("offers", []))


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
    max_stops: int | None = None,
) -> dict:
    """Search flight offers (origin/destination may be city names or IATA
    codes). `max_stops` (0 = nonstop only, 1, 2) is passed to Duffel as
    `max_connections`; None means Duffel's own default (see
    DEFAULT_MAX_STOPS). Redis-cached (see search_cache.cached_search) so the public
    HTTP endpoints, the agentic planner, and WhatsApp (which runs the same
    planner) all share one cache instead of each hitting Duffel fresh."""
    stops = DEFAULT_MAX_STOPS if max_stops not in VALID_MAX_STOPS else max_stops
    cache_key = _flight_cache_key(origin, destination, departure_date, return_date, adults, children, infants, cabin_class, max_results, stops)
    return await cached_search(
        cache_key,
        lambda: _search_flights_uncached(origin, destination, departure_date, return_date, adults, children, infants, cabin_class, max_results, stops),
        is_cacheable=lambda r: bool(r.get("offers")) and "mock" not in r,
        ttl_seconds=_flight_cache_ttl,
    )


_DEFAULT_UNAVAILABLE_MESSAGE = "Flight search is temporarily unavailable. Please check back shortly."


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
    max_stops: int = DEFAULT_MAX_STOPS,
) -> dict:
    # Platform-wide kill switch (see repo.set_provider_status, the admin
    # /admin/providers page) — deliberately returns NO "mock" key when
    # tripped, unlike the exception handlers below: this is an admin
    # choosing to show every traveler a clear "unavailable" message instead
    # of the usual best-effort mock fallback, not a transient API hiccup.
    # Mirrors hotels.py's identical "duffel_stays" check.
    provider_status = await repo.get_provider_status("duffel_flights")
    if not provider_status["enabled"]:
        return {"error": provider_status.get("message") or _DEFAULT_UNAVAILABLE_MESSAGE, "offers": []}

    try:
        origin_code = origin if len(origin) == 3 and origin.isalpha() else await resolve_iata_code(origin)
        dest_code = destination if len(destination) == 3 and destination.isalpha() else await resolve_iata_code(destination)

        if not origin_code or not dest_code:
            return {"error": f"Could not resolve airport codes for {origin} -> {destination}"}

        passengers = _build_passengers(adults, children, infants)
        raw_offers = await _search_offers(origin_code, dest_code, departure_date, return_date, passengers, cabin_class, max_stops)
    except DuffelNotConfigured as e:
        return {"error": str(e), "mock": _mock_flights(origin, destination, departure_date, return_date)}
    except httpx.HTTPStatusError as e:
        logger.warning("Duffel flight search failed (%s), falling back to mock data", e.response.status_code)
        return {"error": f"Flight search unavailable: {e.response.text[:200]}", "mock": _mock_flights(origin, destination, departure_date, return_date)}
    except httpx.RequestError as e:
        logger.warning("Duffel flight search request failed: %s", e)
        return {"error": "Flight search temporarily unavailable.", "mock": _mock_flights(origin, destination, departure_date, return_date)}

    distinct = _dedupe_cheapest_per_itinerary([_transform_offer(o) for o in raw_offers])
    offers = _select_results(distinct, max_results)

    result = {
        "origin": origin_code, "destination": dest_code, "offers": offers,
        # Counts BEFORE the list is trimmed, so the UI can say "10 of 37 flights".
        "total_found": len(distinct),
        "nonstop_found": sum(1 for o in distinct if _is_nonstop(o)),
    }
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
    max_stops: int | None = None,
) -> list[dict]:
    slices = [{"origin": origin_code.upper(), "destination": dest_code.upper(), "departure_date": departure_date}]
    if return_date:
        slices.append({"origin": dest_code.upper(), "destination": origin_code.upper(), "departure_date": return_date})
    body: dict = {"slices": slices, "passengers": passengers, "cabin_class": cabin_class}
    if max_stops in VALID_MAX_STOPS:
        body["max_connections"] = max_stops
    data = await duffel_post("/air/offer_requests", body, params={"return_offers": "true"})
    return (data.get("data") or {}).get("offers") or []


def _fare_options_cache_key(origin: str, destination: str, departure_date: str, return_date: str | None,
                             adults: int, children: int, infants: int, itinerary_key: str) -> str:
    return (
        f"search:fare_options:{origin.strip().upper()}:{destination.strip().upper()}:{departure_date}:"
        f"{return_date or '-'}:{adults}:{children}:{infants}:{itinerary_key}"
    )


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
    exact same flight(s).

    Redis-cached, same model as search_flights (see the comment above
    _SEARCH_CACHE_TTL_SECONDS for why this doesn't risk a broken
    checkout) — this used to make 3 fresh parallel Duffel searches on
    every single page load, which was the main source of this page's
    load time; a traveler re-opening it, going back and forward between
    fare options and checkout, or two travelers hitting the same flight
    now share one upstream call."""
    cache_key = _fare_options_cache_key(origin, destination, departure_date, return_date, adults, children, infants, itinerary_key)
    result = await cached_search(
        cache_key,
        lambda: _get_fare_options_uncached(origin, destination, departure_date, return_date, adults, itinerary_key, children, infants),
        is_cacheable=lambda r: bool(r.get("fares")),
        ttl_seconds=lambda r: _soonest_expiry_ttl(r.get("fares", [])),
    )
    return result["fares"]


async def _get_fare_options_uncached(
    origin: str, destination: str, departure_date: str, return_date: str | None, adults: int, itinerary_key: str,
    children: int = 0, infants: int = 0,
) -> dict:
    origin_code = origin if len(origin) == 3 and origin.isalpha() else await resolve_iata_code(origin)
    dest_code = destination if len(destination) == 3 and destination.isalpha() else await resolve_iata_code(destination)
    if not origin_code or not dest_code:
        return {"fares": []}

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
    return {"fares": fares}


def _transform_baggage_services(raw_services: list[dict]) -> list[dict]:
    """Extra checked/carry-on baggage — the one ancillary Duffel's
    `return_available_services` actually supports today (seat selection
    is a separate capability, Duffel seat maps, not implemented here —
    see create_order's docstring for why this app doesn't fabricate a
    seat-picker). Each entry prices one bag for one passenger on one
    segment; `segment_ids`/`passenger_ids` are kept as-is so the caller
    can show which flight/traveler a bag applies to, not assumed to
    apply to the whole trip."""
    services = []
    for s in raw_services:
        if s.get("type") != "baggage":
            continue
        metadata = s.get("metadata") or {}
        services.append({
            "id": s.get("id"),
            "price": s.get("total_amount"),
            "currency": s.get("total_currency"),
            "maximum_quantity": s.get("maximum_quantity", 1),
            "baggage_type": metadata.get("type"),
            "segment_ids": s.get("segment_ids") or [],
            "passenger_ids": s.get("passenger_ids") or [],
        })
    return services


async def get_offer(offer_id: str, *, with_services: bool = False) -> dict | None:
    """Re-fetches a single offer by id (GET /air/offers/:id) to get its
    CURRENT price/availability straight from Duffel, right before
    checkout — see "Getting An Accurate Price Before Booking" in Duffel's
    docs. This is the server's own source of truth for what a traveler is
    actually charged; a client-submitted price is never trusted on its
    own (see routers/public.py's book_flight). `with_services=True` also
    asks Duffel for this offer's available extra-baggage options
    (`return_available_services`) — only requested at checkout time
    (where they're actually used), not on every fare-options call, since
    it's an extra round-trip-worth of Duffel-side work. Returns None if
    the offer is gone/expired (a 404) rather than raising, since that's
    an expected, recoverable outcome ("search again") not a transient
    failure; other HTTP/request errors still propagate so the caller can
    tell "Duffel is down" apart from "this offer is simply gone"."""
    params = {"return_available_services": "true"} if with_services else {}
    try:
        data = await duffel_get(f"/air/offers/{offer_id}", params)
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 404:
            return None
        raise
    offer = data.get("data")
    return _transform_offer(offer) if offer else None


async def create_order(
    offer_id: str, passenger_ids: list[str], passengers: list[dict], amount: str, currency: str,
    *, order_type: str = "instant", services: list[dict] | None = None,
) -> dict:
    """Creates a REAL Duffel order — an actual PNR, even in test mode (test
    mode just means it's "Duffel Airways" and the payment draws from an
    unlimited fake balance, not that the order itself is fake). For
    `order_type="instant"` (the default), called once payment has already
    succeeded, never before (see routers/stripe_webhook.py/
    paddle_webhook.py) — Duffel offers expire in ~30 minutes, so
    attempting this before payment risks booking against a stale offer_id
    for someone who hasn't actually paid. For `order_type="hold"`, this
    IS the traveler-facing action itself — no payment accompanies it at
    all; the booking is paid later via pay_for_held_order, before the
    offer's own `payment_required_by` deadline (see "Holding Orders and
    Paying Later"). Only valid for an offer whose
    `payment_requirements.requires_instant_payment` is False — the caller
    must check this itself (routers/public.py does, against a freshly
    re-fetched offer, not a client-submitted flag) since Duffel rejects a
    hold request for an ineligible offer anyway.

    `passenger_ids` are Duffel's own ids from the search offer (see
    _transform_offer's passenger_ids) — order creation must reference
    these, not arbitrary ones, to say which traveler detail is for which
    seat. `passengers` are what the traveler entered at checkout, same
    order. Raises httpx.HTTPStatusError on failure (e.g. the offer
    expired, or a validation error) — the caller handles that as "payment
    succeeded but booking failed" (instant) or "could not hold this
    offer" (hold), never silently."""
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

    body: dict = {
        "type": order_type,
        "selected_offers": [offer_id],
        "passengers": payload_passengers,
    }
    if services:
        # Extra baggage the traveler selected at checkout (see "Adding
        # Extra Bags") — each entry is `{"id": <service_id>, "quantity": N}`,
        # the service id coming straight from this same offer's
        # `available_services` (get_offer(..., with_services=True)),
        # never typed/invented by the client.
        body["services"] = services
    if order_type == "instant":
        body["payments"] = [{"type": "balance", "amount": amount, "currency": currency}]
    data = await duffel_post("/air/orders", body)
    return data.get("data") or {}


async def pay_for_held_order(order_id: str, amount: str, currency: str) -> dict:
    """Pays off a previously-held order (POST /air/payments) before its
    `payment_required_by` deadline — the second half of the hold-then-pay
    lifecycle `create_order(order_type="hold")` starts. `amount`/`currency`
    must match the held order's own total exactly (Duffel rejects
    otherwise) — the caller passes through what was stored for that order
    at hold time, never a client-submitted figure. Raises
    httpx.HTTPStatusError on failure (e.g. already_paid, already_cancelled,
    past_payment_required_by_date, schedule_changed — Duffel's own
    documented error reasons), which the caller surfaces rather than
    assuming success."""
    data = await duffel_post("/air/payments", {
        "order_id": order_id,
        "payment": {"type": "balance", "amount": amount, "currency": currency},
    })
    return data.get("data") or {}


async def get_order(order_id: str) -> dict:
    """Reads the order from Duffel (GET /air/orders/{id}) and returns what cancellation needs: whether it is already cancelled, which
    actions the airline allows (`available_actions`, None when Duffel did not say), and the refund conditions with their penalty. Raises
    httpx errors on failure: the caller decides what that means (it never assumes an order can be cancelled)."""
    data = await duffel_get(f"/air/orders/{order_id}", {})
    order = data.get("data") or {}
    conditions = order.get("conditions") or {}
    refund = conditions.get("refund_before_departure") or {}
    change = conditions.get("change_before_departure") or {}
    actions = order.get("available_actions")
    return {
        "id": order.get("id"),
        "booking_reference": order.get("booking_reference"),
        "total_amount": order.get("total_amount"),
        "currency": order.get("total_currency"),
        "cancelled": bool(order.get("cancelled_at")) or str(order.get("status") or "").lower() == "cancelled",
        "available_actions": list(actions) if isinstance(actions, list) else None,
        "refund_before_departure": {"allowed": refund.get("allowed"), "penalty_amount": refund.get("penalty_amount"), "penalty_currency": refund.get("penalty_currency")} if refund else None,
        "change_before_departure": {"allowed": change.get("allowed"), "penalty_amount": change.get("penalty_amount"), "penalty_currency": change.get("penalty_currency")} if change else None,
    }


async def quote_order_cancellation(order_id: str) -> dict:
    """Step 1 of Duffel's two-step cancellation flow (POST
    /air/order_cancellations) — a PREVIEW only, nothing is cancelled yet.
    Returns `{id, refund_amount, refund_currency, expires_at}` for the
    caller to show the agency/traveler before committing. Raises
    httpx.HTTPStatusError if the order can't be cancelled at all (already
    cancelled, already departed, etc) — the caller surfaces that rather
    than assuming a quote always succeeds."""
    data = await duffel_post("/air/order_cancellations", {"order_id": order_id})
    cancellation = data.get("data") or {}
    return {
        "id": cancellation.get("id"),
        "refund_amount": cancellation.get("refund_amount"),
        "refund_currency": cancellation.get("refund_currency"),
        "expires_at": cancellation.get("expires_at"),
    }


async def confirm_order_cancellation(cancellation_id: str) -> dict:
    """Step 2 — actually cancels the order and triggers Duffel's own
    refund-to-source-of-payment. Must be the MOST RECENT quote for this
    order (a stale one raises order_cancellation_stale, per Duffel's own
    docs) — callers should quote again immediately before confirming
    rather than reusing an old quote id. Raises httpx.HTTPStatusError on
    failure; never assumed to succeed silently."""
    data = await duffel_post(f"/air/order_cancellations/{cancellation_id}/actions/confirm", {})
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
            "requires_instant_payment": True, "payment_required_by": None,
            "base_price": None, "tax_price": None, "baggage_services": [],
            "itineraries": itineraries,
        })

    return {
        "note": "Sample data — configure DUFFEL_API_KEY for test-mode prices (free, see https://app.duffel.com/join).",
        "offers": offers,
    }
