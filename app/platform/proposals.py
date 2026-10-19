"""AI-drafted trip proposals — 2-3 priced variants (budget/comfort/premium)
an agency can review and send to a WhatsApp lead. Reuses whatever flights
and hotels the AI planner already found for that lead's most recent trip
search; the LLM only ever writes the pitch copy, never the price — prices
come straight from the real fetched options, so nothing here is invented.
"""
import asyncio
import logging

from langchain_core.messages import SystemMessage
from pydantic import BaseModel, Field

from app.agents.itinerary import draft_itinerary_text
from app.agents.llm_utils import ainvoke_structured_with_retry
from app.agents.selection import (
    flight_offers_from_result,
    hotel_offers_from_result,
    label_all_flight_options,
    label_all_hotel_options,
)
from app.llm import LLMNotConfigured, get_llm

logger = logging.getLogger("trip_planner.platform.proposals")


def _price(option: dict) -> float:
    try:
        return float(option.get("price"))
    except (TypeError, ValueError):
        return float("inf")


def _build_tiers(flights: list[dict], hotels: list[dict]) -> list[dict]:
    """Up to 3 (flight, hotel) pairings by combined price — budget
    (cheapest of each), premium (priciest of each), comfort (roughly the
    middle of each). Degrades to fewer tiers, never fabricated ones, when
    there isn't enough distinct option data to tell them apart (e.g. only
    one flight was found) — a duplicate (same flight, same hotel) pairing
    is dropped rather than presented as a second, different option."""
    if not flights and not hotels:
        return []

    def pick(options: list[dict], index: int) -> dict | None:
        if not options:
            return None
        return options[max(0, min(index, len(options) - 1))]

    specs = [
        ("Budget", 0, 0),
        ("Comfort", (len(flights) - 1) // 2, (len(hotels) - 1) // 2),
        ("Premium", len(flights) - 1, len(hotels) - 1),
    ]
    tiers, seen = [], set()
    for label, fi, hi in specs:
        key = (fi if flights else None, hi if hotels else None)
        if key in seen:
            continue
        seen.add(key)
        flight = pick(flights, fi)
        hotel = pick(hotels, hi)
        flight_price = _price(flight) if flight else 0.0
        hotel_price = _price(hotel) if hotel else 0.0
        total = (flight_price if flight_price != float("inf") else 0.0) + (hotel_price if hotel_price != float("inf") else 0.0)
        currency = (flight or {}).get("currency") or (hotel or {}).get("currency") or "USD"
        tiers.append({"label": label, "flight": flight, "hotel": hotel, "total_price": round(total, 2), "currency": currency})
    return tiers


def _tier_summary(tier: dict) -> str:
    parts = []
    if tier["flight"]:
        f = tier["flight"]
        airline = f.get("airline") or f.get("carrier") or "a flight"
        parts.append(f"{airline} ({f.get('currency', '')} {f.get('price', '?')})")
    if tier["hotel"]:
        h = tier["hotel"]
        parts.append(f"{h.get('name', 'a hotel')} ({h.get('currency', '')} {h.get('price', '?')})")
    return "; ".join(parts) if parts else "no specific options"


_SYSTEM_TEMPLATE = """You write short WhatsApp-ready trip proposal pitches for a \
travel agency's lead. The traveler wants a {duration_days}-day trip to {destination}\
{dates_line}{adults_line}.

Write exactly {count} proposals, one per tier below, in this order:
{tiers_block}

For each: a short `title` (3-6 words, e.g. "Smart & Simple" or "Premium Getaway") \
and a `pitch` (2-3 sentences, under 50 words) describing what this tier offers, \
written to be sent directly to the traveler over WhatsApp. Mention the specific \
flight/hotel names given below naturally, but never invent facts beyond what's \
listed. Do not mention or restate the price — that is shown separately.

Plain ASCII/Latin punctuation only, no emoji, no markdown. Warm, confident travel-\
agent tone, not corporate boilerplate."""


class _ProposalCopy(BaseModel):
    title: str = Field(description="3-6 word tier title")
    pitch: str = Field(description="2-3 sentence WhatsApp-ready pitch, under 50 words")


class _ProposalsCopy(BaseModel):
    proposals: list[_ProposalCopy]


async def generate_proposals(
    *, destination: str, duration_days: int, start_date: str | None, end_date: str | None,
    adults: int | None, flights_result: dict | None, hotels_result: dict | None,
) -> list[dict]:
    """Raises LLMNotConfigured (turned into a 503 by the router) if no LLM
    provider is set up. Returns [] — not an error — when there's simply no
    flight or hotel data yet to build a proposal from (e.g. the AI hasn't
    completed a search for this lead)."""
    flights = sorted(label_all_flight_options(flight_offers_from_result(flights_result)), key=_price)
    hotels = sorted(label_all_hotel_options(hotel_offers_from_result(hotels_result)), key=_price)
    return await _generate_priced_tiers(
        destination=destination, duration_days=duration_days, start_date=start_date, end_date=end_date,
        adults=adults, flights=flights, hotels=hotels,
    )


async def generate_proposals_from_labeled_options(
    *, destination: str, duration_days: int, start_date: str | None, end_date: str | None,
    adults: int | None, flight_options: list[dict], hotel_options: list[dict],
) -> list[dict]:
    """Same end result as generate_proposals, but for options that are
    already labeled/extracted — used by the live proposal-planner chat
    (routers/agency.py's generate_proposals_from_planner), whose caller
    already has `all_flight_options`/`all_hotel_options` client-side from
    a conversational approval step, so there's no `flights_result`/
    `hotels_result` dict to extract them from in the first place."""
    flights = sorted(flight_options, key=_price)
    hotels = sorted(hotel_options, key=_price)
    return await _generate_priced_tiers(
        destination=destination, duration_days=duration_days, start_date=start_date, end_date=end_date,
        adults=adults, flights=flights, hotels=hotels,
    )


async def _generate_priced_tiers(
    *, destination: str, duration_days: int, start_date: str | None, end_date: str | None,
    adults: int | None, flights: list[dict], hotels: list[dict],
) -> list[dict]:
    tiers = _build_tiers(flights, hotels)
    if not tiers:
        return []

    llm = get_llm()  # raises LLMNotConfigured early, before any network call
    structured_llm = llm.with_structured_output(_ProposalsCopy)
    dates_line = f" from {start_date} to {end_date}" if start_date and end_date else ""
    adults_line = f" for {adults} traveler{'s' if adults != 1 else ''}" if adults else ""
    tiers_block = "\n".join(f"{i + 1}. {t['label']}: {_tier_summary(t)}" for i, t in enumerate(tiers))
    prompt = _SYSTEM_TEMPLATE.format(
        duration_days=duration_days, destination=destination, dates_line=dates_line,
        adults_line=adults_line, count=len(tiers), tiers_block=tiers_block,
    )
    result = await ainvoke_structured_with_retry(structured_llm, [SystemMessage(content=prompt)])

    trip_request = {
        "destination": destination, "duration_days": duration_days,
        "start_date": start_date, "end_date": end_date, "adults": adults,
    }

    async def _itinerary_for(tier: dict) -> str:
        try:
            return await draft_itinerary_text(
                trip_request=trip_request, weather_result=None,
                flight=tier["flight"], hotel=tier["hotel"],
            )
        except Exception:  # noqa: BLE001 — a missing day-by-day plan shouldn't block sending the proposal
            logger.exception("itinerary draft failed for a %s proposal tier", tier["label"])
            return ""

    # One LLM call per tier, run concurrently — sequential would roughly
    # triple the time an agency waits for "Generate proposals" to return.
    itineraries = await asyncio.gather(*(_itinerary_for(tier) for tier in tiers))

    proposals = []
    for tier, copy, itinerary_text in zip(tiers, result.proposals, itineraries):
        proposal = {
            "label": tier["label"],
            "title": copy.title.strip()[:80],
            "pitch": copy.pitch.strip()[:1000],
            "total_price": tier["total_price"],
            "currency": tier["currency"],
            "flight": tier["flight"],
            "hotel": tier["hotel"],
            "itinerary_text": itinerary_text,
        }
        proposal["message_text"] = format_proposal_message(destination, proposal)
        proposals.append(proposal)
    return proposals


def format_proposal_message(destination: str, proposal: dict) -> str:
    """The actual WhatsApp text sent when an agency picks a proposal —
    plain text, no markdown (WhatsApp only lightly supports *bold*/_italic_,
    kept minimal here since it renders identically in the dashboard preview)."""
    lines = [f"*{proposal['title']}* — {destination}", proposal["pitch"], ""]
    lines.append(f"Total: {proposal['currency']} {proposal['total_price']:,.2f}")
    return "\n".join(lines)


async def rewrite_proposal_text(brief: str, current_text: str) -> str:
    """Free-form "write/improve this text" assist for the custom-proposal
    editor (routers/agency.py's proposal_ai_assist) — unlike the
    structured pitch generation above, this fills in an arbitrary
    agency-authored field (the summary, or any text block), so it's a
    plain prompt/plain-text call rather than `with_structured_output`.
    Writes fresh copy from the brief alone when `current_text` is blank;
    otherwise treats `current_text` as a draft to improve, keeping its
    substance rather than replacing it outright."""
    if current_text.strip():
        instruction = (
            "Improve the DRAFT below for a travel agency's trip proposal, using the brief as guidance. "
            "Keep its substance and length roughly the same — tighten the writing, fix awkward phrasing, "
            "make it more persuasive and concrete. Do not invent prices, dates or facts not already present.\n\n"
            f"Brief: {brief.strip()}\n\nDRAFT:\n{current_text.strip()}"
        )
    else:
        instruction = (
            "Write a short, persuasive paragraph for a travel agency's trip proposal, from the brief below. "
            "2-4 sentences, warm and concrete, no invented prices or dates, no markdown headings.\n\n"
            f"Brief: {brief.strip()}"
        )
    prompt = (
        "You are a travel agent's writing assistant. Return ONLY the proposal text itself — "
        "no preamble, no quotation marks around it, no explanation of what you changed.\n\n" + instruction
    )
    response = await get_llm(temperature=0.6).ainvoke([SystemMessage(content=prompt)])
    text = (response.content if isinstance(response.content, str) else str(response.content)).strip()
    return text.strip('"').strip()
