"""Test doubles for the LLM + external travel APIs, so the graph's Command
routing / state contracts can be exercised deterministically and offline —
no Groq/OpenAI key, no network, no Postgres required.
"""
import pytest
from langchain_core.messages import AIMessage

import app.agents.extractor as extractor_module
import app.agents.itinerary as itinerary_module
import app.agents.supervisor as supervisor_module
import app.agents.tools as tools_module
import app.agents.workers as workers_module
import app.llm as llm_module

FAKE_GEOCODE = {"query": "Tokyo", "lat": 35.6, "lon": 139.7, "country": "Japan"}
FAKE_WEATHER = {"days": [{"date": "2027-01-01", "temp_max_c": 20, "temp_min_c": 12, "condition": "Clear"}]}
FAKE_FLIGHTS = {"origin": "JFK", "destination": "NRT", "offers": [{"price": "650.00", "currency": "USD", "itineraries": []}]}
FAKE_HOTELS = {"city": "Tokyo", "hotels": [{"name": "Tokyo Central", "hotel_id": "H1", "price": "150.00", "currency": "USD", "room_type": "STANDARD"}]}

_ARGS_BY_TOOL = {
    "geocode_city_tool": {"city": "Tokyo"},
    "get_weather_tool": {"lat": 35.6, "lon": 139.7, "start_date": "2027-01-01", "end_date": "2027-01-08"},
    "search_flights_tool": {"origin": "JFK", "destination": "Tokyo", "departure_date": "2027-01-01", "return_date": "2027-01-08", "adults": 1},
    "search_hotels_tool": {"city": "Tokyo", "check_in": "2027-01-01", "check_out": "2027-01-08", "adults": 1},
}


class _BoundToolsFake:
    """Calls each of its bound tools once, in order, then stops — mimicking
    a worker agent that does exactly the tool calls its system prompt asks
    for (e.g. weather_agent: geocode, then forecast)."""

    def __init__(self, tools):
        self.tools = tools
        self.step = 0

    async def ainvoke(self, messages):
        if self.step < len(self.tools):
            tool = self.tools[self.step]
            self.step += 1
            return AIMessage(
                content="", tool_calls=[{"name": tool.name, "args": _ARGS_BY_TOOL.get(tool.name, {}), "id": f"call_{self.step}"}]
            )
        return AIMessage(content="Found it.", tool_calls=[])


class StructuredFake:
    """Scriptable stand-in for `llm.with_structured_output(Model).ainvoke(...)`.

    `trip_details_override` lets individual tests script what the (fake)
    extractor "understood" from the user's message.
    """

    trip_details_override = None

    def __init__(self, model_cls):
        self.model_cls = model_cls

    async def ainvoke(self, messages):
        name = self.model_cls.__name__
        if name == "ExtractedTripDetails":
            if StructuredFake.trip_details_override is not None:
                return self.model_cls(**StructuredFake.trip_details_override)
            return self.model_cls(destination="Japan", duration_days=7, adults=1)
        if name == "SupervisorDecision":
            text = messages[0].content
            if "weather=False" in text:
                nxt = "weather_agent"
            elif "flights=False" in text:
                nxt = "flights_agent"
            elif "hotels=False" in text:
                nxt = "hotels_agent"
            elif "Itinerary draft exists: False" in text:
                nxt = "itinerary_agent"
            else:
                nxt = "approval"
            return self.model_cls(next=nxt, reasoning="fake")
        raise NotImplementedError(name)


class FakeChatModel:
    def bind_tools(self, tools):
        return _BoundToolsFake(tools)

    def with_structured_output(self, model_cls, method: str | None = None):
        return StructuredFake(model_cls)

    async def ainvoke(self, messages):
        system_text = messages[0].content if messages else ""
        if "topical-relevance classifier" in system_text:
            return AIMessage(content='{"on_topic": true, "reason": "travel related"}')
        if "Still missing before planning can start" in system_text:
            # clarify.py's LLM-generated question — simulated as failing so
            # these tests exercise (and keep covering) the deterministic
            # template fallback, which is what they actually assert on.
            # See test_clarify_llm.py for the LLM-success path.
            raise RuntimeError("fake LLM: clarify path simulated failure")
        return AIMessage(
            content=(
                "# Japan Itinerary\n\nDay 1: Arrive in Tokyo.\nDay 2: Explore.\n\n"
                "Getting there: flight found for $650.00.\nWhere to stay: Tokyo Central for $150.00."
            )
        )


def _fake_get_llm(temperature=None):
    return FakeChatModel()


async def _fake_geocode(city):
    return dict(FAKE_GEOCODE)


async def _fake_weather(lat, lon, start_date, end_date):
    return dict(FAKE_WEATHER)


