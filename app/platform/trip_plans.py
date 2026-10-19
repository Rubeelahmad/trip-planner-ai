"""Agency-triggered, one-shot AI trip plan drafting — reuses the same
flight/hotel search and itinerary-writing building blocks the client-facing
chat planner's LangGraph uses, but composed directly instead of going
through a conversational, interruptible graph run (an agency asking for one
finished draft has no clarifying questions or human-in-the-loop approval
step to wait through). The result is handed back to the agency dashboard as
a TripPlanCreate-shaped draft for review/editing — nothing is persisted
here; saving is a separate, explicit step (routers/agency.py).
"""
import logging
from datetime import date, datetime, timezone

from langchain_core.messages import SystemMessage
from pydantic import BaseModel, Field

from app.agents.dates import resolve_dates
from app.agents.itinerary import draft_itinerary_text
from app.agents.selection import (
    flight_offers_from_result,
    hotel_offers_from_result,
    label_all_flight_options,
    label_all_hotel_options,
)
from app.agents.state import TripDetails
from app.llm import get_llm
from app.tools.flights import search_flights
from app.tools.hotels import search_hotels

logger = logging.getLogger("trip_planner.platform.trip_plans")


class _ParsedTripRequest(BaseModel):
    """Structured fields pulled from a free-text request like "Plan a
    7-day trip to Japan for 2 adults" — the same shape TripDetails needs,
    just extracted in one shot instead of incrementally over a
    conversation (see app/agents/extractor.py's extract_details, which
    this deliberately does NOT reuse: that node is wired to AgentState and
    a message history, not a single plain string)."""
    origin: str = Field(default="", description="Departure city, blank if not mentioned")
    destination: str = Field(description="Destination city or country")
    start_date: str | None = Field(None, description="YYYY-MM-DD if an exact date is mentioned or inferable, else null")
    end_date: str | None = Field(None, description="YYYY-MM-DD if an exact date is mentioned or inferable, else null")
    duration_days: int | None = Field(None, description="Trip length in days if mentioned, else null")
    adults: int = Field(1, description="Number of travelers, default 1 if not mentioned")
    budget: float | None = Field(None, description="Total budget, if mentioned")
    currency: str = Field(default="USD", description="3-letter currency code if a budget is mentioned, else USD")
    preferences: str = Field(default="", description="Free-text style/preferences, e.g. 'romantic', 'budget backpacking'")
    wants_flights: bool = Field(True, description="False only if the request explicitly says flights aren't needed")
    wants_hotels: bool = Field(True, description="False only if the request explicitly says a hotel isn't needed")


async def parse_trip_request_text(text: str) -> dict:
    """One-shot structured extraction from a plain sentence, then the
    exact same resolve_dates() the client-facing chat planner uses to
    fill in a start date (or an end date from a duration) when the
    traveler never gave one — so "Japan for 7 days" behaves identically
    whether typed into the chat widget or here."""
    today = datetime.now(timezone.utc).date().isoformat()
    prompt = (
        "Extract structured trip-planning details from this travel agent's request. "
        f"Today's date is {today} — resolve relative dates like 'next month' or 'in December' "
        "to real YYYY-MM-DD dates relative to today; leave dates null if nothing in the text "
        "implies a timeframe at all.\n\n"
        f"Request: {text.strip()}"
    )
    structured_llm = get_llm().with_structured_output(_ParsedTripRequest)
    parsed = await structured_llm.ainvoke([SystemMessage(content=prompt)])
    if not (parsed.destination or "").strip():
        raise ValueError("Couldn't tell what destination you mean — try including a city or country name.")
    details = TripDetails(
        origin=parsed.origin or None, destination=parsed.destination or None,
        start_date=parsed.start_date, end_date=parsed.end_date, duration_days=parsed.duration_days,
        adults=parsed.adults, budget=parsed.budget, home_currency=parsed.currency, preferences=parsed.preferences,
    )
    resolved = resolve_dates(details)
    resolved_dict = resolved.model_dump()
    resolved_dict["wants_flights"] = parsed.wants_flights
    resolved_dict["wants_hotels"] = parsed.wants_hotels
    return resolved_dict


def _price(option: dict) -> float:
    try:
        return float(option.get("price"))
    except (TypeError, ValueError):
        return float("inf")


def _cheapest(options: list[dict]) -> dict | None:
    return min(options, key=_price, default=None)


