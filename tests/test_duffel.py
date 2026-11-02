"""Unit tests for the Duffel flights/hotels integration (Amadeus's
replacement — see config.py's note on the 2026-07-17 Amadeus Self-Service
shutdown). Fully offline via respx-mocked HTTP, same pattern as
test_location.py. Covers: response-shape transformation (the part that
must stay byte-compatible with app/agents/selection.py's parsing), the
"not configured" mock fallback, and test-mode's fixed hotel location."""
import httpx
import pytest
import respx

from app.config import settings
from app.platform import repo
from app.tools import duffel_client
from app.tools.flights import (
    confirm_order_cancellation,
    create_order,
    get_fare_options,
    get_offer,
    pay_for_held_order,
    quote_order_cancellation,
    search_flights,
)
from app.tools.flights import _is_nonstop, _select_results
from app.tools.hotels import search_hotels


def _offer(offer_id: str, amount: str, fare_brand: str, flight_number: str = "123", departing_at: str = "2027-01-01T09:00:00") -> dict:
    return {
        "id": offer_id,
        "total_amount": amount,
        "total_currency": "USD",
        "passenger_identity_documents_required": False,
        "expires_at": "2027-01-01T08:00:00",
        "conditions": {
            "change_before_departure": {"allowed": True, "penalty_amount": "45.00", "penalty_currency": "USD"},
            "refund_before_departure": {"allowed": False, "penalty_amount": None, "penalty_currency": None},
        },
        "slices": [
            {
                "duration": "PT14H30M",
                "fare_brand_name": fare_brand,
                "segments": [
                    {
                        "origin": {"iata_code": "JFK", "iata_country_code": "US"},
                        "destination": {"iata_code": "NRT", "iata_country_code": "JP"},
                        "departing_at": departing_at,
                        "arriving_at": "2027-01-01T23:30:00",
                        "marketing_carrier": {
                            "iata_code": "DA", "name": "Duffel Airways",
                            "logo_symbol_url": "https://assets.duffel.com/img/airlines/for-light-background/full-color-logo/DA.svg",
                        },
                        "marketing_carrier_flight_number": flight_number,
                        "aircraft": {"name": "Airbus A320"},
                        "passengers": [{"cabin_class": "economy", "cabin_class_marketing_name": "Economy"}],
                    }
                ],
            }
        ],
    }


_OFFER_REQUEST_RESPONSE = {"data": {"offers": [_offer("off_1", "650.00", "Basic")]}}

_STAYS_SEARCH_RESPONSE = {
    "data": {
        "results": [
            {
                "cheapest_rate_total_amount": "150.00",
                "cheapest_rate_currency": "USD",
                "accommodation": {
                    "id": "acc_123", "name": "Tokyo Central", "rating": 4,
                    "review_score": 8.7, "review_count": 1204,
                    "location": {
                        "address": {"line_one": "1 Shibuya Crossing"},
                        "geographic_coordinates": {"latitude": 35.66, "longitude": 139.70},
                    },
                    "amenities": [{"description": "Free WiFi"}, {"description": "Pool"}],
                    "photos": [{"url": "https://example.com/photo.jpg"}],
                },
            }
        ]
    }
}


@pytest.fixture(autouse=True)
def _duffel_test_key(monkeypatch):
    monkeypatch.setattr(settings, "duffel_api_key", "duffel_test_abc123")


@pytest.fixture(autouse=True)
def _provider_always_enabled(monkeypatch):
    """search_flights/search_hotels both check the platform-wide
    provider kill switch (repo.get_provider_status) before ever touching
    Duffel — see repo.KNOWN_PROVIDERS. This file is meant to be fully
    offline (HTTP-mocked only, no DB), so stub it out rather than require
    a live Postgres pool just to answer "is this provider enabled"."""
    async def _enabled(_provider):
        return {"enabled": True, "message": None}

    monkeypatch.setattr(repo, "get_provider_status", _enabled)


