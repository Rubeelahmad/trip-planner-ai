"""Origin auto-fill from the traveler's IP (never asked for explicitly) —
both the graph-level wiring (extract_details) and the geolocation tool
itself (offline, no live network calls)."""
import httpx
import pytest
import respx
from langchain_core.messages import HumanMessage

from app.agents.state import new_state
from app.tools import ip_geolocation
from tests.conftest import StructuredFake, resume_past_selection


@pytest.mark.asyncio
async def test_origin_auto_fills_from_client_location_hint_without_asking(compiled_graph):
    """No clarify interrupt for origin, ever (it isn't a required field) —
    this proves the *value* actually gets used by the time flights_agent
    runs, not just that no question is asked."""
    StructuredFake.trip_details_override = {"destination": "Japan", "duration_days": 7, "adults": 1}
    config = {"configurable": {"thread_id": "t-geo-autofill"}}
    seed = new_state("t-geo-autofill", client_location_hint="Dubai, United Arab Emirates")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    trip = snapshot.values["trip_request"]
    assert trip["origin"] == "Dubai, United Arab Emirates"
    assert trip["origin_auto_detected"] is True
    # Never appears as a clarification target — it isn't a required field.
    assert "flights_result" in snapshot.values and snapshot.values["flights_result"]


@pytest.mark.asyncio
async def test_no_location_hint_leaves_origin_unset(compiled_graph):
    StructuredFake.trip_details_override = {"destination": "Japan", "duration_days": 7, "adults": 1}
    config = {"configurable": {"thread_id": "t-geo-none"}}
    seed = new_state("t-geo-none")  # client_location_hint defaults to None
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    trip = snapshot.values["trip_request"]
    assert trip["origin"] is None
    assert trip["origin_auto_detected"] is False


@pytest.mark.asyncio
async def test_explicit_origin_mention_overrides_and_clears_auto_detected_flag(compiled_graph):
    config = {"configurable": {"thread_id": "t-geo-override"}}
    StructuredFake.trip_details_override = {"destination": "Japan", "duration_days": 7, "adults": 1}
    seed = new_state("t-geo-override", client_location_hint="Dubai, United Arab Emirates")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    # Single-offer flight/hotel fakes now still interrupt to ask — step
    # past both so the graph is actually sitting at the approval interrupt
    # the "revise" resume below expects, not a stale flight/hotel ask.
    await resume_past_selection(compiled_graph, config)
    assert (await compiled_graph.aget_state(config)).values["trip_request"]["origin_auto_detected"] is True

    # The traveler now explicitly states a different origin mid-conversation
    # (e.g. via a revise) — it must win over the earlier IP guess, and the
    # auto-detected flag must clear since this is now a real statement.
    StructuredFake.trip_details_override = {
        "destination": "Japan", "duration_days": 7, "adults": 1, "origin": "London",
    }
    from langgraph.types import Command

    async for _ in compiled_graph.astream(
        Command(resume={"decision": "revise", "feedback": "actually I'm flying from London"}),
        config=config,
        stream_mode="updates",
    ):
        pass
    trip = (await compiled_graph.aget_state(config)).values["trip_request"]
    assert trip["origin"] == "London"
    assert trip["origin_auto_detected"] is False


# --- ip_geolocation tool (offline) ------------------------------------------

@pytest.mark.parametrize(
    "ip, expected",
    [
        ("8.8.8.8", True),
        ("1.1.1.1", True),
        ("127.0.0.1", False),
        ("10.0.0.5", False),
        ("192.168.1.1", False),
        ("172.16.0.1", False),
        ("::1", False),
        ("not-an-ip", False),
        ("", False),
    ],
)
def test_is_public_ip(ip, expected):
    assert ip_geolocation._is_public_ip(ip) is expected


async def test_locate_ip_returns_none_for_missing_ip_without_any_http_call():
    assert await ip_geolocation.locate_ip(None) is None
    assert await ip_geolocation.locate_ip("") is None


@respx.mock
async def test_locate_ip_falls_back_to_self_lookup_for_private_or_loopback_ip():
    """The scenario from the live bug report: browser, frontend and
    backend all on one machine (a local dev setup), so the connecting IP
    is always 127.0.0.1 — must resolve via ip-api's self-lookup (no `{ip}`
    in the URL) instead of silently giving up, which previously left
    `origin` unset and let the flight-search LLM guess a random airport."""
    ip_geolocation._CACHE.clear()
    route = respx.get("http://ip-api.com/json/").mock(
        return_value=httpx.Response(
            200,
            json={
                "status": "success", "city": "Dubai", "regionName": "Dubai",
                "country": "United Arab Emirates", "countryCode": "AE", "lat": 25.2, "lon": 55.3,
            },
        )
    )
    for ip in ("127.0.0.1", "192.168.1.50", "10.0.0.5", "::1"):
        loc = await ip_geolocation.locate_ip(ip)
        assert loc is not None
        assert loc["city"] == "Dubai"
        assert ip_geolocation.display_label(loc) == "Dubai, United Arab Emirates"
    # All four calls hit the *same* self-lookup URL, sharing one cache
    # entry — not one request per distinct private IP.
    assert route.call_count == 1


@respx.mock
async def test_locate_ip_self_lookup_failure_is_graceful():
    ip_geolocation._CACHE.clear()
    respx.get("http://ip-api.com/json/").mock(side_effect=httpx.ConnectError("boom"))
    assert await ip_geolocation.locate_ip("127.0.0.1") is None


@respx.mock
async def test_locate_ip_parses_successful_response():
    ip_geolocation._CACHE.clear()
    respx.get("http://ip-api.com/json/8.8.8.8").mock(
        return_value=httpx.Response(
            200,
            json={
                "status": "success", "city": "Mountain View", "regionName": "California",
                "country": "United States", "countryCode": "US", "lat": 37.4, "lon": -122.0,
            },
        )
    )
    loc = await ip_geolocation.locate_ip("8.8.8.8")
    assert loc is not None
    assert loc["city"] == "Mountain View"
    assert loc["country"] == "United States"
    assert ip_geolocation.display_label(loc) == "Mountain View, United States"


@respx.mock
async def test_locate_ip_handles_api_failure_status_gracefully():
    ip_geolocation._CACHE.clear()
    respx.get("http://ip-api.com/json/8.8.8.8").mock(
        return_value=httpx.Response(200, json={"status": "fail", "message": "invalid query"})
    )
    assert await ip_geolocation.locate_ip("8.8.8.8") is None


@respx.mock
async def test_locate_ip_handles_network_error_gracefully():
    ip_geolocation._CACHE.clear()
    respx.get("http://ip-api.com/json/8.8.8.8").mock(side_effect=httpx.ConnectError("boom"))
    assert await ip_geolocation.locate_ip("8.8.8.8") is None


@respx.mock
async def test_locate_ip_caches_per_ip():
    ip_geolocation._CACHE.clear()
    route = respx.get("http://ip-api.com/json/8.8.8.8").mock(
        return_value=httpx.Response(200, json={"status": "success", "city": "X", "country": "Y"})
    )
    await ip_geolocation.locate_ip("8.8.8.8")
    await ip_geolocation.locate_ip("8.8.8.8")
    assert route.call_count == 1


def test_display_label_handles_missing_fields():
    assert ip_geolocation.display_label({"city": None, "country": None, "region": None, "country_code": None, "lat": None, "lon": None}) is None
    assert ip_geolocation.display_label({"city": "Paris", "country": None, "region": None, "country_code": None, "lat": None, "lon": None}) == "Paris"
