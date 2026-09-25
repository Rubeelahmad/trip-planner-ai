"""Synthesis node: writes the final day-by-day itinerary from whatever data
the worker agents gathered, grounded in the actual tool outputs."""
import json

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.types import Command

from app.agents.state import AgentState

_SYSTEM_TEMPLATE = """You are an expert trip-planning agent writing the final \
itinerary. Trip details: {trip_request}

Data gathered by specialist agents (use ONLY these facts for anything \
concrete like prices, flight numbers, hotel names, or temperatures — never \
invent numbers that aren't here):

Weather: {weather}
The traveler already picked this flight — write "Getting there" around it, \
not a list of alternatives: {flight}
The traveler already picked this hotel — write "Where to stay" around it, \
not a list of alternatives: {hotel}

Output EXACTLY this Markdown structure — it's parsed by code afterward, so \
follow it precisely:

- One short intro paragraph (no heading). If `dates_assumed` is true in the \
trip details, fold in one sentence noting a start date was assumed and \
inviting the user to correct it.
- One `## Day N: <short title>` heading per day of the trip (N = 1, 2, 3, \
...), each followed by a short paragraph or a few `- ` bullet points \
describing that day, weather-appropriate (use the real forecast where \
available, otherwise general seasonal advice).
- A `## Getting there` section citing the traveler's selected flight above \
(or noting none was selected/found).
- A `## Where to stay` section citing the traveler's selected hotel above \
(or noting none was selected/found).
- A `## Budget` section with a rough total based on the selected flight/hotel \
prices, converted to the traveler's home currency if that data is present.

Hard rules:
- Every day gets its OWN `## Day N: ...` heading — never combine multiple \
days into a single table, list, or paragraph block.
- Plain prose and `- ` bullets only. NEVER use a Markdown table (no `|` \
pipe-delimited rows) and NEVER use HTML tags like `<br>` — use a real line \
break or a new bullet instead.
- Plain ASCII/Latin punctuation only — no emoji, no decorative symbols, no \
smart quotes/dashes (use a plain `-` or `to`, and straight `'`/`"` quotes).
- Be concrete and cite the real data above. Keep it well under 1200 words.
{revision_note}{guardrail_note}"""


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
    selected_flight = state.get("selected_flight")
    flights = state.get("flights_result") or {}
    if selected_flight:
        lines += ["", "## Getting there", json.dumps(selected_flight, default=str)]
    elif flights.get("offers"):
        lines += ["", "## Flights found", json.dumps(flights["offers"], default=str)]
    selected_hotel = state.get("selected_hotel")
    hotels = state.get("hotels_result") or {}
    if selected_hotel:
        lines += ["", "## Where to stay", json.dumps(selected_hotel, default=str)]
    elif hotels.get("hotels"):
        lines += ["", "## Hotels found", json.dumps(hotels["hotels"], default=str)]
    return "\n".join(lines)


async def itinerary_agent(state: AgentState) -> Command:
    from app.llm import get_llm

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

    flight = state.get("selected_flight") or state.get("flights_result") or {"note": "not gathered"}
    hotel = state.get("selected_hotel") or state.get("hotels_result") or {"note": "not gathered"}

    prompt = _SYSTEM_TEMPLATE.format(
        trip_request=json.dumps(state.get("trip_request", {}), default=str),
        weather=json.dumps(state.get("weather_result") or {"note": "not gathered"}, default=str),
        flight=json.dumps(flight, default=str),
        hotel=json.dumps(hotel, default=str),
        revision_note=revision_note,
        guardrail_note=guardrail_note,
    )

    llm = get_llm()
    try:
        response = await llm.ainvoke(
            [SystemMessage(content=prompt), HumanMessage(content="Write it now.")]
        )
        draft = response.content if isinstance(response.content, str) else str(response.content)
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