@respx.mock
async def test_search_flights_transforms_duffel_offer_shape():
    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK", "name": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT", "name": "NRT"}]}),
        ]
    )
    respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json=_OFFER_REQUEST_RESPONSE)
    )

    result = await search_flights("New York", "Tokyo", "2027-01-01")

    assert result["origin"] == "JFK"
    assert result["destination"] == "NRT"
    offer = result["offers"][0]
    assert offer["price"] == "650.00"
    assert offer["currency"] == "USD"
    itinerary = offer["itineraries"][0]
    assert itinerary["duration"] == "PT14H30M"  # unchanged, _duration_minutes parses this exact format
    segment = itinerary["segments"][0]
    assert segment == {
        "id": None,
        "from": "JFK", "to": "NRT", "from_country": "US", "to_country": "JP",
        "origin_terminal": None, "destination_terminal": None,
        "departure": "2027-01-01T09:00:00", "arrival": "2027-01-01T23:30:00",
        "carrier": "DA", "carrier_name": "Duffel Airways",
        "carrier_logo_url": "https://assets.duffel.com/img/airlines/for-light-background/full-color-logo/DA.svg",
        "flight_number": "123", "aircraft": "Airbus A320",
        "included_baggage": [],
    }
    assert "test-mode" in result["note"]
    assert offer["offer_id"] == "off_1"
    assert offer["fare_brand_name"] == "Basic"
    assert offer["cabin_class_marketing_name"] == "Economy"
    assert offer["changeable"] is True
    assert offer["change_fee"] == "45.00"
    assert offer["refundable"] is False
    assert offer["passport_required"] is False


@respx.mock
async def test_search_flights_surfaces_terminals_and_included_baggage():
    offer = _offer("off_1", "650.00", "Basic")
    segment = offer["slices"][0]["segments"][0]
    segment["origin_terminal"] = "4"
    segment["destination_terminal"] = "1"
    segment["passengers"][0]["baggages"] = [{"type": "checked", "quantity": 1}, {"type": "carry_on", "quantity": 1}]

    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK", "name": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT", "name": "NRT"}]}),
        ]
    )
    respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json={"data": {"offers": [offer]}})
    )

    result = await search_flights("New York", "Tokyo", "2027-01-01")
    out_segment = result["offers"][0]["itineraries"][0]["segments"][0]
    assert out_segment["origin_terminal"] == "4"
    assert out_segment["destination_terminal"] == "1"
    assert out_segment["included_baggage"] == [{"type": "checked", "quantity": 1}, {"type": "carry_on", "quantity": 1}]


@respx.mock
async def test_search_flights_dedupes_to_cheapest_fare_per_physical_flight():
    """Same flight (carrier/number/departure time), two fare brands at two
    prices — the results list should show only the cheaper one; the
    pricier fare brand is what get_fare_options surfaces separately."""
    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT"}]}),
        ]
    )
    respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json={"data": {"offers": [
            _offer("off_cheap", "400.00", "Basic"),
            _offer("off_pricey", "900.00", "Flex"),
        ]}})
    )

    result = await search_flights("New York", "Tokyo", "2027-01-01")

    assert len(result["offers"]) == 1
    assert result["offers"][0]["offer_id"] == "off_cheap"


@respx.mock
async def test_get_fare_options_returns_every_fare_for_the_same_flight():
    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT"}]}),
        ]
    )
    # economy, premium_economy, business — one call each (parallel)
    respx.post("https://api.duffel.com/air/offer_requests").mock(
        side_effect=[
            httpx.Response(200, json={"data": {"offers": [_offer("off_basic", "400.00", "Basic")]}}),
            httpx.Response(200, json={"data": {"offers": [_offer("off_comfort", "700.00", "Comfort")]}}),
            httpx.Response(200, json={"data": {"offers": [
                _offer("off_premium", "1200.00", "Premium"),
                _offer("off_other_flight", "300.00", "Basic", flight_number="999", departing_at="2027-01-01T20:00:00"),
            ]}}),
        ]
    )

    key = "DA123@2027-01-01T09:00:00"
    fares = await get_fare_options("New York", "Tokyo", "2027-01-01", None, 1, key)

    assert [f["offer_id"] for f in fares] == ["off_basic", "off_comfort", "off_premium"]


@respx.mock
async def test_search_flights_skips_place_lookup_for_bare_iata_codes():
    route = respx.get("https://api.duffel.com/places/suggestions")
    respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json={"data": {"offers": []}})
    )

    await search_flights("JFK", "NRT", "2027-01-01")

    assert not route.called