class _Overridable:
    """Lets a test swap in different fake flight/hotel search results for
    the duration of that test (e.g. multiple offers, to exercise the
    select_flight/select_hotel interrupts) without touching every other
    test's default single-offer data."""

    value = None


class FlightsOverride(_Overridable):
    pass


class HotelsOverride(_Overridable):
    pass


async def _fake_flights(origin, destination, departure_date, return_date=None, adults=1):
    return FlightsOverride.value or dict(FAKE_FLIGHTS)


async def _fake_hotels(city, check_in, check_out, adults=1):
    return HotelsOverride.value or dict(FAKE_HOTELS)


@pytest.fixture
def fake_llm_env(monkeypatch):
    """Patches every `get_llm` reference the graph nodes hold, and stubs the
    travel-API tool coroutines so tests run fully offline."""
    StructuredFake.trip_details_override = None
    FlightsOverride.value = None
    HotelsOverride.value = None

    for module in (extractor_module, supervisor_module, workers_module, llm_module):
        monkeypatch.setattr(module, "get_llm", _fake_get_llm, raising=True)
    # itinerary.py imports get_llm locally inside the function body, so it
    # always resolves against app.llm at call time — patching that module
    # is enough for it too.
    monkeypatch.setattr(itinerary_module, "get_llm", _fake_get_llm, raising=False)

    monkeypatch.setattr(tools_module.geocode_city_tool, "coroutine", _fake_geocode)
    monkeypatch.setattr(tools_module.get_weather_tool, "coroutine", _fake_weather)
    monkeypatch.setattr(tools_module.search_flights_tool, "coroutine", _fake_flights)
    monkeypatch.setattr(tools_module.search_hotels_tool, "coroutine", _fake_hotels)

    yield

    StructuredFake.trip_details_override = None
    FlightsOverride.value = None
    HotelsOverride.value = None


@pytest.fixture
def compiled_graph(fake_llm_env):
    from langgraph.checkpoint.memory import InMemorySaver

    from app.agents.graph import _build_graph

    return _build_graph(InMemorySaver())


async def resume_past_selection(compiled_graph, config, *, stop_before: frozenset = frozenset()) -> list[str]:
    """Fast-forwards through any pending flight_selection/hotel_selection
    interrupt(s) by accepting whichever option is listed first — for tests
    that aren't themselves exercising the selection UI (most of them; see
    test_flight_and_hotel_selection_flow and friends for the ones that
    are). selection.py now always asks about a selection whenever there's
    at least one real option, including the single-offer default fakes
    above, rather than silently auto-picking it — every other test that
    only cares about what happens *after* flight/hotel data is gathered
    needs to step past that ask first.

    Since flights_agent/hotels_agent run as separate sequential supervisor
    hops, and a selection interrupt now pauses the ENTIRE astream (not
    just its own branch) the moment it's hit, hotels_agent may genuinely
    not have run yet by the time flight_selection first interrupts — so a
    test checking "hotels_agent" (or hotels_result/selected_hotel) needs
    the step names gathered DURING this resume, not just its own original
    astream call. Returns the flat list of event keys seen across every
    resume this makes, for a caller to `steps.extend(...)` into its own.

    `stop_before` lets a test step past ONE leg automatically (e.g. the
    single-offer default flight) while leaving the OTHER leg's interrupt
    (e.g. a deliberately multi-offer hotel_selection) untouched for the
    test to handle itself — pass the interrupt type(s) to stop at rather
    than auto-resume, e.g. `stop_before={"hotel_selection"}`."""
    from langgraph.types import Command

    steps: list[str] = []
    while True:
        snapshot = await compiled_graph.aget_state(config)
        if not snapshot.interrupts:
            return steps
        itype = snapshot.interrupts[0].value.get("type")
        if itype not in ("flight_selection", "hotel_selection") or itype in stop_before:
            return steps
        option_id = snapshot.interrupts[0].value["options"][0]["option_id"]
        async for event in compiled_graph.astream(Command(resume={"option_id": option_id}), config=config, stream_mode="updates"):
            steps.extend(event.keys())


@pytest.fixture(autouse=True)
def _no_admin_alerts_from_other_tests(request, monkeypatch):
    """The test database is the developer's own: tests that trigger refunds, bookings or sign-ups would otherwise fill the Super Admin's
    notification bell with fake alerts. Only the notification tests themselves raise real ones."""
    if request.module.__name__.endswith("test_admin_notifications_db"):
        return
    from app.platform import admin_alerts

    async def _no_alert(**kwargs):
        return None

    monkeypatch.setattr(admin_alerts, "raise_alert", _no_alert)
