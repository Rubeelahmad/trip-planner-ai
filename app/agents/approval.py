"""Human-in-the-loop node: pauses the graph to show the finished itinerary
draft and waits for the user to approve it, ask for changes, or directly
swap the picked flight/hotel for a different one already fetched."""
from langchain_core.messages import HumanMessage
from langgraph.graph import END
from langgraph.types import Command, interrupt

from app.agents.selection import (
    flight_offers_from_result,
    hotel_offers_from_result,
    label_all_flight_options,
    label_all_hotel_options,
)
from app.agents.state import AgentState

_VALID_DECISIONS = {"approve", "revise", "reselect"}


def _build_payload(state: AgentState, error: str | None = None) -> dict:
    payload = {
        "type": "approval",
        "itinerary": state.get("itinerary_draft"),
        "trip_request": state.get("trip_request", {}),
        "trip_search_id": state.get("trip_search_id"),
        "guardrail_notes": state.get("guardrail_notes", []),
        "data": {
            "flights": state.get("flights_result"),
            "hotels": state.get("hotels_result"),
            "weather": state.get("weather_result"),
            "geocode": state.get("geocode_result"),
            "selected_flight": state.get("selected_flight"),
            "selected_hotel": state.get("selected_hotel"),
            # Every fetched option (not just the original top-3 shortlist)
            # so the "Edit" action on an already-selected flight/hotel can
            # offer a full re-pick without re-running the search.
            "all_flight_options": label_all_flight_options(flight_offers_from_result(state.get("flights_result"))),
            "all_hotel_options": label_all_hotel_options(hotel_offers_from_result(state.get("hotels_result"))),
        },
    }
    if error:
        payload["error"] = error
    return payload


def _is_valid_reselect(decision: dict, state: AgentState) -> bool:
    domain = decision.get("domain")
    index = decision.get("index")
    if domain not in ("flight", "hotel") or not isinstance(index, int) or isinstance(index, bool):
        return False
    offers = (
        flight_offers_from_result(state.get("flights_result"))
        if domain == "flight"
        else hotel_offers_from_result(state.get("hotels_result"))
    )
    return 0 <= index < len(offers)


def _is_valid_decision(decision, state: AgentState) -> bool:
    if not (isinstance(decision, dict) and decision.get("decision") in _VALID_DECISIONS):
        return False
    if decision["decision"] == "reselect":
        return _is_valid_reselect(decision, state)
    return True


async def human_approval(state: AgentState) -> Command:
    # Loop rather than defaulting an unrecognized reply to "approve": a
    # malformed/stale resume payload (e.g. a client resuming a *different*
    # pending interrupt, or a future frontend bug) must never silently
    # finalize a trip the user never actually saw/agreed to.
    payload = _build_payload(state)
    decision = interrupt(payload)
    while not _is_valid_decision(decision, state):
        error = (
            "يرجى اختيار الموافقة، أو طلب تعديل (مع ملاحظاتك)، أو اختيار خيار مختلف."
            if state.get("language") == "ar"
            else "Please choose approve, revise (with feedback), or pick a different option."
        )
        payload = _build_payload(state, error=error)
        decision = interrupt(payload)

    kind = decision["decision"]

    if kind == "reselect":
        # A direct swap for a flight/hotel already fetched — no need to
        # re-run the search agent at all, just redraft the itinerary
        # around the new pick.
        domain = decision["domain"]
        index = decision["index"]
        if domain == "flight":
            options = label_all_flight_options(flight_offers_from_result(state.get("flights_result")))
            update = {"selected_flight": options[index]}
        else:
            options = label_all_hotel_options(hotel_offers_from_result(state.get("hotels_result")))
            update = {"selected_hotel": options[index]}
        update.update({"itinerary_draft": None, "supervisor_hops": 0, "output_retries": 0})
        return Command(goto="itinerary_agent", update=update)

    if kind == "revise":
        feedback = decision.get("feedback") or "Please make it better."
        update = {
            "messages": [HumanMessage(content=f"Please revise the itinerary: {feedback}")],
            "itinerary_draft": None,
            "supervisor_hops": 0,
            "output_retries": 0,
        }
        # Set by app/agents/runner.py when this resume was billed as a new
        # trip search (the normal HTTP path) — not present for a caller
        # that resumes the compiled graph directly (e.g. the test suite),
        # which correctly keeps reusing the existing trip_search_id then.
        new_search_id = decision.get("_new_trip_search_id")
        if new_search_id is not None:
            update["trip_search_id"] = new_search_id
        return Command(
            # Through extract_details, not straight to supervisor — a
            # revise can carry a date change ("actually make it Oct 5-10")
            # or a request for different flight/hotel options ("cheaper
            # hotel please"), and extract_details is what re-parses
            # trip_request and clears the relevant already-completed
            # worker(s) so the supervisor is free to re-run them (see
            # extractor.py's _dates_changed / _wants_fresh_worker). Routing
            # straight to supervisor skipped all of that — the trip_request
            # never picked up date changes, and supervisor.py's hard guard
            # against re-selecting a completed worker always blocked a
            # fresh flight/hotel search regardless of what was asked.
            goto="extract_details",
            update=update,
        )

    return Command(
        goto=END,
        update={
            "final_response": state.get("itinerary_draft"),
            "awaiting_human": False,
        },
    )