async def test_search_flights_falls_back_to_mock_when_not_configured(monkeypatch):
    monkeypatch.setattr(settings, "duffel_api_key", "")

    result = await search_flights("JFK", "NRT", "2027-01-01")

    assert "DUFFEL_API_KEY" in result["error"]
    assert len(result["mock"]["offers"]) == 3


@respx.mock
async def test_search_hotels_transforms_duffel_result_shape():
    respx.post("https://api.duffel.com/stays/search").mock(
        return_value=httpx.Response(200, json=_STAYS_SEARCH_RESPONSE)
    )

    result = await search_hotels("Tokyo", "2027-01-01", "2027-01-08")

    hotel = result["hotels"][0]
    detail = hotel.pop("detail")        # the page-only detail (see tests/test_hotel_detail.py), checked separately below
    assert hotel == {
        "name": "Tokyo Central", "hotel_id": "acc_123", "price": "150.00",
        "currency": "USD", "room_type": None, "rating": 4,
        "review_score": 8.7, "review_count": 1204, "address": "1 Shibuya Crossing",
        "latitude": 35.66, "longitude": 139.70, "amenities": ["Free WiFi", "Pool"],
        "photo_url": "https://example.com/photo.jpg", "search_result_id": None,
    }
    assert detail == {
        "photos": [{"url": "https://example.com/photo.jpg"}],
        "address": {"line_one": "1 Shibuya Crossing"},
        "amenities": [{"type": None, "description": "Free WiFi"}, {"type": None, "description": "Pool"}],
    }
    assert "fixed demo" in result["note"]


@respx.mock
async def test_search_hotels_falls_back_to_mock_on_stays_not_enabled_403():
    """Regression test: Stays is a separately-gated Duffel product — a
    fresh account's key works for flights but gets a 403 "not enabled for
    your account" on /stays/search. That must degrade to the same mock
    fallback as a missing key, not bubble up as an unhandled exception
    (which is what public.py's router turns into a 502 for the traveler)."""
    respx.post("https://api.duffel.com/stays/search").mock(
        return_value=httpx.Response(403, text="This feature is not enabled for your account.")
    )
    respx.get("https://api.duffel.com/places/suggestions").mock(
        return_value=httpx.Response(200, json={"data": [{"iata_code": "TYO", "latitude": 35.6, "longitude": 139.7}]})
    )

    result = await search_hotels("Tokyo", "2027-01-01", "2027-01-08")

    assert "error" in result
    assert len(result["mock"]["hotels"]) == 4
    assert result["mock"]["hotels"][0]["latitude"] is not None


@respx.mock
async def test_search_hotels_uses_fixed_test_mode_coordinates_not_the_real_city():
    route = respx.post("https://api.duffel.com/stays/search").mock(
        return_value=httpx.Response(200, json={"data": {"results": []}})
    )

    await search_hotels("Paris", "2027-01-01", "2027-01-08")

    body = route.calls.last.request.content
    import json
    sent = json.loads(body)
    assert sent["data"]["location"]["geographic_coordinates"] == {"latitude": -24.38, "longitude": -128.32}


async def test_search_hotels_falls_back_to_mock_when_not_configured(monkeypatch):
    monkeypatch.setattr(settings, "duffel_api_key", "")

    result = await search_hotels("Tokyo", "2027-01-01", "2027-01-08")

    assert "DUFFEL_API_KEY" in result["error"]
    assert len(result["mock"]["hotels"]) == 4


@respx.mock
async def test_resolve_place_returns_none_for_no_matches():
    respx.get("https://api.duffel.com/places/suggestions").mock(return_value=httpx.Response(200, json={"data": []}))

    assert await duffel_client.resolve_place("Nowhereville") is None


@respx.mock
async def test_search_flights_surfaces_requires_instant_payment_flag():
    """Hold-order eligibility (app/platform/routers/public.py's
    _hold_flight_offer) hinges entirely on this per-offer Duffel flag —
    never inferred or assumed true/false by this app."""
    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT"}]}),
        ]
    )
    offer = _offer("off_1", "650.00", "Basic")
    offer["payment_requirements"] = {"requires_instant_payment": False, "payment_required_by": "2027-01-01T06:00:00Z"}
    respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json={"data": {"offers": [offer]}})
    )

    result = await search_flights("New York", "Tokyo", "2027-01-01")

    assert result["offers"][0]["requires_instant_payment"] is False
    assert result["offers"][0]["payment_required_by"] == "2027-01-01T06:00:00Z"


