"""Synthesis node: writes the final day-by-day itinerary from whatever data
the worker agents gathered, grounded in the actual tool outputs."""
import json

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.types import Command

from app.agents.state import AgentState
from app.tools.hotels import hotel_for_llm

_LANGUAGE_NAMES = {"en": "English", "ar": "Arabic"}


def _language_instruction(language: str) -> str:
    name = _LANGUAGE_NAMES.get(language, "English")
    if language == "ar":
        return (
            f"Write the ENTIRE itinerary in {name} (Modern Standard Arabic) — "
            "every heading, sentence and bullet point. Keep day headings in the "
            "same `## Day N: <short title>` Markdown shape (the digits and `##`/`:` "
            "stay as-is; translate the title itself), proper nouns like airline, "
            "hotel and place names exactly as given in the data above, and all "
            "numbers/prices/dates in their original digits and format.\n"
        )
    return ""


_SYSTEM_TEMPLATE = """You are an expert trip-planning agent writing the final \
itinerary. Trip details: {trip_request}
{language_instruction}

Data gathered by specialist agents (use ONLY these facts for anything \
concrete like prices, flight numbers, hotel names, or temperatures — never \
invent numbers that aren't here):

Weather: {weather}
{flight_hotel_data}
Output EXACTLY this Markdown structure — it's parsed by code afterward, so \
follow it precisely:

- One short intro paragraph (no heading). If `dates_assumed` is true in the \
trip details, fold in one sentence noting a start date was assumed and \
inviting the user to correct it.
- One `## Day N: <short title>` heading per day of the trip (N = 1, 2, 3, \
...), each followed by a short paragraph or a few `- ` bullet points \
describing that day, weather-appropriate (use the real forecast where \
available, otherwise general seasonal advice).
{flight_hotel_sections}{budget_section}
Hard rules:
- Every day gets its OWN `## Day N: ...` heading — never combine multiple \
days into a single table, list, or paragraph block.
{flight_hotel_rule}- Plain prose and `- ` bullets only. NEVER use a Markdown table (no `|` \
pipe-delimited rows) and NEVER use HTML tags like `<br>` — use a real line \
break or a new bullet instead.
- Plain ASCII/Latin punctuation only — no emoji, no decorative symbols, no \
smart quotes/dashes (use a plain `-` or `to`, and straight `'`/`"` quotes).
- Be concrete and cite the real data above. Keep it well under 1200 words.
{revision_note}{guardrail_note}"""


def _flight_itineraries(flight: dict) -> list:
    """`flight` is either a single selected offer (has `itineraries` "
    directly — the normal case, see selection.select_flight) or, when no
    selection ever ran, the raw multi-offer search result (`offers: [...]`,
    each with its own `itineraries`) — selection.flight_offers_from_result's
    shape. Either way, this pulls out "the itinerary list that describes
    this trip's flight(s)" so the prompt can tell at a glance whether it's
    round-trip (2 itineraries: outbound + return) or one-way (1)."""
    if "itineraries" in flight:
        return flight["itineraries"] or []
    offers = flight.get("offers") or []
    return offers[0].get("itineraries", []) if offers else []


def _flight_hotel_data(flight: dict | None, hotel: dict | None) -> str:
    """The "here's what was actually picked" facts fed to the prompt —
    only mentions whichever of flight/hotel genuinely exists (a hotels-
    only trip, per extractor.py's wants_flights/wants_hotels, has no
    flight data at all, not a placeholder "none found" dict)."""
    lines = []
    if flight:
        itineraries = _flight_itineraries(flight)
        if len(itineraries) >= 2:
            trip_shape_note = (
                " This flight is ROUND TRIP — itineraries[0] is the outbound leg and "
                "itineraries[1] is the return leg. The \"Getting there\" section MUST "
                "describe BOTH: how the traveler gets to the destination AND how they "
                "get back, each with its own date/time/flight number from the data. "
                "Never omit or merge the return leg into a single sentence."
            )
        else:
            trip_shape_note = (
                " This flight is ONE WAY (a single itinerary) — describe only that leg, "
                "and don't invent or imply a return flight that isn't in the data."
            )
        lines.append(
            f"The traveler already picked this flight — write \"Getting there\" "
            f"around it, not a list of alternatives.{trip_shape_note} "
            f"Flight data: {json.dumps(flight, default=str)}"
        )
    if hotel:
        lines.append(
            f"The traveler already picked this hotel — write \"Where to stay\" "
            f"around it, not a list of alternatives: {json.dumps(hotel_for_llm(hotel), default=str)}"
        )
    return "\n".join(lines)


