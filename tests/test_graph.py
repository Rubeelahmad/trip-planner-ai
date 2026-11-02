"""End-to-end tests of the compiled LangGraph state machine (Command
routing between supervisor/workers/itinerary/guardrail/approval, the
clarify and approval human-in-the-loop interrupts, and thread_id-scoped
resumability) using a fake LLM and stubbed travel-API tools — no network,
no Postgres, no API key required.
"""
import pytest
from langchain_core.messages import HumanMessage
from langgraph.types import Command

from app.agents.state import new_state
from tests.conftest import FlightsOverride, HotelsOverride, StructuredFake, resume_past_selection

_MULTI_FLIGHTS = {
    "origin": "JFK",
    "destination": "NRT",
    "offers": [
        {"price": "600.00", "currency": "USD", "itineraries": [{"duration": "PT14H0M", "segments": []}]},
        {"price": "450.00", "currency": "USD", "itineraries": [{"duration": "PT20H0M", "segments": []}]},
        {"price": "900.00", "currency": "USD", "itineraries": [{"duration": "PT9H0M", "segments": []}]},
    ],
}
_MULTI_HOTELS = {
    "city": "Tokyo",
    "hotels": [
        {"name": "Budget Tokyo", "hotel_id": "H1", "price": "80.00", "currency": "USD", "room_type": "STANDARD", "rating": "3"},
        {"name": "Mid Tokyo", "hotel_id": "H2", "price": "150.00", "currency": "USD", "room_type": "DELUXE", "rating": "4.5"},
        {"name": "Lux Tokyo", "hotel_id": "H3", "price": "300.00", "currency": "USD", "room_type": "SUITE", "rating": "4.9"},
    ],
}


@pytest.mark.asyncio
async def test_happy_path_gathers_data_then_waits_for_approval(compiled_graph):
    config = {"configurable": {"thread_id": "t-happy"}}
    seed = new_state("t-happy")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    steps = []
    async for event in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        steps.extend(event.keys())

    # Single-offer flight/hotel fakes now still interrupt to ask (just no
    # second option to pick from) rather than auto-selecting — step past
    # both before checking the final approval state. hotels_agent doesn't
    # run until AFTER the flight_selection interrupt is resumed (sequential
    # supervisor hops), so its step name only shows up in this resume.
    steps.extend(await resume_past_selection(compiled_graph, config))
    snapshot = await compiled_graph.aget_state(config)

    # Every data-gathering agent ran exactly once, in a sensible order,
    # before the itinerary was drafted.
    assert steps.index("weather_agent") < steps.index("itinerary_agent")
    assert steps.index("flights_agent") < steps.index("itinerary_agent")
    assert steps.index("hotels_agent") < steps.index("itinerary_agent")
    assert steps.count("weather_agent") == 1
    assert steps.count("flights_agent") == 1
    assert steps.count("hotels_agent") == 1

    assert snapshot.next == ("approval",)
    assert len(snapshot.interrupts) == 1
    assert snapshot.interrupts[0].value["type"] == "approval"
    assert snapshot.values["itinerary_draft"]
    assert snapshot.values["weather_result"] and snapshot.values["flights_result"] and snapshot.values["hotels_result"]
    assert snapshot.values["trip_request"]["destination"] == "Japan"
    assert snapshot.values["trip_request"]["dates_assumed"] is True


@pytest.mark.asyncio
async def test_explicit_no_flights_request_never_runs_flights_agent(compiled_graph):
    """A traveler who explicitly says they don't need flights must not be
    forced through a flight search (a hotels-only mention alone no longer
    narrows the trip — see extractor._domain_scope — but an explicit
    opt-out still does)."""
    StructuredFake.trip_details_override = {"destination": "Rome", "duration_days": 3, "adults": 1}
    config = {"configurable": {"thread_id": "t-hotels-only"}}
    seed = new_state("t-hotels-only")
    seed["messages"] = [HumanMessage(content="find me hotels in rome for 3 days, no flights needed")]
    seed["trip_search_id"] = 1

    steps = []
    async for event in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        steps.extend(event.keys())

    assert "hotels_agent" in steps
    assert "flights_agent" not in steps

    # Still a single hotel offer, but that now still interrupts to ask.
    await resume_past_selection(compiled_graph, config)
    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.next == ("approval",)
    assert snapshot.values["trip_request"]["wants_flights"] is False
    assert snapshot.values["trip_request"]["wants_hotels"] is True
    assert snapshot.values.get("selected_flight") is None
    assert snapshot.values.get("selected_hotel")


