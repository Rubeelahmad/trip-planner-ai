"""Data-gathering worker agents: weather, flights, hotels.

Each is a small, bounded ReAct-style tool-calling loop scoped to its own
tools — genuinely agentic (the LLM decides tool args and can retry with
different arguments, e.g. re-phrasing a city name if geocoding fails)
while staying cheap and safe via a hard iteration cap.
"""
import json
import logging

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langgraph.types import Command

from app.agents.state import AgentState
from app.agents.tools import FLIGHT_TOOLS, HOTEL_TOOLS, WEATHER_TOOLS
from app.config import settings
from app.llm import get_llm

logger = logging.getLogger("trip_planner.workers")


async def _run_tool_loop(system_prompt: str, tools: list) -> tuple[dict, str]:
    """Runs a bounded tool-calling loop. Returns (tool_results_by_name,
    final_summary_text)."""
    llm = get_llm().bind_tools(tools)
    tools_by_name = {t.name: t for t in tools}
    messages = [SystemMessage(content=system_prompt), HumanMessage(content="Begin.")]
    collected: dict = {}

    for _ in range(settings.max_tool_iterations):
        try:
            response: AIMessage = await llm.ainvoke(messages)
        except Exception:  # noqa: BLE001
            logger.exception("worker tool-loop LLM call failed")
            break

        messages.append(response)
        tool_calls = getattr(response, "tool_calls", None) or []
        if not tool_calls:
            text = response.content if isinstance(response.content, str) else ""
            return collected, text

        for call in tool_calls:
            tool = tools_by_name.get(call["name"])
            if tool is None:
                messages.append(
                    ToolMessage(content="Unknown tool.", tool_call_id=call["id"])
                )
                continue
            try:
                result = await tool.ainvoke(call["args"])
            except Exception as exc:  # noqa: BLE001
                result = {"error": str(exc)}
            collected[call["name"]] = result
            messages.append(
                ToolMessage(content=json.dumps(result, default=str), tool_call_id=call["id"])
            )

    return collected, ""


def _trace(agent: str, summary: str) -> dict:
    return {"agent": agent, "summary": summary}


async def weather_agent(state: AgentState) -> Command:
    trip = state["trip_request"]
    start_date = trip.get("start_date")
    end_date = trip.get("end_date")
    system = (
        "You are a weather-research agent for a trip planner. Look up the "
        f"weather forecast for destination={trip.get('destination')!r}. First call "
        "geocode_city_tool to get coordinates, then call get_weather_tool with "
        "those coordinates. When you call get_weather_tool, pass exactly these "
        f'two strings, copied verbatim — start_date="{start_date}" and '
        f'end_date="{end_date}" — do not reformat, reword, or recompute them. '
        "Once you have the forecast, reply with one short sentence summarizing "
        "conditions (no tool call)."
    )
    results, summary = await _run_tool_loop(system, WEATHER_TOOLS)

    return Command(
        goto="supervisor",
        update={
            "geocode_result": results.get("geocode_city_tool"),
            "weather_result": results.get("get_weather_tool"),
            "completed_agents": [*state["completed_agents"], "weather_agent"],
            "agent_trace": [
                *state["agent_trace"],
                _trace("weather_agent", summary or "Checked the destination's forecast."),
            ],
        },
    )


async def flights_agent(state: AgentState) -> Command:
    trip = state["trip_request"]
    origin = trip.get("origin") or "the nearest major international airport to the user"
    end_date = trip.get("end_date")
    # Spelled out as the exact literal tool arguments to pass (not just
    # mentioned in prose) — same fix as weather_agent's explicit
    # start_date/end_date copy below. Left as prose, a tool-calling LLM
    # reliably searched one-way even for a round-trip request: it would
    # pass departure_date but quietly drop return_date (which defaults to
    # None on search_flights_tool), never actually omitting it on purpose.
    return_date_instruction = (
        f'return_date="{end_date}"' if end_date else "return_date=null (the traveler gave no return date — a one-way search is correct here)"
    )
    system = (
        "You are a flight-search agent for a trip planner. Search flight offers "
        f"from origin={origin!r} to destination={trip.get('destination')!r}, "
        f"for {trip.get('adults', 1)} adult(s). Call search_flights_tool with your "
        "best-guess IATA/city names for origin and destination, and pass exactly "
        f'these literal values, copied verbatim — departure_date="{trip.get("start_date")}" '
        f"and {return_date_instruction}. Do not reformat, reword, or recompute them, "
        "and do not omit return_date when a real end_date is given above — this is a "
        "round trip unless told otherwise. If a home_currency "
        f"({trip.get('home_currency')}) is set and you got a price back, optionally "
        "call convert_currency_tool once to show the cost in that currency. Then "
        "reply with one short sentence summarizing what you found (no tool call)."
    )
    results, summary = await _run_tool_loop(system, FLIGHT_TOOLS)

    return Command(
        # Always hands off to select_flight next (not back to supervisor
        # directly) — it decides whether there's actually a choice to make
        # and only interrupts for a human pick if there is.
        goto="select_flight",
        update={
            "flights_result": results.get("search_flights_tool"),
            "completed_agents": [*state["completed_agents"], "flights_agent"],
            "agent_trace": [
                *state["agent_trace"],
                _trace("flights_agent", summary or "Searched flight offers."),
            ],
        },
    )


async def hotels_agent(state: AgentState) -> Command:
    trip = state["trip_request"]
    system = (
        "You are a hotel-search agent for a trip planner. Search hotel offers "
        f"in destination={trip.get('destination')!r}, for {trip.get('adults', 1)} adult(s). "
        "Call search_hotels_tool with your best-guess city name, and pass exactly "
        f'these literal values, copied verbatim — check_in="{trip.get("start_date")}" and '
        f'check_out="{trip.get("end_date")}". Do not reformat, reword, or recompute them. '
        "Then reply with one short sentence summarizing what you found (no tool call)."
    )
    results, summary = await _run_tool_loop(system, HOTEL_TOOLS)

    return Command(
        # Always hands off to select_hotel next — see the matching comment
        # in flights_agent above.
        goto="select_hotel",
        update={
            "hotels_result": results.get("search_hotels_tool"),
            "completed_agents": [*state["completed_agents"], "hotels_agent"],
            "agent_trace": [
                *state["agent_trace"],
                _trace("hotels_agent", summary or "Searched hotel offers."),
            ],
        },
    )
