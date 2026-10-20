"""Hotel rate re-check before payment (Duffel Stays 'fetch all rates').
Mocked: Stays isn't enabled on the dev account, so this is the contract the
code follows, not a live call."""
import httpx
import pytest
import respx

from app.config import settings
from app.tools import hotels

URL = "https://api.duffel.com/stays/search_results/srr_1/actions/fetch_all_rates"


def _rates(*totals):
    return {"data": {"accommodation": {"rooms": [{"rates": [{"id": f"rat_{i}", "total_amount": str(t), "total_currency": "USD"} for i, t in enumerate(totals)]}]}}}


HOTEL = {"hotel_id": "acc_1", "search_result_id": "srr_1", "price": "150.00", "currency": "USD", "name": "Grand"}


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setattr(settings, "duffel_api_key", "duffel_test_abc")


@respx.mock
async def test_same_rate_is_ok():
    respx.post(URL).mock(return_value=httpx.Response(200, json=_rates(150.0, 210.0)))
    assert await hotels.revalidate_hotel(HOTEL) == ("ok", 150.0)


@respx.mock
async def test_cheapest_live_rate_is_used_and_a_big_move_is_reported():
    respx.post(URL).mock(return_value=httpx.Response(200, json=_rates(240.0, 180.0)))
    assert await hotels.revalidate_hotel(HOTEL) == ("changed", 180.0)


@respx.mock
async def test_a_tiny_move_inside_the_tolerance_is_ok():
    respx.post(URL).mock(return_value=httpx.Response(200, json=_rates(150.5)))
    assert (await hotels.revalidate_hotel(HOTEL))[0] == "ok"


@respx.mock
async def test_gone_result_is_expired():
    respx.post(URL).mock(return_value=httpx.Response(404, json={"errors": []}))
    assert await hotels.revalidate_hotel(HOTEL) == ("expired", None)
    respx.post(URL).mock(return_value=httpx.Response(200, json=_rates()))
    assert await hotels.revalidate_hotel(HOTEL) == ("expired", None)


@respx.mock
async def test_provider_errors_are_unavailable_not_a_guess():
    respx.post(URL).mock(return_value=httpx.Response(500, json={}))
    assert await hotels.revalidate_hotel(HOTEL) == ("unavailable", None)
    respx.post(URL).mock(side_effect=httpx.ConnectError("down"))
    assert await hotels.revalidate_hotel(HOTEL) == ("unavailable", None)


async def test_sample_or_unlinked_hotels_are_unverified_and_never_hit_the_provider():
    assert (await hotels.revalidate_hotel({"hotel_id": "MOCK1", "price": "79.00"}))[0] == "unverified"
    assert (await hotels.revalidate_hotel({"hotel_id": "acc_1", "price": "79.00"}))[0] == "unverified"
