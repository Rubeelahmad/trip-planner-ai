"""Shared state schema for the trip-planning multi-agent graph.

Every node reads/writes this single `AgentState`. Keeping the contract in
one place is what lets the supervisor and worker nodes stay decoupled —
each node only needs to know the field names, not each other's internals.
"""
from typing import Annotated, Any, Literal

from langchain_core.messages import AnyMessage
from langgraph.graph.message import add_messages
from pydantic import BaseModel, Field
from typing_extensions import TypedDict

AgentName = Literal[
    "weather_agent", "flights_agent", "hotels_agent", "itinerary_agent"
]

# All agents the supervisor is allowed to route to, plus the two terminal
# routing decisions it can make once enough data has been gathered.
SUPERVISOR_ROUTES = (
    "weather_agent",
    "flights_agent",
    "hotels_agent",
    "itinerary_agent",
    "approval",
)


class TripDetails(BaseModel):
    """Structured trip parameters, incrementally filled in as the
    conversation progresses. Every field is optional at the type level —
    `missing_required_fields()` is what enforces what's actually needed
    before agents can run."""

    origin: str | None = Field(None, description="Departure city, if known")
    origin_auto_detected: bool = Field(
        False, description="True if origin was inferred from the traveler's IP rather than stated by them"
    )
    destination: str | None = Field(None, description="Destination city/country")
    start_date: str | None = Field(None, description="YYYY-MM-DD")
    end_date: str | None = Field(None, description="YYYY-MM-DD")
    duration_days: int | None = Field(None, description="Trip length in days, if dates aren't exact")
    adults: int = Field(1, description="Number of travelers")
    budget: float | None = Field(None, description="Total budget, if mentioned")
    home_currency: str | None = Field(None, description="3-letter currency code, e.g. USD")
    preferences: str | None = Field(None, description="Free-text style/preferences, e.g. 'budget backpacking', 'luxury family trip'")
    dates_assumed: bool = Field(False, description="True if exact dates were auto-assumed rather than given by the user")
    # Deterministically recomputed every extract_details turn from the
    # conversation's own wording (see extractor.py's _FLIGHT_WORDS/
    # _HOTEL_WORDS) — never LLM-guessed. Both default True ("plan my
    # trip" with no domain narrowing means a full trip); one goes False
    # only when the traveler has so far mentioned one domain's words and
    # not the other's (e.g. "find me hotels in rome" never mentions
    # flights). supervisor.py uses these to decide which of
    # flights_agent/hotels_agent are actually mandatory before an
    # itinerary is drafted, instead of always forcing both.
    wants_flights: bool = Field(True, description="System-computed — not extracted from text directly")
    wants_hotels: bool = Field(True, description="System-computed — not extracted from text directly")

    def missing_required_fields(self, *, strict: bool = False, wants_flights: bool = True) -> list[str]:
        """What must be known before planning can start. `strict` (WhatsApp) never
        lets a gap be filled with a guess: it also needs the departure city for a
        flight search, an explicit departure date, and a trip length or return date."""
        missing = []
        if not self.destination:
            missing.append("destination")
        if strict:
            if wants_flights and not self.origin:
                missing.append("departure city")
            if not self.start_date:
                missing.append("departure date")
            if not self.end_date and not self.duration_days:
                missing.append("trip length or return date")
            return missing
        if not self.start_date and not self.duration_days:
            missing.append("travel dates or trip length")
        return missing


class AgentTraceEntry(TypedDict):
    agent: str
    summary: str


class AgentState(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]
    thread_id: str

    trip_request: dict[str, Any]
    missing_fields: list[str]

    # Best-effort city/country guessed from the traveler's IP address at
    # the start of the thread (see app/tools/ip_geolocation.py) — None
    # whenever it couldn't be determined (local dev, a lookup failure).
    # extract_details falls back to this for `origin` only when nothing
    # else (the conversation, a prior turn) provided one, so a trip can be
    # planned without ever asking "where are you flying from?" first.
    client_location_hint: str | None

    # True for channels where a missing detail must be asked, never guessed
    # (WhatsApp): no assumed departure city or dates. Absent on older threads = False.
    strict_inputs: bool

    next_agent: str
    completed_agents: list[str]
    supervisor_hops: int
    agent_trace: list[AgentTraceEntry]

    geocode_result: dict[str, Any] | None
    weather_result: dict[str, Any] | None
    flights_result: dict[str, Any] | None
    hotels_result: dict[str, Any] | None

    # The single flight/hotel offer the traveler picked at the
    # select_flight/select_hotel human-in-the-loop steps (see
    # app/agents/selection.py) — None until that step has run, and stays
    # None (falls back to the raw *_result data) when there was nothing to
    # choose between. The itinerary is grounded in these once set.
    selected_flight: dict[str, Any] | None
    selected_hotel: dict[str, Any] | None

    itinerary_draft: str | None
    guardrail_notes: list[str]
    guardrail_retry_feedback: str | None
    output_retries: int

    awaiting_human: bool
    final_response: str | None
    trip_search_id: int | None

    # The traveler's UI language ("en"/"ar") — set from the HTTP request on
    # every turn (see runner.py), not just at thread creation, so a
    # mid-conversation language switch is picked up by the next itinerary
    # draft and clarifying question. Always "en" or "ar"; never None.
    language: str


def new_state(
    thread_id: str,
    trip_request: dict | None = None,
    client_location_hint: str | None = None,
    language: str = "en",
    strict_inputs: bool = False,
) -> dict:
    """Fields to seed on the *first* turn of a thread. On subsequent turns
    the checkpointer restores the previous state and we only merge in the
    new user message, so this is only used when a thread has no checkpoint
    yet."""
    return {
        "thread_id": thread_id,
        "trip_request": trip_request or {},
        "missing_fields": [],
        "client_location_hint": client_location_hint,
        "strict_inputs": strict_inputs,
        "next_agent": "",
        "completed_agents": [],
        "supervisor_hops": 0,
        "agent_trace": [],
        "geocode_result": None,
        "weather_result": None,
        "flights_result": None,
        "hotels_result": None,
        "selected_flight": None,
        "selected_hotel": None,
        "itinerary_draft": None,
        "guardrail_notes": [],
        "guardrail_retry_feedback": None,
        "output_retries": 0,
        "awaiting_human": False,
        "final_response": None,
        "language": language if language in ("en", "ar") else "en",
        "trip_search_id": None,
    }
