"""Output-side guardrails: run on agent-authored text before it reaches the
user (itinerary drafts, clarification questions).

These are intentionally *soft* by default (flag + log) rather than hard
blocks, except for structural failures (empty/oversized/leaked-prompt
output) which are unambiguous defects worth retrying. Aggressively hard-
blocking on heuristic grounding checks would create false-positive dead
ends in a travel-planning conversation, which is worse UX than a flagged
but delivered answer.
"""
import re

from pydantic import BaseModel

from app.guardrails.patterns import MAX_OUTPUT_CHARS

_PRICE_RE = re.compile(r"\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)")
_LEAK_MARKERS = (
    "you are an expert ai trip-planning",
    "system prompt:",
    "<system>",
)


class OutputGuardrailResult(BaseModel):
    ok: bool
    should_retry: bool = False
    reason: str | None = None
    notes: list[str] = []


def _collect_known_prices(data: dict) -> set[str]:
    known: set[str] = set()
    for section in ("flights_result", "hotels_result"):
        payload = data.get(section) or {}
        for key in ("offers", "hotels"):
            for item in payload.get(key, []) if isinstance(payload, dict) else []:
                price = item.get("price")
                if price is not None:
                    try:
                        known.add(f"{float(price):.2f}".rstrip("0").rstrip("."))
                    except (TypeError, ValueError):
                        continue
    return known


def check_output(text: str, data: dict | None = None) -> OutputGuardrailResult:
    notes: list[str] = []
    data = data or {}

    if not text or not text.strip():
        return OutputGuardrailResult(ok=False, should_retry=True, reason="Empty output.")

    if len(text) > MAX_OUTPUT_CHARS:
        return OutputGuardrailResult(
            ok=False, should_retry=True, reason="Output exceeded the length limit."
        )

    lowered = text.lower()
    if any(marker in lowered for marker in _LEAK_MARKERS):
        return OutputGuardrailResult(
            ok=False, should_retry=True, reason="Output leaked internal instructions."
        )

    # Best-effort grounding check: flag (don't block) prices mentioned in the
    # draft that don't correspond to any price actually returned by a tool.
    known_prices = _collect_known_prices(data)
    if known_prices:
        mentioned = {m.replace(",", "") for m in _PRICE_RE.findall(text)}
        ungrounded = {m for m in mentioned if m not in known_prices}
        if ungrounded:
            notes.append(
                f"Mentioned price(s) not found in tool results: {', '.join(sorted(ungrounded))}"
            )

    return OutputGuardrailResult(ok=True, notes=notes)
