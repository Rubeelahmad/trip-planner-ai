"""Input-side guardrails: run before the user's message reaches any agent.

Two layers:
1. `check_input` — fast, deterministic, zero-latency checks (length,
   jailbreak/prompt-injection heuristics, hard-disallowed content).
2. `check_topical_relevance` — a cheap LLM classification call used only
   when the deterministic layer passes, to keep the assistant scoped to
   trip planning (it's a travel agent, not a general chatbot).
"""
import json
import logging

from pydantic import BaseModel

from app.guardrails.patterns import (
    MAX_INPUT_CHARS,
    _DISALLOWED_RE,
    _JAILBREAK_RE,
    redact_pii,
)

logger = logging.getLogger("trip_planner.guardrails")


class GuardrailResult(BaseModel):
    allowed: bool
    reason: str | None = None
    flags: list[str] = []
    redacted_text: str = ""


def check_input(text: str) -> GuardrailResult:
    flags: list[str] = []
    stripped = (text or "").strip()

    if not stripped:
        return GuardrailResult(allowed=False, reason="Empty message.", flags=["empty"])

    if len(stripped) > MAX_INPUT_CHARS:
        flags.append("too_long")
        return GuardrailResult(
            allowed=False,
            reason=f"Message exceeds the {MAX_INPUT_CHARS}-character limit.",
            flags=flags,
        )

    if _DISALLOWED_RE.search(stripped):
        logger.warning("guardrail: disallowed-content block triggered")
        return GuardrailResult(
            allowed=False,
            reason="I can't help with that request.",
            flags=["disallowed_content"],
        )

    if _JAILBREAK_RE.search(stripped):
        logger.warning("guardrail: jailbreak/prompt-injection heuristic triggered")
        return GuardrailResult(
            allowed=False,
            reason=(
                "I can't override my instructions, but I'm happy to help you "
                "plan a trip — try telling me a destination and travel dates."
            ),
            flags=["jailbreak_attempt"],
        )

    return GuardrailResult(allowed=True, flags=flags, redacted_text=redact_pii(stripped))


_TOPICAL_SYSTEM_PROMPT = """You are a strict topical-relevance classifier for a \
travel-planning assistant. Given a user message, decide whether it is related \
to travel planning (destinations, dates, flights, hotels, weather, budget, \
itineraries, packing, visas, local tips, or a reasonable follow-up/clarification \
in an ongoing trip-planning conversation — including short answers like a city \
name, a date, or "yes"/"approve"/"looks good"). Respond ONLY with compact JSON: \
{"on_topic": true|false, "reason": "<short reason>"}"""


async def check_topical_relevance(llm, text: str, has_prior_context: bool) -> GuardrailResult:
    """LLM-assisted topical guardrail. Skips (allows) on any classifier error —
    fail-open so a transient LLM hiccup never blocks a legitimate trip request."""
    if has_prior_context:
        # Short follow-ups ("yes", "Tokyo", "make it cheaper") are extremely
        # common mid-conversation and are legitimately off-topic-looking in
        # isolation; only gate the *first* message of a thread strictly.
        return GuardrailResult(allowed=True)

    try:
        from langchain_core.messages import HumanMessage, SystemMessage

        response = await llm.ainvoke(
            [SystemMessage(content=_TOPICAL_SYSTEM_PROMPT), HumanMessage(content=text)]
        )
        raw = response.content if isinstance(response.content, str) else str(response.content)
        raw = raw.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
        parsed = json.loads(raw)
        if parsed.get("on_topic", True):
            return GuardrailResult(allowed=True)
        return GuardrailResult(
            allowed=False,
            reason=(
                "I'm a trip-planning assistant, so I can only help with travel — "
                "flights, hotels, weather, and itineraries. Tell me where you'd "
                "like to go!"
            ),
            flags=["off_topic"],
        )
    except Exception:  # noqa: BLE001 - guardrail must never crash the turn
        logger.exception("guardrail: topical relevance check failed, failing open")
        return GuardrailResult(allowed=True, flags=["topical_check_error"])