async def ai_generate_trip_plan(
    *, origin: str, destination: str, start_date: date | None, end_date: date | None,
    adults: int, budget: float | None, currency: str, preferences: str,
    wants_flights: bool, wants_hotels: bool,
) -> dict:
    """Searches real flight/hotel options (same Duffel-backed tools the
    chat planner uses, mock-fallback included), picks the cheapest of each
    as a sensible starting point, then drafts a day-by-day Markdown
    itinerary with the exact same `draft_itinerary_text` the client-side
    planner calls. Degrades gracefully — a failed search or itinerary draft
    just leaves that piece empty rather than failing the whole request,
    since the agency can always fill gaps in by hand afterwards."""
    start_s = start_date.isoformat() if start_date else None
    end_s = end_date.isoformat() if end_date else None
    duration_days = (end_date - start_date).days if start_date and end_date else 0

    flight = None
    if wants_flights and origin.strip() and destination.strip() and start_s:
        try:
            flights_result = await search_flights(
                origin=origin, destination=destination, departure_date=start_s,
                return_date=end_s, adults=adults,
            )
            flights = label_all_flight_options(flight_offers_from_result(flights_result))
            flight = _cheapest(flights)
        except Exception:  # noqa: BLE001 — a failed flight search shouldn't block the rest of the draft
            logger.exception("AI trip plan: flight search failed for %s -> %s", origin, destination)

    hotel = None
    if wants_hotels and destination.strip() and start_s and end_s:
        try:
            hotels_result = await search_hotels(city=destination, check_in=start_s, check_out=end_s, adults=adults)
            hotels = label_all_hotel_options(hotel_offers_from_result(hotels_result))
            hotel = _cheapest(hotels)
        except Exception:  # noqa: BLE001 — same rationale as the flight search above
            logger.exception("AI trip plan: hotel search failed for %s", destination)

    trip_request = {
        "destination": destination, "duration_days": duration_days,
        "start_date": start_s, "end_date": end_s, "adults": adults, "preferences": preferences,
    }
    itinerary_text = ""
    try:
        itinerary_text = await draft_itinerary_text(trip_request=trip_request, weather_result=None, flight=flight, hotel=hotel)
    except Exception:  # noqa: BLE001 — the agency can still write/paste their own itinerary text
        logger.exception("AI trip plan: itinerary draft failed for %s", destination)

    flight_price = _price(flight) if flight else 0.0
    hotel_price = _price(hotel) if hotel else 0.0
    total_price = round((flight_price if flight_price != float("inf") else 0.0) + (hotel_price if hotel_price != float("inf") else 0.0), 2)
    plan_currency = (flight or {}).get("currency") or (hotel or {}).get("currency") or currency

    summary = (
        f"A {duration_days}-day trip to {destination}" if duration_days else f"A trip to {destination}"
    )
    if preferences.strip():
        summary += f", built around: {preferences.strip()}"
    summary += "."

    return {
        "title": f"{destination} Trip Plan",
        "origin": origin,
        "destination": destination,
        "start_date": start_s,
        "end_date": end_s,
        "adults": adults,
        "budget": budget,
        "currency": plan_currency,
        "summary": summary,
        "itinerary_text": itinerary_text,
        "flight": _flight_to_detail(flight) if flight else None,
        "hotel": _hotel_to_detail(hotel) if hotel else None,
        "total_price": total_price or None,
    }


async def draft_itinerary_from_fields(
    *, title: str, origin: str, destination: str, start_date: date | None, end_date: date | None,
    adults: int, summary: str, flight: dict | None, hotel: dict | None, brief: str, current_itinerary: str,
) -> str:
    """Drafts (or revises) the day-by-day Markdown itinerary from whatever
    the agency has ALREADY typed into the trip plan form — no flight/hotel
    search, unlike ai_generate_trip_plan above. This is the "AI assist" on
    the itinerary field itself: the agency has already picked dates, a
    destination, maybe a specific flight/hotel, and just wants the day-by-
    day write-up filled in (or revised) around that, covering exactly the
    date range already selected. `brief` is an optional extra instruction
    (e.g. "add a free afternoon on day 2 for shopping"); `current_itinerary`
    (if non-empty) is folded in as a draft to revise rather than discard,
    same idea as proposals.rewrite_proposal_text's current_text."""
    start_s = start_date.isoformat() if start_date else None
    end_s = end_date.isoformat() if end_date else None
    duration_days = (end_date - start_date).days if start_date and end_date else 0
    trip_request = {
        "origin": origin, "destination": destination, "duration_days": duration_days,
        "start_date": start_s, "end_date": end_s, "adults": adults,
        "title": title, "preferences": summary,
    }
    if current_itinerary.strip():
        trip_request["existing_draft_to_revise"] = current_itinerary.strip()[:8000]
        revision_note = (
            "\nAn existing draft is included as `existing_draft_to_revise` above — revise it rather than "
            "starting over, keeping what already works. " + (brief.strip() if brief.strip() else "Just tidy it up.")
        )
    elif brief.strip():
        revision_note = f"\n{brief.strip()}"
    else:
        revision_note = ""
    return await draft_itinerary_text(
        trip_request=trip_request, weather_result=None, flight=flight or None, hotel=hotel or None,
        revision_note=revision_note,
    )


