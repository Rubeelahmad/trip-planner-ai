"""AI-generated marketing copy for an agency's travel package — the
"Generate with AI" action on the package form. Deliberately only ever
touches `summary`/`highlights`: everything else on a package (price,
duration, dates) is a fact the agency itself controls and the model never
invents or overrides."""
import logging

from langchain_core.messages import SystemMessage
from pydantic import BaseModel, Field

from app.agents.llm_utils import ainvoke_structured_with_retry
from app.llm import LLMNotConfigured, get_llm

logger = logging.getLogger("trip_planner.platform.package_copy")

_SYSTEM_TEMPLATE = """You write short, appealing marketing copy for a travel \
agency's package listing shown to travelers on a booking website. \

Package: "{title}", a {duration_days}-day trip to {destination}.{notes_line}

Write:
- `summary`: 2-3 sentences (roughly 30-60 words) that make the trip sound \
appealing and give a traveler a concrete sense of what it includes — no \
invented specifics (don't name hotels, exact prices, exact dates, or \
attractions unless implied by the destination itself).
- `highlights`: 4-6 short punchy phrases (3-8 words each), each one a \
distinct selling point (an experience, an inclusion, a vibe) — not \
generic filler like "great value" on its own.

Plain ASCII/Latin punctuation only — no emoji, no decorative symbols. \
Confident, warm travel-marketing tone, not purple prose."""


class _PackageCopy(BaseModel):
    summary: str = Field(description="2-3 sentence marketing summary, 30-60 words")
    highlights: list[str] = Field(description="4-6 short highlight phrases")


async def generate_package_copy(
    *, title: str, destination: str, duration_days: int, notes: str | None = None
) -> dict:
    """Raises LLMNotConfigured if no LLM provider is set up (the router
    turns that into a clear 503) — everything else is retried once via
    ainvoke_structured_with_retry before propagating."""
    llm = get_llm()  # raises LLMNotConfigured early, before any network call
    structured_llm = llm.with_structured_output(_PackageCopy)
    notes_line = f" Notes from the agency: {notes.strip()}" if notes and notes.strip() else ""
    prompt = _SYSTEM_TEMPLATE.format(
        title=title, destination=destination, duration_days=duration_days, notes_line=notes_line
    )
    result = await ainvoke_structured_with_retry(structured_llm, [SystemMessage(content=prompt)])
    highlights = [h.strip()[:160] for h in result.highlights if h and h.strip()][:6]
    return {"summary": result.summary.strip()[:2000], "highlights": highlights}