def _flight_hotel_sections(flight: dict | None, hotel: dict | None) -> str:
    """Only ask for the sections that have real data to write about — the
    old prompt asked for both unconditionally with an "or noting none was
    selected/found" fallback, which is exactly what produced a "Getting
    there / No flight details were provided..." section on trips that
    never searched for a flight in the first place (see
    supervisor.py's wants_flights/wants_hotels gating)."""
    lines = []
    if flight:
        lines.append("- A `## Getting there` section citing the traveler's selected flight above.")
    if hotel:
        lines.append("- A `## Where to stay` section citing the traveler's selected hotel above.")
    return ("\n".join(lines) + "\n") if lines else ""


def _budget_section(flight: dict | None, hotel: dict | None) -> str:
    """The cost the traveler will see is only for what they actually picked. A skipped flight or hotel adds nothing: no line,
    no estimate, no "not included" arithmetic. With nothing picked there is no cost to show, so no Budget section at all."""
    chosen = [name for name, present in (("flight", flight), ("hotel", hotel)) if present]
    if not chosen:
        return ""
    what = " and ".join(chosen)
    return (
        f"- A `## Budget` section that totals ONLY the traveler's selected {what}: one line per selected item with its real "
        "price from the data above, then the total, in the currency of that data. Do not estimate, add or mention a cost "
        "for anything that is not selected (no other flights, hotels, transport, food or activities).\n"
    )


def _flight_hotel_rule(flight: dict | None, hotel: dict | None) -> str:
    missing = [name for name, present in (("flight", flight), ("hotel", hotel)) if not present]
    if not missing:
        return ""
    which = " or ".join(missing)
    them, their = ("it", "its") if len(missing) == 1 else ("them", "their")
    return (
        f"- This trip has no {which} selected (the traveler skipped {them} or does not need {them}) — never write a "
        f"\"Getting there\"/\"Where to stay\" section for {them}, never mention {them} or {their} price or any cost for "
        f"{them}, and never write a sentence claiming no {which} was found or provided; simply leave {them} out.\n"
    )


def _find_last_revision_feedback(messages) -> str | None:
    for msg in reversed(messages):
        content = getattr(msg, "content", "")
        if isinstance(content, str) and content.startswith("Please revise the itinerary:"):
            return content
    return None


def _fallback_draft(state: AgentState) -> str:
    """Deterministic, LLM-free itinerary built straight from whatever data
    was already gathered — used if the writing LLM call itself fails (rate
    limit/timeout/outage), so a transient provider hiccup after several
    successful tool calls doesn't throw away that work."""
    trip = state.get("trip_request") or {}
    lines = [
        f"# Trip to {trip.get('destination', 'your destination')}",
        "",
        "I couldn't reach the writing model just now, so here's the raw data "
        "gathered so far — try asking me to write it up again in a moment.",
        "",
        f"**Dates:** {trip.get('start_date', '?')} to {trip.get('end_date', '?')} "
        f"({trip.get('adults', 1)} traveler(s))",
    ]
    weather = state.get("weather_result") or {}
    if weather.get("days"):
        lines += ["", "## Weather", json.dumps(weather["days"], default=str)]
    # Only what the traveler picked: a skipped flight or hotel must not reappear here (with its price) as "found" options.
    selected_flight = state.get("selected_flight")
    if selected_flight:
        lines += ["", "## Getting there", json.dumps(selected_flight, default=str)]
    selected_hotel = state.get("selected_hotel")
    if selected_hotel:
        lines += ["", "## Where to stay", json.dumps(hotel_for_llm(selected_hotel), default=str)]
    return "\n".join(lines)


