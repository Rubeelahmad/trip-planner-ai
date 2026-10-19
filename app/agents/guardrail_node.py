"""Graph node wrapping the output guardrail: validates the itinerary draft
before it's ever shown to a human, retrying the synthesis step a bounded
number of times on hard structural failures."""
import logging

from langgraph.types import Command

from app.agents.state import AgentState
from app.config import settings
from app.guardrails.output_guardrails import check_output, sanitize_output

logger = logging.getLogger("trip_planner.guardrails")


async def output_guardrail_node(state: AgentState) -> Command:
    data = {
        "flights_result": state.get("flights_result"),
        "hotels_result": state.get("hotels_result"),
    }
    result = check_output(state.get("itinerary_draft") or "", data)
    notes = [*state.get("guardrail_notes", []), *result.notes]

    retries = state.get("output_retries", 0)
    if not result.ok and result.should_retry and retries < settings.max_guardrail_retries:
        logger.warning("output guardrail rejected draft: %s (retry %d)", result.reason, retries + 1)
        return Command(
            goto="itinerary_agent",
            update={
                "output_retries": retries + 1,
                "guardrail_notes": notes,
                "guardrail_retry_feedback": result.reason,
            },
        )

    draft = state.get("itinerary_draft") or ""
    safe_draft, changes = sanitize_output(draft)
    if changes:
        logger.warning("output guardrail sanitised the draft: %s", ", ".join(changes))
        notes = [*notes, *changes]
        return Command(goto="approval", update={"guardrail_notes": notes, "itinerary_draft": safe_draft})
    return Command(goto="approval", update={"guardrail_notes": notes})
