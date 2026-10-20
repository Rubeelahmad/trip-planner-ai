"""Builds and compiles the trip-planning multi-agent graph, and owns the
lifecycle of the Postgres checkpointer that gives every thread_id durable,
resumable state (conversation + in-flight interrupts survive process
restarts, since it's all persisted in Postgres, not memory).
"""
import contextlib
import logging

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from app.agents.approval import human_approval
from app.agents.clarify import clarify_missing_info
from app.agents.extractor import extract_details
from app.agents.guardrail_node import output_guardrail_node
from app.agents.itinerary import itinerary_agent
from app.agents.selection import select_flight, select_hotel
from app.agents.state import AgentState
from app.agents.supervisor import supervisor
from app.agents.workers import flights_agent, hotels_agent, weather_agent
from app.config import settings

logger = logging.getLogger("trip_planner.graph")

_checkpointer_cm: contextlib.AbstractAsyncContextManager | None = None
_compiled_graph: CompiledStateGraph | None = None


def _build_graph(checkpointer) -> CompiledStateGraph:
    graph = StateGraph(AgentState)

    graph.add_node("extract_details", extract_details, destinations=("clarify", "supervisor"))
    graph.add_node("clarify", clarify_missing_info, destinations=("extract_details",))
    graph.add_node(
        "supervisor",
        supervisor,
        destinations=("weather_agent", "flights_agent", "hotels_agent", "itinerary_agent", "approval"),
    )
    graph.add_node("weather_agent", weather_agent, destinations=("supervisor",))
    graph.add_node("flights_agent", flights_agent, destinations=("select_flight",))
    graph.add_node("select_flight", select_flight, destinations=("supervisor",))
    graph.add_node("hotels_agent", hotels_agent, destinations=("select_hotel",))
    graph.add_node("select_hotel", select_hotel, destinations=("supervisor",))
    graph.add_node("itinerary_agent", itinerary_agent, destinations=("output_guardrail",))
    graph.add_node(
        "output_guardrail", output_guardrail_node, destinations=("itinerary_agent", "approval")
    )
    graph.add_node("approval", human_approval, destinations=("extract_details", "itinerary_agent", END))

    graph.add_edge(START, "extract_details")

    return graph.compile(checkpointer=checkpointer)


async def init_graph() -> CompiledStateGraph:
    """Call once at app startup. Opens (and keeps open for the process
    lifetime) the Postgres checkpointer connection pool used by every
    thread's conversation state."""
    global _checkpointer_cm, _compiled_graph
    if _compiled_graph is not None:
        return _compiled_graph

    checkpointer_cm = AsyncPostgresSaver.from_conn_string(settings.resolved_database_url)
    checkpointer = await checkpointer_cm.__aenter__()
    try:
        await checkpointer.setup()
        _compiled_graph = _build_graph(checkpointer)
    except Exception:
        # Don't leave a half-opened connection pool behind (and don't let a
        # failed attempt block a later retry from ever running __aenter__
        # again) if setup()/build fails after the pool is already open.
        await checkpointer_cm.__aexit__(None, None, None)
        raise

    _checkpointer_cm = checkpointer_cm
    logger.info("trip-planning graph compiled with Postgres checkpointer")
    return _compiled_graph


async def close_graph() -> None:
    global _checkpointer_cm, _compiled_graph
    if _checkpointer_cm is not None:
        await _checkpointer_cm.__aexit__(None, None, None)
    _checkpointer_cm = None
    _compiled_graph = None


async def reset_thread_state(thread_id: str) -> None:
    """Deletes ONE thread's saved planner state (its checkpoints), leaving
    the stored chat messages, lead and trip-search rows untouched. Used to
    un-brick a conversation whose checkpoint became unreadable (see
    runner.py's _is_corrupt_checkpoint) — the traveler keeps their history
    and simply starts a fresh planning run."""
    await get_graph().checkpointer.adelete_thread(thread_id)


async def restore_trip_state(thread_id: str, values: dict) -> None:
    """Replaces a thread's planner state with `values` (a previously saved
    trip), so the customer's next message edits THAT trip instead of
    whichever one the thread last worked on. The thread's current trip is
    not lost — every plan is stored in trip_searches / trip_versions."""
    graph = get_graph()
    await reset_thread_state(thread_id)
    await graph.aupdate_state({"configurable": {"thread_id": thread_id}}, values, as_node="approval")


def get_graph() -> CompiledStateGraph:
    if _compiled_graph is None:
        raise RuntimeError("Graph not initialized — call init_graph() at app startup first.")
    return _compiled_graph
