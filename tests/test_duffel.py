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
from app.tools import duffel_client
from app.tools.flights import get_fare_options, search_flights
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
        "from": "JFK", "to": "NRT", "from_country": "US", "to_country": "JP",
        "departure": "2027-01-01T09:00:00", "arrival": "2027-01-01T23:30:00",
        "carrier": "DA", "carrier_name": "Duffel Airways",
        "carrier_logo_url": "https://assets.duffel.com/img/airlines/for-light-background/full-color-logo/DA.svg",
        "flight_number": "123", "aircraft": "Airbus A320",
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
    assert hotel == {
        "name": "Tokyo Central", "hotel_id": "acc_123", "price": "150.00",
        "currency": "USD", "room_type": None, "rating": 4,
        "review_score": 8.7, "review_count": 1204, "address": "1 Shibuya Crossing",
        "latitude": 35.66, "longitude": 139.70, "amenities": ["Free WiFi", "Pool"],
        "photo_url": "https://example.com/photo.jpg",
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