async def draft_itinerary_text(
    *, trip_request: dict, weather_result: dict | None, flight: dict | None, hotel: dict | None,
    revision_note: str = "", guardrail_note: str = "", language: str = "en",
) -> str:
    """The reusable core of itinerary_agent — writes a day-by-day itinerary
    from already-gathered trip data, without needing a full graph
    AgentState. Used both by the graph node below and by
    proposals.generate_proposals (which drafts one itinerary per priced
    tier, outside any graph run). `flight`/`hotel` being None means
    genuinely not in scope for this trip (never searched), not "searched
    but nothing found" — the itinerary simply won't mention that domain
    at all rather than noting its absence. Raises on an LLM failure —
    callers that need graceful degradation (like itinerary_agent,
    mid-graph-run) catch it and fall back to _fallback_draft themselves."""
    from app.llm import get_llm

    prompt = _SYSTEM_TEMPLATE.format(
        trip_request=json.dumps(trip_request, default=str),
        language_instruction=_language_instruction(language),
        weather=json.dumps(weather_result or {"note": "not gathered"}, default=str),
        flight_hotel_data=_flight_hotel_data(flight, hotel),
        flight_hotel_sections=_flight_hotel_sections(flight, hotel),
        flight_hotel_rule=_flight_hotel_rule(flight, hotel),
        budget_section=_budget_section(flight, hotel),
        revision_note=revision_note,
        guardrail_note=guardrail_note,
    )
    # Higher than the app default (0.2, tuned for extraction/routing
    # reliability elsewhere) — this is the one node whose whole job is
    # writing prose a traveler reads, where that low a temperature reads
    # as stiff/repetitive across itineraries. Structured nodes (extractor,
    # supervisor) stay at the default since variety there just means
    # flakier tool calls, not better output.
    llm = get_llm(temperature=0.6)
    response = await llm.ainvoke([SystemMessage(content=prompt), HumanMessage(content="Write it now.")])
    return response.content if isinstance(response.content, str) else str(response.content)


async def itinerary_agent(state: AgentState) -> Command:
    revision_feedback = _find_last_revision_feedback(state["messages"])
    revision_note = (
        f"\nThe user asked for a revision: {revision_feedback}. Adjust the "
        "itinerary accordingly while staying grounded in the same data."
        if revision_feedback
        else ""
    )

    guardrail_feedback = state.get("guardrail_retry_feedback")
    guardrail_note = (
        f"\nIMPORTANT — your previous draft was rejected by an output check: "
        f"{guardrail_feedback}. Fix this in the rewrite."
        if guardrail_feedback
        else ""
    )

    # Only what the traveler picked. Falling back to the whole search result meant a SKIPPED flight or hotel was still written
    # into the itinerary (and its price into the Budget) as if chosen.
    flight = state.get("selected_flight") or None
    hotel = state.get("selected_hotel") or None

    try:
        draft = await draft_itinerary_text(
            trip_request=state.get("trip_request", {}),
            weather_result=state.get("weather_result"),
            flight=flight, hotel=hotel,
            revision_note=revision_note, guardrail_note=guardrail_note,
            language=state.get("language", "en"),
        )
    except Exception:  # noqa: BLE001 - degrade gracefully, don't lose gathered data
        draft = _fallback_draft(state)

    return Command(
        goto="output_guardrail",
        update={
            "itinerary_draft": draft,
            "guardrail_retry_feedback": None,
            "completed_agents": [*state["completed_agents"], "itinerary_agent"],
            "agent_trace": [
                *state["agent_trace"],
                {"agent": "itinerary_agent", "summary": "Drafted the itinerary."},
            ],
        },
    )