@pytest.mark.asyncio
async def test_hotel_only_wording_still_offers_flights_and_hotels(compiled_graph):
    """A prompt that only mentions '5-star hotels' must still run BOTH the
    flight and hotel steps (each with its own skip), not silently go
    hotels-only."""
    StructuredFake.trip_details_override = {"destination": "Paris", "duration_days": 7, "adults": 2}
    config = {"configurable": {"thread_id": "t-hotel-wording-both"}}
    seed = new_state("t-hotel-wording-both")
    seed["messages"] = [HumanMessage(content="Plan a 7-day luxury trip to Paris with 5-star hotels for 2 people")]
    seed["trip_search_id"] = 1

    steps = []
    async for event in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        steps.extend(event.keys())
    steps.extend(await resume_past_selection(compiled_graph, config))

    assert "flights_agent" in steps and "hotels_agent" in steps
    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.values["trip_request"]["wants_flights"] is True
    assert snapshot.values["trip_request"]["wants_hotels"] is True


@pytest.mark.asyncio
async def test_destination_pivot_resets_domain_scope_not_just_gathered_data(compiled_graph):
    """Regression test: an earlier, unrelated 'find me hotels in rome' must
    not narrow a LATER, different trip in the same thread ('plan a trip to
    Muscat, Oman') to hotels-only too — that generic full-trip request
    mentions neither domain word, so it must default back to both flights
    AND hotels once it's clearly a different trip (see extractor.py's
    pivoted-vs-continuing branch in _domain_scope)."""
    StructuredFake.trip_details_override = {"destination": "Rome", "duration_days": 3, "adults": 1}
    config = {"configurable": {"thread_id": "t-pivot-scope"}}
    seed = new_state("t-pivot-scope")
    seed["messages"] = [HumanMessage(content="find me hotels in rome for 3 days, no flights needed")]
    seed["trip_search_id"] = 1

    steps = []
    async for event in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        steps.extend(event.keys())
    assert "hotels_agent" in steps
    assert "flights_agent" not in steps

    StructuredFake.trip_details_override = {"destination": "Muscat, Oman", "duration_days": 4, "adults": 1}
    continuation_input = {
        "messages": [HumanMessage(content="Plan a 4-day trip to Muscat, Oman")],
        "trip_search_id": 2,
        "final_response": None,
        "supervisor_hops": 0,
        "output_retries": 0,
        "guardrail_notes": [],
    }
    steps2 = []
    async for event in compiled_graph.astream(continuation_input, config=config, stream_mode="updates"):
        steps2.extend(event.keys())
    # hotels_agent doesn't run until after the (single-offer) flight
    # selection interrupt is resumed — see resume_past_selection's docstring.
    steps2.extend(await resume_past_selection(compiled_graph, config))

    assert "flights_agent" in steps2
    assert "hotels_agent" in steps2

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.values["trip_request"]["destination"] == "Muscat, Oman"
    assert snapshot.values["trip_request"]["wants_flights"] is True
    assert snapshot.values["trip_request"]["wants_hotels"] is True