@respx.mock
async def test_get_offer_refetches_live_price():
    offer = _offer("off_1", "725.50", "Basic")  # price moved up from a hypothetical earlier quote
    respx.get("https://api.duffel.com/air/offers/off_1").mock(return_value=httpx.Response(200, json={"data": offer}))

    result = await get_offer("off_1")

    assert result["price"] == "725.50"
    assert result["offer_id"] == "off_1"


@respx.mock
async def test_get_offer_returns_none_for_expired_offer():
    respx.get("https://api.duffel.com/air/offers/off_gone").mock(
        return_value=httpx.Response(404, json={"errors": [{"code": "not_found"}]})
    )

    assert await get_offer("off_gone") is None


@respx.mock
async def test_get_offer_reraises_non_404_errors():
    respx.get("https://api.duffel.com/air/offers/off_1").mock(return_value=httpx.Response(500, text="boom"))

    with pytest.raises(httpx.HTTPStatusError):
        await get_offer("off_1")


@respx.mock
async def test_create_order_instant_includes_payment():
    route = respx.post("https://api.duffel.com/air/orders").mock(
        return_value=httpx.Response(200, json={"data": {"id": "ord_1", "booking_reference": "ABC123"}})
    )
    passenger = {
        "title": "mr", "gender": "m", "given_name": "Jane", "family_name": "Doe",
        "born_on": "1990-01-01", "email": "jane@example.com", "phone_number": "+15551234567",
    }

    order = await create_order("off_1", ["pas_1"], [passenger], "650.00", "USD")

    assert order == {"id": "ord_1", "booking_reference": "ABC123"}
    body = __import__("json").loads(route.calls.last.request.content)
    assert body["data"]["type"] == "instant"
    assert body["data"]["payments"] == [{"type": "balance", "amount": "650.00", "currency": "USD"}]


@respx.mock
async def test_create_order_hold_sends_no_payment():
    """A hold order IS the booking action itself — nothing is charged yet,
    so the request must not include a `payments` array at all (Duffel
    would reject/misinterpret an instant-shaped hold request)."""
    route = respx.post("https://api.duffel.com/air/orders").mock(
        return_value=httpx.Response(200, json={"data": {
            "id": "ord_hold_1", "booking_reference": "HOLD1",
            "payment_requirements": {"payment_required_by": "2027-01-01T06:00:00Z"},
        }})
    )
    passenger = {
        "title": "mr", "gender": "m", "given_name": "Jane", "family_name": "Doe",
        "born_on": "1990-01-01", "email": "jane@example.com", "phone_number": "+15551234567",
    }

    order = await create_order("off_1", ["pas_1"], [passenger], "650.00", "USD", order_type="hold")

    assert order["id"] == "ord_hold_1"
    body = __import__("json").loads(route.calls.last.request.content)
    assert body["data"]["type"] == "hold"
    assert "payments" not in body["data"]


@respx.mock
async def test_pay_for_held_order():
    route = respx.post("https://api.duffel.com/air/payments").mock(
        return_value=httpx.Response(200, json={"data": {"order_id": "ord_hold_1"}})
    )

    result = await pay_for_held_order("ord_hold_1", "650.00", "USD")

    assert result == {"order_id": "ord_hold_1"}
    body = __import__("json").loads(route.calls.last.request.content)
    assert body["data"] == {"order_id": "ord_hold_1", "payment": {"type": "balance", "amount": "650.00", "currency": "USD"}}


