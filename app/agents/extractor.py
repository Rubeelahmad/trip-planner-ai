"""Extraction node: turns the free-text conversation into a structured
`TripDetails` object, merging with whatever was already known from earlier
turns in this thread."""
import logging
import re
from datetime import datetime, timezone

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.types import Command
from pydantic import BaseModel, Field

from app.agents.dates import resolve_dates
from app.agents.llm_utils import ainvoke_structured_with_retry
from app.agents.state import AgentState, TripDetails
from app.llm import get_llm

logger = logging.getLogger("trip_planner.extractor")

_SYSTEM_TEMPLATE = """You extract structured trip-planning details from a \
conversation between a user and a travel-planning assistant. Today's date is \
{today}.

Currently known trip details (JSON): {known}

Read the conversation and output the FULL updated set of trip details:
- Keep any previously known field the user hasn't contradicted.
- Fill in or overwrite fields mentioned anywhere in the conversation, \
especially the latest message.
- Resolve relative dates/durations against today's date where possible \
(e.g. "next month for a week" -> concrete start_date + duration_days).
- Only set a field if you're reasonably confident; otherwise leave it null \
— including `adults`: leave it null if the traveler count wasn't mentioned \
in this conversation, don't guess a default.
"""


class ExtractedTripDetails(BaseModel):
    """What the LLM extracts from raw text: every field nullable, since
    "not mentioned this turn" (None) must stay distinguishable from "the
    user said 1 adult" (1) so `_merge` doesn't clobber previously-known
    values with the model's own field defaults. `dates_assumed` is
    deliberately absent — it's a system-computed flag from
    `resolve_dates`, never something to extract from user text."""

    origin: str | None = None
    destination: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    duration_days: int | None = None
    adults: int | None = Field(None, description="Number of travelers, only if explicitly mentioned")
    budget: float | None = None
    home_currency: str | None = None
    preferences: str | None = None


def _merge(prior: TripDetails, extracted: ExtractedTripDetails) -> TripDetails:
    merged = prior.model_copy()
    for field in ExtractedTripDetails.model_fields:
        new_value = getattr(extracted, field)
        if new_value is not None and new_value != "":
            setattr(merged, field, new_value)
    return merged


def _destination_changed(prior: TripDetails, merged: TripDetails) -> bool:
    """True only for a genuine pivot to a different destination (both known,
    both different) — not for a first-time fill-in."""
    if not prior.destination or not merged.destination:
        return False
    return prior.destination.strip().lower() != merged.destination.strip().lower()


def _dates_changed(prior: TripDetails, merged: TripDetails) -> bool:
    """True only if a start/end date or duration actually differs from a
    previously-known value (not a first-time fill-in) — same reasoning as
    _destination_changed. A genuine date change invalidates weather,
    flights, and hotels just as much as a destination pivot does (all
    three are date-dependent searches), so it gets the same full reset."""
    if prior.start_date and merged.start_date and prior.start_date != merged.start_date:
        return True
    if prior.end_date and merged.end_date and prior.end_date != merged.end_date:
        return True
    if prior.duration_days and merged.duration_days and prior.duration_days != merged.duration_days:
        return True
    return False


_FLIGHT_WORDS = re.compile(r"\b(flight|flights|fly|airfare|airline)\b", re.I)
_HOTEL_WORDS = re.compile(r"\b(hotel|hotels|stay|accommodation|room|resort)\b", re.I)
# Deliberately a broad, imprecise heuristic rather than a second LLM call:
# it can occasionally re-search a domain the user didn't strictly ask about
# (e.g. "the hotel's great but the flight is too expensive" mentions both
# domain words, so both get re-searched even though only the flight was in
# question) — an acceptable tradeoff, since the failure mode is "one extra
# search," not "silently does nothing," which is the bug this fixes.
_CHANGE_WORDS = re.compile(
    r"\b(cheap|cheaper|cheapest|expensive|budget|different|another|other|change|swap|"
    r"alternative|instead|redo|re-?search|update|upgrade|downgrade|better)\b",
    re.I,
)


def _latest_human_text(messages) -> str:
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return msg.content if isinstance(msg.content, str) else ""
    return ""


def _all_human_text(messages) -> str:
    return " ".join(
        msg.content for msg in messages if isinstance(msg, HumanMessage) and isinstance(msg.content, str)
    )


def _domain_scope_from_text(text: str) -> tuple[bool, bool]:
    has_flight = bool(_FLIGHT_WORDS.search(text))
    has_hotel = bool(_HOTEL_WORDS.search(text))
    if has_hotel and not has_flight:
        return False, True
    if has_flight and not has_hotel:
        return True, False
    return True, True


def _domain_scope(messages) -> tuple[bool, bool]:
    """(wants_flights, wants_hotels) — recomputed from the conversation's
    own wording every turn (see TripDetails.wants_flights' docstring).
    Mentioning both, or neither, means a full trip (both True); mentioning
    only one domain's words narrows to just that one — e.g. "find me
    hotels in rome" never says "flight", so flights aren't forced. If the
    traveler later also mentions the other domain (asking for flights
    too), this widens back to both True on the very next turn.

    Scans the WHOLE thread's human messages, not just the latest one —
    deliberately, so "show me hotels" then later "what about flights"
    (same trip, two turns) correctly widens to both. The caller resets
    this to just the newest message on a genuine destination/date pivot
    (see extract_details) so an earlier, unrelated trip's wording in the
    same thread ("find me hotels in rome") doesn't leak into and narrow a
    completely different later trip ("plan a trip to Muscat, Oman")."""
    return _domain_scope_from_text(_all_human_text(messages))


