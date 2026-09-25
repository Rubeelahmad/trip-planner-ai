"""Small shared helper for structured-output LLM calls: retries once on
failure before the caller falls back to a deterministic default. Free-tier
models occasionally return a malformed/unparseable structured-output
response (observed live: echoing the JSON schema itself instead of an
instance) — a single retry clears most of these transient flakes without
falling back to a worse (though still safe) deterministic route."""
import logging
from typing import TypeVar

T = TypeVar("T")

logger = logging.getLogger("trip_planner.llm_utils")


async def ainvoke_structured_with_retry(structured_llm, messages, *, attempts: int = 2) -> T:
    last_exc: Exception | None = None
    for attempt in range(attempts):
        try:
            return await structured_llm.ainvoke(messages)
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            logger.warning("structured-output call failed (attempt %d/%d): %s", attempt + 1, attempts, exc)
    raise last_exc
