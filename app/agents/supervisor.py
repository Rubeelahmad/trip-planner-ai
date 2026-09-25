"""The supervisor: a small, fast LLM call that decides which specialist
agent should act next, given what's already been gathered for this trip.

This is the routing core the user asked for explicitly — a real model
decision (not a hardcoded if/else chain), constrained to a fixed set of
valid destinations via structured output, with a deterministic hop-limit
safety net so a confused model can never loop forever.
"""
import logging
from typing import Literal

from langchain_core.messages import SystemMessage
from langgraph.graph import END
from langgraph.types import Command
from pydantic import BaseModel, Field

from app.agents.llm_utils import ainvoke_structured_with_retry
from app.agents.state import AgentState
from app.config import settings
from app.llm import get_llm

logger = logging.getLogger("trip_planner.supervisor")

_NextAgent = Literal["weather_agent", "flights_agent", "hotels_agent", "itinerary_agent", "approval"]
_WORKER_AGENTS = ("weather_agent", "flights_agent", "hotels_agent")


class SupervisorDecision(BaseModel):
    next: _NextAgent = Field(description="The single specialist agent that should act next")
    reasoning: str = Field(description="One short sentence explaining the choice")


_SYSTEM_TEMPLATE = """You are the supervisor of a trip-planning multi-agent \
system. You do not gather data or write itineraries yourself — you only \
decide which specialist acts next, one at a time.

Specialists available:
- weather_agent: looks up the destination's weather forecast
- flights_agent: searches flight offers (needs an origin to be useful, but \
can still run to show general options if origin is unknown)
- hotels_agent: searches hotel offers at the destination
- itinerary_agent: writes the final day-by-day itinerary from whatever data \
has been gathered so far
- approval: presents the finished itinerary draft to the user for approval \
(choose this ONLY when an itinerary draft already exists)

Trip details so far: {trip_request}
Already completed this turn: {completed}
Data gathered: weather={has_weather}, flights={has_flights}, hotels={has_hotels}
Itinerary draft exists: {has_itinerary}

Rules:
- Don't re-run a specialist that's already completed unless the latest \
message explicitly asks to redo/change that part.
- Prefer gathering weather, flights, and hotels (whichever are still \
missing and relevant) before itinerary_agent.
- Choose itinerary_agent once the relevant data-gathering agents are done \
(you don't need all three if the user only asked about e.g. hotels).
- Choose approval only after an itinerary draft already exists.
"""


def _force_route(state: AgentState) -> _NextAgent:
    """Deterministic fallback used once the hop budget is exhausted, so the
    graph always converges to a final answer."""
    if state.get("itinerary_draft"):
        return "approval"
    return "itinerary_agent"


def _next_uncompleted_worker(completed: list[str]) -> _NextAgent | None:
    for agent in _WORKER_AGENTS:
        if agent not in completed:
            return agent
    return None


async def supervisor(state: AgentState) -> Command:
    hops = state.get("supervisor_hops", 0) + 1

    if hops > settings.max_supervisor_hops:
        logger.warning("supervisor hop limit reached, forcing route")
        return Command(
            goto=_force_route(state),
            update={"supervisor_hops": hops},
        )

    completed = state.get("completed_agents", [])
    prompt = _SYSTEM_TEMPLATE.format(
        trip_request=state.get("trip_request", {}),
        completed=completed or "none",
        has_weather=bool(state.get("weather_result")),
        has_flights=bool(state.get("flights_result")),
        has_hotels=bool(state.get("hotels_result")),
        has_itinerary=bool(state.get("itinerary_draft")),
    )

    llm = get_llm()
    # Unlike extractor.py, this prompt has no "ask a clarifying question"
    # escape valve — it's a forced single-choice-among-named-options task,
    # which tool-calling (the with_structured_output default) handles
    # reliably. json_schema mode was tried here too and measured far less
    # reliable for this specific prompt shape (live testing against the
    # real prompt: function_calling 5/5 correct vs. json_schema 1/4, the
    # rest echoing the JSON schema itself instead of an instance).
    structured_llm = llm.with_structured_output(SupervisorDecision)

    try:
        decision = await ainvoke_structured_with_retry(
            structured_llm, [SystemMessage(content=prompt), *state["messages"][-6:]]
        )
        next_agent = decision.next
        logger.info("supervisor -> %s (%s)", next_agent, decision.reasoning)
    except Exception:  # noqa: BLE001 - never let routing crash the turn
        logger.exception("supervisor decision failed after retry, using deterministic fallback")
        next_agent = _force_route(state)

    # Hard guard: never let the model re-select a worker that already ran
    # this turn, even if it misjudges its own "don't repeat" instruction —
    # deterministically move on instead of relying purely on the LLM.
    if next_agent in _WORKER_AGENTS and next_agent in completed:
        fallback = _next_uncompleted_worker(completed)
        next_agent = fallback or _force_route(state)
        logger.info("supervisor override: already-completed worker requested, routing to %s instead", next_agent)

    # Hard guard: "approval" is only gated by a prompt sentence — never let
    # the model send an empty/non-existent draft to the human-in-the-loop
    # approval step.
    if next_agent == "approval" and not state.get("itinerary_draft"):
        logger.info("supervisor override: approval requested with no itinerary_draft yet, routing to itinerary_agent instead")
        next_agent = "itinerary_agent"

    return Command(
        goto=next_agent,
        update={"supervisor_hops": hops, "next_agent": next_agent},
    )