@respx.mock
async def test_get_offer_with_services_surfaces_baggage_only():
    """Seat selection isn't a real available_services entry Duffel
    supports the same way — only baggage-typed entries should ever be
    surfaced, never fabricated for other types."""
    offer = _offer("off_1", "650.00", "Basic")
    offer["available_services"] = [
        {"id": "ser_bag_1", "type": "baggage", "total_amount": "25.00", "total_currency": "USD",
         "maximum_quantity": 2, "metadata": {"type": "checked"}, "segment_ids": ["seg_1"], "passenger_ids": ["pas_1"]},
        {"id": "ser_seat_1", "type": "seat", "total_amount": "15.00", "total_currency": "USD"},
    ]
    respx.get("https://api.duffel.com/air/offers/off_1").mock(return_value=httpx.Response(200, json={"data": offer}))

    result = await get_offer("off_1", with_services=True)

    assert result["baggage_services"] == [{
        "id": "ser_bag_1", "price": "25.00", "currency": "USD", "maximum_quantity": 2,
        "baggage_type": "checked", "segment_ids": ["seg_1"], "passenger_ids": ["pas_1"],
    }]


@respx.mock
async def test_quote_order_cancellation():
    respx.post("https://api.duffel.com/air/order_cancellations").mock(
        return_value=httpx.Response(200, json={"data": {
            "id": "ocn_1", "refund_amount": "580.00", "refund_currency": "USD", "expires_at": "2027-01-01T00:00:00Z",
        }})
    )

    quote = await quote_order_cancellation("ord_1")

    assert quote == {"id": "ocn_1", "refund_amount": "580.00", "refund_currency": "USD", "expires_at": "2027-01-01T00:00:00Z"}


@respx.mock
async def test_confirm_order_cancellation():
    route = respx.post("https://api.duffel.com/air/order_cancellations/ocn_1/actions/confirm").mock(
        return_value=httpx.Response(200, json={"data": {"id": "ocn_1", "status": "confirmed"}})
    )

    result = await confirm_order_cancellation("ocn_1")

    assert result == {"id": "ocn_1", "status": "confirmed"}
    assert route.called


def _fake_offer(price: str, stops: int, key: str) -> dict:
    return {
        "price": price,
        "itinerary_key": key,
        "itineraries": [{"segments": [{} for _ in range(stops + 1)]}],
    }


def test_select_results_always_includes_cheapest_nonstop_flights():
    # 12 one-stop offers that are all cheaper than the only 2 nonstop ones —
    # a plain "first 10 by price" would drop both nonstops.
    offers = [_fake_offer(str(100 + i), 1, f"s{i}") for i in range(12)]
    offers += [_fake_offer("900", 0, "n1"), _fake_offer("950", 0, "n2")]
    chosen = _select_results(offers, 10)
    assert len(chosen) == 10
    assert sum(1 for o in chosen if _is_nonstop(o)) == 2
    prices = [float(o["price"]) for o in chosen]
    assert prices == sorted(prices)


def test_select_results_returns_everything_sorted_when_under_the_limit():
    offers = [_fake_offer("300", 1, "a"), _fake_offer("200", 0, "b")]
    assert [o["price"] for o in _select_results(offers, 10)] == ["200", "300"]


@respx.mock
async def test_search_flights_sends_max_connections_and_reports_counts():
    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK", "name": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT", "name": "NRT"}]}),
        ]
    )
    route = respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json=_OFFER_REQUEST_RESPONSE)
    )

    result = await search_flights("New York", "Tokyo", "2027-01-02", max_stops=0)

    import json as _json
    sent = _json.loads(route.calls.last.request.content)["data"]
    assert sent["max_connections"] == 0
    assert result["total_found"] >= 1
    assert result["nonstop_found"] <= result["total_found"]


@respx.mock
async def test_search_flights_defaults_to_one_connection_when_not_requested():
    respx.get("https://api.duffel.com/places/suggestions").mock(
        side_effect=[
            httpx.Response(200, json={"data": [{"iata_code": "JFK", "name": "JFK"}]}),
            httpx.Response(200, json={"data": [{"iata_code": "NRT", "name": "NRT"}]}),
        ]
    )
    route = respx.post("https://api.duffel.com/air/offer_requests").mock(
        return_value=httpx.Response(200, json=_OFFER_REQUEST_RESPONSE)
    )
    await search_flights("New York", "Tokyo", "2027-01-03")
    import json as _json
    sent = _json.loads(route.calls.last.request.content)["data"]
    assert "max_connections" in sent  # the default (1) is sent explicitly so cache keys line up
    assert sent["max_connections"] == 1
