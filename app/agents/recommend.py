"""Post-download destination recommendations.

Deliberately NOT a LangGraph node: it's triggered client-side right after a
PDF download, not as part of the trip-planning conversation state machine,
so a plain stateless LLM call is the right shape — no thread_id, no
checkpoint, nothing to resume.
"""
import logging

from langchain_core.messages import SystemMessage
from pydantic import BaseModel, Field

from app.agents.llm_utils import ainvoke_structured_with_retry
from app.platform import cache

logger = logging.getLogger("trip_planner.recommend")

# A day, not an hour: unlike the dashboard lookups cache.py also fronts,
# this isn't scoped to one agency/traveler at all — "other places to visit
# near Rome" is the same answer for every traveler who just booked Rome,
# across every agency, so a long TTL costs nothing in staleness (the
# answer has no "staleness" concept at all) while saving a full LLM call
# on every repeat/popular destination.
_CACHE_TTL_SECONDS = 24 * 60 * 60

_SYSTEM_TEMPLATE = """A traveler just finished planning a trip to {destination}. \
Suggest 4 other real, specific destinations they might also enjoy visiting — \
nearby cities, complementary side-trips, or places with a similar travel \
vibe. Do not suggest {destination} itself. For each place, give just its \
name and one short, concrete sentence on why it fits. Plain ASCII/Latin \
punctuation only — no emoji, no decorative symbols."""


class PlaceRecommendation(BaseModel):
    name: str = Field(description="A real, specific place or destination name")
    reason: str = Field(description="One short, concrete sentence on why it's worth visiting next")


class _PlaceRecommendations(BaseModel):
    places: list[PlaceRecommendation]


def _cache_key(destination: str) -> str:
    return f"recommend:places:{destination.strip().lower()}"


async def get_place_recommendations(destination: str) -> list[dict]:
    """Best-effort: returns an empty list (never raises) on any failure —
    recommendations are a nice-to-have surfaced after the main task (the
    itinerary) is already done, not something that should ever block or
    error out that flow."""
    key = _cache_key(destination)
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    try:
        from app.llm import get_llm

        llm = get_llm()
        # Same reasoning as supervisor.py's forced-choice routing prompt:
        # no "ask a question" escape valve here either, just "produce N
        # items" — the with_structured_output *default* (tool-call forcing)
        # is the mode measured reliable for this prompt shape.
        structured_llm = llm.with_structured_output(_PlaceRecommendations)
        prompt = _SYSTEM_TEMPLATE.format(destination=destination)
        result = await ainvoke_structured_with_retry(structured_llm, [SystemMessage(content=prompt)])
        places = [p.model_dump() for p in result.places]
        await cache.set_json(key, places, ttl_seconds=_CACHE_TTL_SECONDS)
        return places
    except Exception:  # noqa: BLE001
        logger.exception("place recommendations failed for destination=%r", destination)
        return []