@pytest.mark.asyncio
async def test_revise_adding_flight_to_hotels_only_trip_does_not_lock_hotels_out_of_scope(compiled_graph):
    """Regression test: a live LLM re-extracting the SAME trip's dates on a
    revise turn can shift them slightly (pure model non-determinism, not a
    real pivot) — e.g. duration_days 3 -> 4 for the same Rome trip. That
    alone used to get treated the same as a genuine destination pivot for
    domain-scope purposes, re-anchoring scope to just that revise message's
    own wording ("...also find flight options...", no "hotel" word) and
    permanently locking hotels_agent out of scope even though a hotel was
    already selected. Domain scope must only re-anchor on an actual
    destination change, not a same-trip date wobble."""
    StructuredFake.trip_details_override = {"destination": "Rome", "duration_days": 3, "adults": 1}
    config = {"configurable": {"thread_id": "t-revise-add-flight"}}
    seed = new_state("t-revise-add-flight")
    seed["messages"] = [HumanMessage(content="find me hotels in rome for 3 days, no flights needed")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    await resume_past_selection(compiled_graph, config)
    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "approval"
    assert snapshot.values["selected_hotel"]
    assert snapshot.values["trip_request"]["wants_flights"] is False

    # Same destination, but the fake extractor now returns a different
    # duration_days — simulating a live LLM's non-deterministic
    # re-extraction of the same trip's dates, not a real pivot.
    StructuredFake.trip_details_override = {"destination": "Rome", "duration_days": 4, "adults": 1}
    steps = []
    async for event in compiled_graph.astream(
        Command(resume={"decision": "revise", "feedback": "Yes, please also find flight options for this trip."}),
        config=config, stream_mode="updates",
    ):
        steps.extend(event.keys())
    # hotels_agent doesn't run until after the (single-offer) flight
    # selection interrupt is resumed — see resume_past_selection's docstring.
    steps.extend(await resume_past_selection(compiled_graph, config))

    assert "flights_agent" in steps
    assert "hotels_agent" in steps  # must re-gather, not get silently blocked as "out of scope"

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.values["trip_request"]["wants_flights"] is True
    assert snapshot2.values["trip_request"]["wants_hotels"] is True
    assert snapshot2.values["selected_flight"]
    assert snapshot2.values["selected_hotel"]


@pytest.mark.asyncio
async def test_revise_reuses_gathered_data_without_rerunning_workers(compiled_graph):
    config = {"configurable": {"thread_id": "t-revise"}}
    seed = new_state("t-revise")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)

    steps = []
    async for event in compiled_graph.astream(
        Command(resume={"decision": "revise", "feedback": "make it cheaper"}),
        config=config,
        stream_mode="updates",
    ):
        steps.extend(event.keys())

    # A revision should go straight back to drafting, not re-run the
    # (already-completed) data-gathering agents.
    assert "weather_agent" not in steps
    assert "flights_agent" not in steps
    assert "hotels_agent" not in steps
    assert "itinerary_agent" in steps

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.next == ("approval",)
    assert snapshot.interrupts[0].value["type"] == "approval"


@pytest.mark.asyncio
async def test_approve_terminates_with_final_response(compiled_graph):
    config = {"configurable": {"thread_id": "t-approve"}}
    seed = new_state("t-approve")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)

    async for _ in compiled_graph.astream(
        Command(resume={"decision": "approve"}), config=config, stream_mode="updates"
    ):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.next == ()
    assert not snapshot.interrupts
    assert snapshot.values["final_response"]