async def ai_generate_trip_plan_from_text(
    text: str, *, wants_flights: bool = True, wants_hotels: bool = True,
) -> dict:
    """The free-text entry point: "Plan a 7-day trip to Japan for 2
    adults" in, a full TripPlanCreate-shaped draft out — parses the
    sentence into structured fields (parse_trip_request_text), then runs
    the exact same search-and-draft pipeline as the structured form
    (ai_generate_trip_plan above), so the two "Generate with AI" entry
    points produce identically-shaped, identically-sourced results.
    `wants_flights`/`wants_hotels` are the form's own explicit toggles —
    these always win over whatever the sentence itself implied, so "Plan a
    trip to Japan" with "Include hotels" switched off never auto-fills one
    just because the LLM's own guess defaults to wanting both."""
    parsed = await parse_trip_request_text(text)
    start_date = date.fromisoformat(parsed["start_date"]) if parsed.get("start_date") else None
    end_date = date.fromisoformat(parsed["end_date"]) if parsed.get("end_date") else None
    return await ai_generate_trip_plan(
        origin=parsed.get("origin") or "", destination=parsed.get("destination") or "",
        start_date=start_date, end_date=end_date, adults=parsed.get("adults") or 1,
        budget=parsed.get("budget"), currency=parsed.get("home_currency") or "USD",
        preferences=parsed.get("preferences") or "",
        wants_flights=wants_flights, wants_hotels=wants_hotels,
    )


def _first_segment(flight: dict) -> dict:
    itineraries = flight.get("itineraries") or []
    segments = (itineraries[0] if itineraries else {}).get("segments") or []
    return segments[0] if segments else {}


def _flight_to_detail(flight: dict) -> dict:
    seg = _first_segment(flight)
    labels = ", ".join(flight.get("labels") or [])
    detail = {
        "airline": seg.get("carrier_name") or seg.get("carrier") or "",
        "flight_number": seg.get("flight_number") or "",
        "departure": seg.get("from") or "",
        "arrival": seg.get("to") or "",
        "depart_at": seg.get("departure") or "",
        "arrive_at": seg.get("arrival") or "",
        "price": _price(flight) if _price(flight) != float("inf") else None,
        "notes": labels,
    }
    # A round-trip search result has a second itinerary for the way back —
    # without this, converting it down to this flat detail shape silently
    # dropped the return leg entirely (the flat TripPlanFlightDetail shape
    # has no segments list to fall back to once saved).
    itineraries = flight.get("itineraries") or []
    if len(itineraries) > 1:
        return_segments = (itineraries[1] or {}).get("segments") or []
        return_seg = return_segments[0] if return_segments else {}
        if return_seg:
            detail.update({
                "return_airline": return_seg.get("carrier_name") or return_seg.get("carrier") or "",
                "return_flight_number": return_seg.get("flight_number") or "",
                "return_departure": return_seg.get("from") or "",
                "return_arrival": return_seg.get("to") or "",
                "return_depart_at": return_seg.get("departure") or "",
                "return_arrive_at": return_seg.get("arrival") or "",
            })
    return detail


def _hotel_to_detail(hotel: dict) -> dict:
    try:
        rating = float(hotel.get("rating"))
    except (TypeError, ValueError):
        rating = None
    return {
        "name": hotel.get("name") or "",
        "address": hotel.get("address") or "",
        "rating": rating,
        "nights": None,
        "price_per_night": None,
        "notes": ", ".join(hotel.get("labels") or []),
    }


def trip_plan_fields_from_planner(
    *, trip_request: dict, selected_flight: dict | None, selected_hotel: dict | None, itinerary_text: str,
) -> dict:
    """Converts the conversational agency-ai-planner's "approval" interrupt
    payload (raw TripDetails-shaped `trip_request`, raw Duffel-shaped
    offers) into the same TripPlanCreate-compatible field shape
    ai_generate_trip_plan's one-shot path returns — same flight/hotel
    adapters, same total-price math — so a plan saved from either path
    looks identical afterwards. Used by routers/agency.py's
    POST /trip-plans/from-planner; raises nothing, just defaults liberally,
    since the agency reviews/edits the result before it's ever saved."""
    destination = trip_request.get("destination") or ""
    flight_price = _price(selected_flight) if selected_flight else 0.0
    hotel_price = _price(selected_hotel) if selected_hotel else 0.0
    total_price = round((flight_price if flight_price != float("inf") else 0.0) + (hotel_price if hotel_price != float("inf") else 0.0), 2)
    currency = (selected_flight or {}).get("currency") or (selected_hotel or {}).get("currency") or trip_request.get("home_currency") or "USD"

    return {
        "title": f"{destination} Trip Plan" if destination else "Trip Plan",
        "origin": trip_request.get("origin") or "",
        "destination": destination,
        "start_date": trip_request.get("start_date"),
        "end_date": trip_request.get("end_date"),
        "adults": trip_request.get("adults") or 1,
        "budget": trip_request.get("budget"),
        "currency": currency,
        "summary": f"Planned with the AI trip planner — {trip_request['preferences']}." if trip_request.get("preferences") else "",
        "itinerary_text": itinerary_text or "",
        "flight": _flight_to_detail(selected_flight) if selected_flight else None,
        "hotel": _hotel_to_detail(selected_hotel) if selected_hotel else None,
        "total_price": total_price or None,
    }