def _wants_fresh_worker(text: str, domain_re: re.Pattern) -> bool:
    return bool(domain_re.search(text) and _CHANGE_WORDS.search(text))


async def extract_details(state: AgentState) -> Command:
    llm = get_llm()
    # method="json_schema" (native structured-output / response_format mode)
    # rather than the with_structured_output default of tool-call-forcing —
    # some models (notably Groq's gpt-oss family) will just answer in plain
    # text instead of calling a forced tool, which errors instead of
    # extracting anything. json_schema mode doesn't have that failure mode.
    structured_llm = llm.with_structured_output(ExtractedTripDetails, method="json_schema")

    prior = TripDetails(**(state.get("trip_request") or {}))
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    system = SystemMessage(
        content=_SYSTEM_TEMPLATE.format(today=today, known=prior.model_dump_json())
    )

    try:
        extracted = await ainvoke_structured_with_retry(structured_llm, [system, *state["messages"]])
    except Exception:  # noqa: BLE001 - never let extraction crash the turn
        logger.exception("trip-detail extraction failed after retry, treating as nothing extracted")
        extracted = ExtractedTripDetails()

    merged = _merge(prior, extracted)

    if extracted.origin:
        # The traveler (or an earlier auto-fill) genuinely stated an origin
        # this turn — no longer just a guess.
        merged.origin_auto_detected = False
    elif not merged.origin and state.get("client_location_hint"):
        # Never asked for — filled in silently from their IP so the
        # traveler is never interrupted with "where are you flying from?"
        # when they didn't mention it. Surfaced to the UI via
        # `origin_auto_detected` so the itinerary can label it rather than
        # presenting a guess as something the traveler said.
        merged.origin = state["client_location_hint"]
        merged.origin_auto_detected = True

    missing = merged.missing_required_fields()

    if missing:
        return Command(
            goto="clarify",
            update={"trip_request": merged.model_dump(), "missing_fields": missing},
        )

    merged = resolve_dates(merged)
    destination_pivot = _destination_changed(prior, merged)
    pivoted = destination_pivot or _dates_changed(prior, merged)
    merged.wants_flights, merged.wants_hotels = (
        # Re-anchor scope to just this turn's own wording ONLY on a genuine
        # destination pivot — an earlier, unrelated trip's "find me hotels
        # in rome" must not narrow a later, different "plan a trip to
        # Muscat, Oman" just because they're in the same thread. Deliberately
        # NOT keyed off _dates_changed too: re-extracting the same trip's
        # dates on every turn can shift by a day/duration purely from LLM
        # non-determinism (see the regression this caused — "add a flight"
        # on an already-hotel-selected trip spuriously looked like a dates
        # pivot, which narrowed scope down to just "flight" from that one
        # revise message and permanently locked hotels_agent out of scope).
        # A same-destination trip's scope should stay cumulative regardless
        # of a same-trip date wobble.
        _domain_scope_from_text(_latest_human_text(state["messages"]))
        if destination_pivot
        else _domain_scope(state["messages"])
    )
    update: dict = {"trip_request": merged.model_dump(), "missing_fields": []}

    if pivoted:
        # The user pivoted to a different trip, or changed the dates —
        # either way, any previously gathered weather/flights/hotels/
        # itinerary data described the old trip and would otherwise be
        # silently reused. Reset the gathering/drafting cycle; trip_request
        # (and the conversation history) still carries forward.
        update.update(
            {
                "completed_agents": [],
                "geocode_result": None,
                "weather_result": None,
                "flights_result": None,
                "hotels_result": None,
                "selected_flight": None,
                "selected_hotel": None,
                "itinerary_draft": None,
                "guardrail_notes": [],
                "output_retries": 0,
                "supervisor_hops": 0,
            }
        )
    else:
        # No date/destination pivot — but the user might still be asking
        # for different flight/hotel options within the same trip (e.g.
        # "show me a cheaper hotel" during a revise). supervisor.py has a
        # hard guard against ever re-selecting an already-completed
        # worker, so clearing just that worker's completed-agent entry
        # (and its stale result/selection) is what actually makes that
        # request possible instead of silently doing nothing.
        latest_text = _latest_human_text(state["messages"])
        workers_to_redo = set()
        if _wants_fresh_worker(latest_text, _FLIGHT_WORDS):
            workers_to_redo.add("flights_agent")
        if _wants_fresh_worker(latest_text, _HOTEL_WORDS):
            workers_to_redo.add("hotels_agent")

        if workers_to_redo:
            update["completed_agents"] = [
                a for a in state.get("completed_agents", []) if a not in workers_to_redo
            ]
            update["itinerary_draft"] = None
            update["supervisor_hops"] = 0
            update["output_retries"] = 0
            if "flights_agent" in workers_to_redo:
                update["flights_result"] = None
                update["selected_flight"] = None
            if "hotels_agent" in workers_to_redo:
                update["hotels_result"] = None
                update["selected_hotel"] = None

    return Command(goto="supervisor", update=update)