@pytest.mark.asyncio
async def test_missing_destination_triggers_clarification_interrupt(compiled_graph):
    StructuredFake.trip_details_override = {}  # simulate the extractor finding nothing

    config = {"configurable": {"thread_id": "t-clarify"}}
    seed = new_state("t-clarify")
    seed["messages"] = [HumanMessage(content="hi, can you help me travel somewhere")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.next == ("clarify",)
    assert len(snapshot.interrupts) == 1
    payload = snapshot.interrupts[0].value
    assert payload["type"] == "clarification"
    assert "destination" in payload["missing_fields"]


@pytest.mark.asyncio
async def test_bare_greeting_gets_a_friendly_menu_not_a_field_question(compiled_graph):
    """Regression test: a bare 'hi'/'hello' with zero travel signal must
    get a human-sounding greeting offering to plan a trip/search flights/
    search hotels — not the robotic 'could you tell me your travel dates'
    question, which assumes trip-planning intent that was never given."""
    StructuredFake.trip_details_override = {}
    config = {"configurable": {"thread_id": "t-bare-greeting"}}
    seed = new_state("t-bare-greeting")
    seed["messages"] = [HumanMessage(content="hi")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    payload = snapshot.interrupts[0].value
    assert payload["type"] == "clarification"
    assert "travel dates" not in payload["question"]
    assert "plan a full trip" in payload["question"].lower()


@pytest.mark.asyncio
async def test_greeting_with_real_intent_still_gets_field_question(compiled_graph):
    """'hi, can you help me travel somewhere' carries actual intent (just
    no destination yet) — must still get the normal field-listing
    question, not the bare-greeting menu."""
    StructuredFake.trip_details_override = {}
    config = {"configurable": {"thread_id": "t-greeting-with-intent"}}
    seed = new_state("t-greeting-with-intent")
    seed["messages"] = [HumanMessage(content="hi, can you help me travel somewhere")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    payload = snapshot.interrupts[0].value
    assert "travel dates" in payload["question"]


@pytest.mark.asyncio
async def test_clarify_answer_resumes_into_extraction(compiled_graph):
    StructuredFake.trip_details_override = {}
    config = {"configurable": {"thread_id": "t-clarify-resume"}}
    seed = new_state("t-clarify-resume")
    seed["messages"] = [HumanMessage(content="hi")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    # Now let the (fake) extractor "understand" the follow-up answer.
    # A model may report the country for a typed city; the quote proves the traveler named a place.
    StructuredFake.trip_details_override = {"destination": "Japan", "destination_quote": "Tokyo", "duration_days": 7, "adults": 1}
    async for _ in compiled_graph.astream(
        Command(resume={"answer": "Tokyo, for a week"}), config=config, stream_mode="updates"
    ):
        pass
    await resume_past_selection(compiled_graph, config)

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.values["trip_request"]["destination"] == "Japan"
    # Should have proceeded past clarification into data-gathering/approval.
    assert snapshot.next in (("approval",), ())


@pytest.mark.asyncio
async def test_continuation_message_preserves_prior_state(compiled_graph):
    """Regression test for a state-wiping bug: runner.py's continuation
    path (an existing thread's non-resume follow-up message) must send
    only `{"messages": [...], ...per-turn bookkeeping}` — never a full
    new_state() — or the checkpoint's trip_request/gathered data gets
    silently reset to blank on every message after the first."""
    config = {"configurable": {"thread_id": "t-continue"}}
    seed = new_state("t-continue")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)
    async for _ in compiled_graph.astream(
        Command(resume={"decision": "approve"}), config=config, stream_mode="updates"
    ):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.values["final_response"]
    assert snapshot.values["trip_request"]["destination"] == "Japan"

    # This mirrors exactly what app/agents/runner.py sends for a plain
    # follow-up message on an existing thread (see astream_turn's
    # non-resume, non-new-thread branch) — NOT a fresh new_state().
    continuation_input = {
        "messages": [HumanMessage(content="Also check hotels near the airport")],
        "trip_search_id": 2,
        "final_response": None,
        "supervisor_hops": 0,
        "output_retries": 0,
        "guardrail_notes": [],
    }
    async for _ in compiled_graph.astream(continuation_input, config=config, stream_mode="updates"):
        pass
    # hotels_agent (and hotels_result) doesn't run until after the
    # (single-offer) flight selection interrupt is resumed.
    await resume_past_selection(compiled_graph, config)

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.values["trip_request"]["destination"] == "Japan"
    assert snapshot2.values["weather_result"] is not None
    assert snapshot2.values["flights_result"] is not None
    assert snapshot2.values["hotels_result"] is not None
    assert "weather_agent" in snapshot2.values["completed_agents"]


@pytest.mark.asyncio
async def test_destination_pivot_resets_gathered_data(compiled_graph):
    """A genuine pivot to a different destination mid-thread should reset
    the gathering/drafting cycle (old destination's data would otherwise
    be silently reused for the new one) while still preserving thread
    continuity (no wholesale new_state() reseed)."""
    config = {"configurable": {"thread_id": "t-pivot"}}
    seed = new_state("t-pivot")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.values["trip_request"]["destination"] == "Japan"

    StructuredFake.trip_details_override = {"destination": "Italy", "duration_days": 5, "adults": 1}
    continuation_input = {
        "messages": [HumanMessage(content="Actually, plan me a trip to Italy instead")],
        "trip_search_id": 2,
        "final_response": None,
        "supervisor_hops": 0,
        "output_retries": 0,
        "guardrail_notes": [],
    }
    async for _ in compiled_graph.astream(continuation_input, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.values["trip_request"]["destination"] == "Italy"
    # Full re-gather cycle ran again (fresh approval interrupt), not a
    # stale reuse of Japan's data.
    assert snapshot2.next == ("approval",)


@pytest.mark.asyncio
async def test_approval_rejects_invalid_decision_and_reprompts(compiled_graph):
    """Regression test: a malformed/stale resume payload at the approval
    interrupt (e.g. a clarification-shaped answer landing on a thread
    that's actually paused at approval — the "two tabs" scenario) must
    never be silently treated as approval."""
    config = {"configurable": {"thread_id": "t-invalid-approval"}}
    seed = new_state("t-invalid-approval")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1
    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "approval"

    async for _ in compiled_graph.astream(
        Command(resume={"answer": "Tokyo"}), config=config, stream_mode="updates"
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    # NB: LangGraph's `.next` can report `()` even with a pending interrupt
    # when a node re-interrupts itself mid-execution (a langgraph quirk
    # confirmed via a minimal repro) — `.interrupts`/`.tasks` are the
    # reliable signal here, and resuming again below proves the graph is
    # genuinely still paused, not actually finished.
    assert snapshot2.interrupts[0].value["type"] == "approval"
    assert snapshot2.interrupts[0].value.get("error")
    assert not snapshot2.values.get("final_response")

    async for _ in compiled_graph.astream(
        Command(resume={"decision": "approve"}), config=config, stream_mode="updates"
    ):
        pass
    snapshot3 = await compiled_graph.aget_state(config)
    assert snapshot3.values["final_response"]


@pytest.mark.asyncio
async def test_supervisor_hop_limit_forces_termination(compiled_graph, monkeypatch):
    """Even if the routing model somehow never wants to stop, the graph
    must still converge to an answer within a bounded number of hops."""
    from app.config import settings

    monkeypatch.setattr(settings, "max_supervisor_hops", 2)

    config = {"configurable": {"thread_id": "t-hop-limit"}}
    seed = new_state("t-hop-limit")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)

    snapshot = await compiled_graph.aget_state(config)
    # Forced straight to itinerary/approval well before all 3 workers ran.
    assert snapshot.next == ("approval",)


@pytest.mark.asyncio
async def test_single_offer_still_asks_with_skip_available(compiled_graph):
    """Even with exactly one flight/hotel offer, select_flight/select_hotel
    must still interrupt and ask — never silently pre-pick on the
    traveler's behalf — and each ask must offer a skip. Accepting the one
    option offered (rather than skipping) is exercised here; skipping is
    covered by test_skip_flight_and_hotel_selection below."""
    config = {"configurable": {"thread_id": "t-single-offer-ask"}}
    seed = new_state("t-single-offer-ask")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    steps = []
    async for event in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        steps.extend(event.keys())

    assert "flights_agent" in steps
    # select_flight never completes a step here — it interrupts mid-node,
    # so it has no "updates" event of its own to show up in `steps`; the
    # interrupt itself (checked below) is the actual proof it ran.

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "flight_selection"
    assert len(snapshot.interrupts[0].value["options"]) == 1
    assert snapshot.interrupts[0].value["allow_skip"] is True
    flight_option_id = snapshot.interrupts[0].value["options"][0]["option_id"]

    async for _ in compiled_graph.astream(
        Command(resume={"option_id": flight_option_id}), config=config, stream_mode="updates"
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.interrupts[0].value["type"] == "hotel_selection"
    assert len(snapshot2.interrupts[0].value["options"]) == 1
    assert snapshot2.interrupts[0].value["allow_skip"] is True
    hotel_option_id = snapshot2.interrupts[0].value["options"][0]["option_id"]

    async for _ in compiled_graph.astream(
        Command(resume={"option_id": hotel_option_id}), config=config, stream_mode="updates"
    ):
        pass

    snapshot3 = await compiled_graph.aget_state(config)
    assert snapshot3.interrupts[0].value["type"] == "approval"
    assert snapshot3.values["selected_flight"]["option_id"] == "0"
    assert snapshot3.values["selected_hotel"]["option_id"] == "0"


@pytest.mark.asyncio
async def test_skip_flight_and_hotel_selection(compiled_graph):
    """A traveler can decline to pick either — e.g. they already booked
    their own flight and just want hotel help, or neither. Skipping one
    leaves `selected_*` None for that leg and still asks about the other;
    skipping both reaches the itinerary with neither selected."""
    FlightsOverride.value = dict(_MULTI_FLIGHTS)
    HotelsOverride.value = dict(_MULTI_HOTELS)

    config = {"configurable": {"thread_id": "t-skip-both"}}
    seed = new_state("t-skip-both")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "flight_selection"

    async for _ in compiled_graph.astream(Command(resume={"skip": True}), config=config, stream_mode="updates"):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.values.get("selected_flight") is None
    assert snapshot2.interrupts[0].value["type"] == "hotel_selection"

    async for _ in compiled_graph.astream(Command(resume={"skip": True}), config=config, stream_mode="updates"):
        pass

    snapshot3 = await compiled_graph.aget_state(config)
    assert snapshot3.values.get("selected_flight") is None
    assert snapshot3.values.get("selected_hotel") is None
    assert snapshot3.interrupts[0].value["type"] == "approval"
    assert snapshot3.values["itinerary_draft"]


@pytest.mark.asyncio
async def test_flight_and_hotel_selection_flow(compiled_graph):
    """With multiple offers, the graph should interrupt once for a flight
    pick and once for a hotel pick — in that order — before drafting the
    itinerary, and the itinerary should be grounded in what was picked."""
    FlightsOverride.value = dict(_MULTI_FLIGHTS)
    HotelsOverride.value = dict(_MULTI_HOTELS)

    config = {"configurable": {"thread_id": "t-select"}}
    seed = new_state("t-select")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "flight_selection"
    flight_options = snapshot.interrupts[0].value["options"]
    assert len(flight_options) == 3
    labels = {label for opt in flight_options for label in opt["labels"]}
    assert labels == {"Cheapest", "Fastest"}
    cheapest = next(o for o in flight_options if "Cheapest" in o["labels"])
    assert cheapest["price"] == "450.00"
    fastest = next(o for o in flight_options if "Fastest" in o["labels"])
    assert fastest["price"] == "900.00"

    async for _ in compiled_graph.astream(
        Command(resume={"option_id": fastest["option_id"]}), config=config, stream_mode="updates"
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.values["selected_flight"]["price"] == "900.00"
    assert snapshot2.interrupts[0].value["type"] == "hotel_selection"
    hotel_options = snapshot2.interrupts[0].value["options"]
    assert len(hotel_options) == 3
    hotel_labels = {label for opt in hotel_options for label in opt["labels"]}
    assert hotel_labels == {"Cheapest", "Top rated"}
    top_rated = next(o for o in hotel_options if "Top rated" in o["labels"])
    assert top_rated["name"] == "Lux Tokyo"

    async for _ in compiled_graph.astream(
        Command(resume={"option_id": top_rated["option_id"]}), config=config, stream_mode="updates"
    ):
        pass

    snapshot3 = await compiled_graph.aget_state(config)
    assert snapshot3.values["selected_hotel"]["name"] == "Lux Tokyo"
    assert snapshot3.interrupts[0].value["type"] == "approval"
    assert snapshot3.values["itinerary_draft"]


@pytest.mark.asyncio
async def test_flight_selection_rejects_invalid_option_and_reprompts(compiled_graph):
    FlightsOverride.value = dict(_MULTI_FLIGHTS)

    config = {"configurable": {"thread_id": "t-select-invalid"}}
    seed = new_state("t-select-invalid")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "flight_selection"

    async for _ in compiled_graph.astream(
        Command(resume={"option_id": "not-a-real-id"}), config=config, stream_mode="updates"
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.interrupts[0].value["type"] == "flight_selection"
    assert snapshot2.interrupts[0].value.get("error")
    assert not snapshot2.values.get("selected_flight")


@pytest.mark.asyncio
async def test_revise_with_cheaper_hotel_request_reselects_hotel_only(compiled_graph):
    """Regression test: 'the hotel is too expensive, find something
    cheaper' during revise must actually re-search hotels and offer a new
    pick — not silently rewrite the itinerary text around the same stale
    hotel, which is what routing revise straight to supervisor (bypassing
    extract_details) used to do, since supervisor.py's hard guard blocks
    ever re-selecting an already-completed worker."""
    HotelsOverride.value = dict(_MULTI_HOTELS)

    config = {"configurable": {"thread_id": "t-revise-hotel"}}
    seed = new_state("t-revise-hotel")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    # Flights stay the single-offer default — step past that ask, but stop
    # at the deliberately multi-offer hotel_selection this test is about.
    await resume_past_selection(compiled_graph, config, stop_before={"hotel_selection"})
    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "hotel_selection"
    mid_option_id = next(
        o["option_id"] for o in snapshot.interrupts[0].value["options"] if o["name"] == "Mid Tokyo"
    )
    async for _ in compiled_graph.astream(
        Command(resume={"option_id": mid_option_id}), config=config, stream_mode="updates"
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.interrupts[0].value["type"] == "approval"
    original_flight = snapshot2.values["selected_flight"]
    assert snapshot2.values["selected_hotel"]["name"] == "Mid Tokyo"

    steps = []
    async for event in compiled_graph.astream(
        Command(resume={"decision": "revise", "feedback": "the hotel is too expensive, find something cheaper"}),
        config=config,
        stream_mode="updates",
    ):
        steps.extend(event.keys())

    # Only the hotel side re-ran — weather/flights were never mentioned and
    # must stay untouched.
    assert "weather_agent" not in steps
    assert "flights_agent" not in steps
    assert "hotels_agent" in steps

    snapshot3 = await compiled_graph.aget_state(config)
    assert snapshot3.interrupts[0].value["type"] == "hotel_selection"
    budget_option_id = next(
        o["option_id"] for o in snapshot3.interrupts[0].value["options"] if o["name"] == "Budget Tokyo"
    )

    async for _ in compiled_graph.astream(
        Command(resume={"option_id": budget_option_id}), config=config, stream_mode="updates"
    ):
        pass

    snapshot4 = await compiled_graph.aget_state(config)
    assert snapshot4.interrupts[0].value["type"] == "approval"
    assert snapshot4.values["selected_hotel"]["name"] == "Budget Tokyo"
    # The flight was never in question — unchanged from before the revise.
    assert snapshot4.values["selected_flight"] == original_flight


@pytest.mark.asyncio
async def test_revise_with_date_change_resets_all_gathered_data(compiled_graph):
    """Regression test: a revise that changes the dates ('let's do
    December instead, for 10 days') must re-parse trip_request (previously
    impossible — revise skipped extract_details entirely) and invalidate
    the now-stale weather/flights/hotels, since all three are date-
    dependent searches."""
    config = {"configurable": {"thread_id": "t-revise-dates"}}
    seed = new_state("t-revise-dates")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    await resume_past_selection(compiled_graph, config)

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "approval"
    original_start_date = snapshot.values["trip_request"]["start_date"]

    StructuredFake.trip_details_override = {
        "destination": "Japan",
        "start_date": "2026-12-01",
        "duration_days": 10,
        "adults": 1,
    }

    steps = []
    async for event in compiled_graph.astream(
        Command(resume={"decision": "revise", "feedback": "actually let's do December instead, for 10 days"}),
        config=config,
        stream_mode="updates",
    ):
        steps.extend(event.keys())
    # hotels_agent doesn't run until after the (single-offer) flight
    # selection interrupt is resumed — see resume_past_selection's docstring.
    steps.extend(await resume_past_selection(compiled_graph, config))

    assert "weather_agent" in steps
    assert "flights_agent" in steps
    assert "hotels_agent" in steps

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.values["trip_request"]["start_date"] == "2026-12-01"
    assert snapshot2.values["trip_request"]["start_date"] != original_start_date
    assert snapshot2.interrupts[0].value["type"] == "approval"
    assert snapshot2.values["itinerary_draft"]


@pytest.mark.asyncio
async def test_approval_reselect_swaps_hotel_without_resatching(compiled_graph):
    """Regression test: the 'Edit' pencil on an already-selected hotel
    should let the traveler pick a different one already fetched — no
    re-run of hotels_agent/select_hotel at all, just an itinerary redraft
    grounded in the new pick."""
    HotelsOverride.value = dict(_MULTI_HOTELS)

    config = {"configurable": {"thread_id": "t-reselect-hotel"}}
    seed = new_state("t-reselect-hotel")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass

    await resume_past_selection(compiled_graph, config, stop_before={"hotel_selection"})
    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "hotel_selection"
    budget_option_id = next(
        o["option_id"] for o in snapshot.interrupts[0].value["options"] if o["name"] == "Budget Tokyo"
    )
    async for _ in compiled_graph.astream(
        Command(resume={"option_id": budget_option_id}), config=config, stream_mode="updates"
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.interrupts[0].value["type"] == "approval"
    original_flight = snapshot2.values["selected_flight"]
    assert snapshot2.values["selected_hotel"]["name"] == "Budget Tokyo"

    all_hotel_options = snapshot2.interrupts[0].value["data"]["all_hotel_options"]
    assert [o["name"] for o in all_hotel_options] == ["Budget Tokyo", "Mid Tokyo", "Lux Tokyo"]
    lux_index = next(i for i, o in enumerate(all_hotel_options) if o["name"] == "Lux Tokyo")

    steps = []
    async for event in compiled_graph.astream(
        Command(resume={"decision": "reselect", "domain": "hotel", "index": lux_index}),
        config=config,
        stream_mode="updates",
    ):
        steps.extend(event.keys())

    assert "hotels_agent" not in steps
    assert "select_hotel" not in steps
    assert "weather_agent" not in steps
    assert "flights_agent" not in steps
    assert "itinerary_agent" in steps

    snapshot3 = await compiled_graph.aget_state(config)
    assert snapshot3.interrupts[0].value["type"] == "approval"
    assert snapshot3.values["selected_hotel"]["name"] == "Lux Tokyo"
    assert snapshot3.values["selected_flight"] == original_flight


@pytest.mark.asyncio
async def test_approval_reselect_rejects_out_of_range_index(compiled_graph):
    HotelsOverride.value = dict(_MULTI_HOTELS)

    config = {"configurable": {"thread_id": "t-reselect-invalid"}}
    seed = new_state("t-reselect-invalid")
    seed["messages"] = [HumanMessage(content="Plan for me a trip for 7 days to Japan")]
    seed["trip_search_id"] = 1

    async for _ in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        pass
    # Steps past the single-offer default flight_selection, leaving the
    # multi-offer hotel_selection pending for the resume below.
    await resume_past_selection(compiled_graph, config, stop_before={"hotel_selection"})
    async for _ in compiled_graph.astream(
        Command(resume={"option_id": "0"}), config=config, stream_mode="updates"
    ):
        pass

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.interrupts[0].value["type"] == "approval"
    original_hotel = snapshot.values["selected_hotel"]

    async for _ in compiled_graph.astream(
        Command(resume={"decision": "reselect", "domain": "hotel", "index": 99}),
        config=config,
        stream_mode="updates",
    ):
        pass

    snapshot2 = await compiled_graph.aget_state(config)
    assert snapshot2.interrupts[0].value["type"] == "approval"
    assert snapshot2.interrupts[0].value.get("error")
    assert snapshot2.values["selected_hotel"] == original_hotel

@pytest.mark.asyncio
async def test_a_trip_style_alone_asks_for_destination_and_dates_instead_of_inventing_them(compiled_graph):
    """The bug this guards: tapping a trip-style tile ("Honeymoon") planned a trip to a city the traveler never chose. A model
    that "understands" Maldives and 7 days from a message naming only a style must be overruled: the planner asks."""
    StructuredFake.trip_details_override = {"destination": "Maldives", "destination_quote": "honeymoon", "duration_days": 7, "adults": 2}
    config = {"configurable": {"thread_id": "t-style-only"}}
    seed = new_state("t-style-only")
    seed["messages"] = [HumanMessage(content="I want to plan a honeymoon trip")]
    seed["trip_search_id"] = 1
    steps = []
    async for event in compiled_graph.astream(seed, config=config, stream_mode="updates"):
        steps.extend(event.keys())

    snapshot = await compiled_graph.aget_state(config)
    assert snapshot.next == ("clarify",)
    assert snapshot.values["trip_request"]["destination"] is None
    assert set(snapshot.values["missing_fields"]) == {"destination", "travel dates or trip length"}
    assert "flights_agent" not in steps and "hotels_agent" not in steps and "itinerary_agent" not in steps
