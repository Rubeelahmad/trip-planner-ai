"""Human-in-the-loop node: pauses the graph when required trip details are
missing and asks the user directly, resuming once they reply."""
from langchain_core.messages import HumanMessage
from langgraph.types import Command, interrupt

from app.agents.state import AgentState

_FIELD_PROMPTS = {
    "destination": "where you'd like to go",
    "travel dates or trip length": "your travel dates (or how many days)",
}


def _question_for(missing_fields: list[str]) -> str:
    phrases = [_FIELD_PROMPTS.get(f, f) for f in missing_fields]
    if len(phrases) == 1:
        joined = phrases[0]
    else:
        joined = ", ".join(phrases[:-1]) + " and " + phrases[-1]
    return f"I'd love to help plan this trip — could you tell me {joined}?"


async def clarify_missing_info(state: AgentState) -> Command:
    missing = state.get("missing_fields", [])
    question = _question_for(missing)

    resume_value = interrupt(
        {
            "type": "clarification",
            "missing_fields": missing,
            "question": question,
            "trip_request": state.get("trip_request", {}),
        }
    )

    if isinstance(resume_value, dict):
        answer_text = resume_value.get("answer", "")
    else:
        answer_text = str(resume_value)

    return Command(
        goto="extract_details",
        update={"messages": [HumanMessage(content=answer_text)]},
    )
