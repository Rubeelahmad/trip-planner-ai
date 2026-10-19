"""Single entry point that turns an HTTP request into a graph run: applies
input guardrails, seeds/continues the LangGraph state for a thread_id,
streams progress, and persists everything (messages + trip search results)
to Postgres. Both the streaming and non-streaming API routes call this.
"""
import asyncio
import logging
from typing import Any, AsyncIterator

from langchain_core.messages import HumanMessage
from langgraph.types import Command

from app.agents.graph import get_graph
from app.agents.state import new_state
from app.config import settings
from app.db import repository
from app.guardrails.input_guardrails import check_input, check_topical_relevance
from app.llm import get_llm
from app.platform import repo as platform_repo
from app.tools.ip_geolocation import display_label, locate_ip

logger = logging.getLogger("trip_planner.runner")

_FALLBACK_ERROR_REPLY = {
    "en": "Something went wrong while planning your trip. Please try again in a moment.",
    "ar": "حدث خطأ أثناء تخطيط رحلتك. يرجى المحاولة مرة أخرى بعد قليل.",
}
_OUT_OF_CREDITS_REPLY = {
    "en": (
        "Our AI trip planner is taking a short break right now. Please contact our "
        "travel team directly and we'll be happy to plan your trip with you."
    ),
    "ar": (
        "يأخذ مخطط رحلاتنا بالذكاء الاصطناعي استراحة قصيرة الآن. يرجى التواصل مع "
        "فريق السفر لدينا مباشرة وسيسعدنا مساعدتك في تخطيط رحلتك."
    ),
}


async def _record_event_best_effort(event_type: str, *, internal: bool = False, **kwargs) -> None:
    # Analytics must never break a traveler's turn — credit *charges* are
    # not routed through here (those are awaited and checked directly).
    # `internal=True` (an agency admin's own AI chat planner, see
    # routers/agency_planner.py) no-ops entirely — this is the ONLY gate
    # keeping an agency's own internal usage out of their Visitors tab/
    # funnel counts, which otherwise read purely from activity_events with
    # no way to tell a synthetic "agencyuser-<id>" apart from a real
    # visitor once it's hashed into visitor_ref.
    if internal:
        return
    try:
        await platform_repo.record_billable_event(event_type, cost=0, **kwargs)
    except Exception:  # noqa: BLE001
        logger.exception("failed to record %s event", event_type)

# In-process per-thread_id locks so two overlapping requests for the same
# thread (a double-submit, two open tabs) can't both read-modify-write the
# same Postgres checkpoint concurrently. This only serializes within a
# single server process — a multi-process/multi-instance deployment would
# need a Postgres advisory lock instead; noted as a scaling follow-up.
_thread_locks: dict[str, asyncio.Lock] = {}
_thread_locks_guard = asyncio.Lock()


async def _get_thread_lock(thread_id: str) -> asyncio.Lock:
    async with _thread_locks_guard:
        lock = _thread_locks.get(thread_id)
        if lock is None:
            lock = asyncio.Lock()
            _thread_locks[thread_id] = lock
        return lock


def _display_text_for_resume(resume_value: Any) -> str:
    if isinstance(resume_value, dict):
        if "answer" in resume_value:
            return str(resume_value["answer"])
        if resume_value.get("decision") == "approve":
            return "Downloaded the itinerary as a PDF ✅"
        if resume_value.get("decision") == "revise":
            return f"Please revise: {resume_value.get('feedback', '')}"
        if "option_id" in resume_value:
            label = resume_value.get("label")
            return f"Selected: {label}" if label else f"Selected option {resume_value['option_id']}"
    return str(resume_value)


def _derive_title(values: dict) -> str | None:
    destination = (values.get("trip_request") or {}).get("destination")
    return f"Trip to {destination}" if destination else None


def _data_payload(values: dict) -> dict:
    return {
        "flights": values.get("flights_result"),
        "hotels": values.get("hotels_result"),
        "weather": values.get("weather_result"),
        "geocode": values.get("geocode_result"),
        "selected_flight": values.get("selected_flight"),
        "selected_hotel": values.get("selected_hotel"),
    }


async def astream_turn(
    thread_id: str,
    message: str | None = None,
    resume_value: Any = None,
    *,
    agency_id: int | None = None,
    visitor_id: str | None = None,
    client_ip: str | None = None,
    language: str | None = None,
    skip_user_message_record: bool = False,
    internal: bool = False,
) -> AsyncIterator[dict]:
    lock = await _get_thread_lock(thread_id)
    async with lock:
        async for event in _astream_turn_locked(
            thread_id, message=message, resume_value=resume_value,
            agency_id=agency_id, visitor_id=visitor_id, client_ip=client_ip, language=language,
            skip_user_message_record=skip_user_message_record, internal=internal,
        ):
            yield event


async def _astream_turn_locked(
    thread_id: str,
    message: str | None = None,
    resume_value: Any = None,
    *,
    agency_id: int | None = None,
    visitor_id: str | None = None,
    client_ip: str | None = None,
    language: str | None = None,
    skip_user_message_record: bool = False,
    internal: bool = False,
) -> AsyncIterator[dict]:
    """Yields `{"type": "step", ...}` progress events followed by exactly one
    `{"type": "final", ...}` event describing the turn's outcome.

    `skip_user_message_record` is for a caller that already recorded
    `message` itself before invoking this (the WhatsApp takeover-sweeper —
    see whatsapp_takeover_sweeper.py — re-runs the graph on a message that
    was saved when it first arrived, hours earlier, so it must not be
    saved a second time here).

    `agency_id` is the tenant whose widget this thread lives on (None for
    the platform's own site): each new trip message that passes the
    guardrails costs that agency `credit_cost_trip_search` credits,
    refunded if the graph run then fails.

    `internal` marks an agency admin's own AI chat planner session (see
    routers/agency_planner.py) — credits still charge the same real cost,
    but no `activity_events` row is recorded for it (see
    `_record_event_best_effort`), so it never shows up as a phantom
    visitor in that agency's own Visitors tab or funnel counts."""
    graph = get_graph()
    credits_charged = 0
    config = {"configurable": {"thread_id": thread_id}}
    lang = language if language in ("en", "ar") else "en"

    snapshot_before = await graph.aget_state(config)
    prior_values = snapshot_before.values or {}
    is_new_thread = not prior_values
    search_id: int | None = prior_values.get("trip_search_id")

    if resume_value is not None:
        free_text_key = None
        is_revise = isinstance(resume_value, dict) and resume_value.get("decision") == "revise"
        if isinstance(resume_value, dict):
            if "answer" in resume_value:
                free_text_key = "answer"
            elif is_revise:
                free_text_key = "feedback"

        if free_text_key:
            free_text = str(resume_value.get(free_text_key, ""))
            guardrail = check_input(free_text)
            safe_text = guardrail.redacted_text or free_text
            resume_value = {**resume_value, free_text_key: safe_text}
            await repository.add_message(thread_id, "user", _display_text_for_resume(resume_value))

            if not guardrail.allowed:
                await repository.add_message(thread_id, "assistant", guardrail.reason)
                yield {
                    "type": "final",
                    "status": "completed",
                    "reply": guardrail.reason,
                    "blocked": True,
                    "guardrail_notes": guardrail.flags,
                }
                return

            if is_revise:
                # A "revise" resume routes back through extract_details
                # (see approval.py), which can clear already-completed
                # workers and trigger a brand new weather/flights/hotels/
                # itinerary run — the same paid work as a fresh message.
                # Bill it the same way (blocking/refundable), and give it
                # its own trip_search row so each revised plan is tracked
                # and downloadable independently rather than silently
                # sharing — and free-riding on — the original search's
                # download charge.
                cost = settings.credit_cost_trip_search
                if agency_id is not None and cost > 0:
                    balance = await platform_repo.adjust_credits(agency_id, -cost, "trip_search", f"thread:{thread_id}")
                    if balance is None:
                        await repository.add_message(thread_id, "assistant", _OUT_OF_CREDITS_REPLY[lang])
                        await _record_event_best_effort(
                            "search_blocked_no_credits", agency_id=agency_id, thread_id=thread_id, visitor_id=visitor_id, internal=internal,
                        )
                        yield {
                            "type": "final",
                            "status": "completed",
                            "reply": _OUT_OF_CREDITS_REPLY[lang],
                            "blocked": True,
                        }
                        return
                    credits_charged = cost

                search_id = await repository.create_trip_search(thread_id, f"Revise: {safe_text}"[:2000])
                # Picked up by approval.py's revise branch and threaded
                # into the graph state as the new trip_search_id — not a
                # real decision field, so it's inert for any caller (e.g.
                # the graph test suite) that resumes without it.
                resume_value = {**resume_value, "_new_trip_search_id": search_id}
                await _record_event_best_effort(
                    "trip_search", agency_id=agency_id, thread_id=thread_id, visitor_id=visitor_id, internal=internal,
                    metadata={"search_id": search_id, "query": safe_text[:200], "credits_charged": credits_charged, "revise": True},
                )
        else:
            await repository.add_message(thread_id, "user", _display_text_for_resume(resume_value))

        graph_input = Command(resume=resume_value, update={"language": lang})
    else:
        stripped = (message or "").strip()
        guardrail = check_input(stripped)
        safe_text = guardrail.redacted_text or stripped
        if not skip_user_message_record:
            await repository.add_message(thread_id, "user", safe_text)

        if not guardrail.allowed:
            await repository.add_message(thread_id, "assistant", guardrail.reason)
            yield {
                "type": "final",
                "status": "completed",
                "reply": guardrail.reason,
                "blocked": True,
                "guardrail_notes": guardrail.flags,
            }
            return

        prior_messages = await repository.list_messages(thread_id)
        has_prior_context = len(prior_messages) > 1
        topical = await check_topical_relevance(get_llm(), stripped, has_prior_context)
        if not topical.allowed:
            await repository.add_message(thread_id, "assistant", topical.reason)
            yield {
                "type": "final",
                "status": "completed",
                "reply": topical.reason,
                "blocked": True,
                "guardrail_notes": topical.flags,
            }
            return

        cost = settings.credit_cost_trip_search
        if agency_id is not None and cost > 0:
            balance = await platform_repo.adjust_credits(agency_id, -cost, "trip_search", f"thread:{thread_id}")
            if balance is None:
                await repository.add_message(thread_id, "assistant", _OUT_OF_CREDITS_REPLY[lang])
                await _record_event_best_effort(
                    "search_blocked_no_credits", agency_id=agency_id, thread_id=thread_id, visitor_id=visitor_id, internal=internal,
                )
                yield {
                    "type": "final",
                    "status": "completed",
                    "reply": _OUT_OF_CREDITS_REPLY[lang],
                    "blocked": True,
                }
                return
            credits_charged = cost

        search_id = await repository.create_trip_search(thread_id, safe_text)
        await _record_event_best_effort(
            "trip_search", agency_id=agency_id, thread_id=thread_id, visitor_id=visitor_id, internal=internal,
            metadata={"search_id": search_id, "query": safe_text[:200], "credits_charged": credits_charged},
        )

        if is_new_thread:
            # Best-effort: never let a slow/unreachable geolocation lookup
            # delay or fail a turn — a departure city just doesn't get
            # auto-filled if this doesn't resolve in time.
            location_hint = None
            try:
                loc = await locate_ip(client_ip)
                location_hint = display_label(loc) if loc else None
            except Exception:  # noqa: BLE001
                logger.info("IP geolocation lookup raised unexpectedly; continuing without an origin hint", exc_info=True)

            seed = new_state(thread_id, client_location_hint=location_hint, language=lang)
            seed["trip_search_id"] = search_id
            seed["messages"] = [HumanMessage(content=stripped)]
            graph_input = seed
        else:
            # Continuing an existing thread: preserve everything the
            # checkpoint already knows (trip_request, gathered data,
            # completed_agents, ...) and only reset this turn's own
            # processing-cycle bookkeeping. `messages` uses the
            # `add_messages` reducer so this appends rather than replacing
            # history. See app/agents/extractor.py for how a genuine
            # destination change (vs. a same-trip follow-up) resets the
            # gathered-data fields instead.
            graph_input = {
                "messages": [HumanMessage(content=stripped)],
                "trip_search_id": search_id,
                "final_response": None,
                "supervisor_hops": 0,
                "output_retries": 0,
                "guardrail_notes": [],
                "language": lang,
            }

    try:
        async for update in graph.astream(graph_input, config=config, stream_mode="updates"):
            for node_name in update:
                if node_name == "__interrupt__":
                    continue
                yield {"type": "step", "node": node_name}
    except Exception:  # noqa: BLE001 - a single failed turn must not crash the API
        logger.exception("graph execution failed for thread_id=%s", thread_id)
        if credits_charged and agency_id is not None:
            try:
                await platform_repo.adjust_credits(
                    agency_id, credits_charged, "refund_failed_search", f"search:{search_id}"
                )
            except Exception:  # noqa: BLE001
                logger.exception("failed to refund credits for search_id=%s", search_id)
        await repository.add_message(thread_id, "assistant", _FALLBACK_ERROR_REPLY[lang])
        if search_id is not None:
            await repository.update_trip_search(search_id, status="failed")
        await repository.touch_thread(thread_id)
        yield {"type": "final", "status": "completed", "reply": _FALLBACK_ERROR_REPLY[lang], "error": True}
        return

    snapshot = await graph.aget_state(config)
    values = snapshot.values or {}
    search_id = values.get("trip_search_id")
    title = _derive_title(values)

    if snapshot.interrupts:
        payload = snapshot.interrupts[0].value
        reply_text = payload.get("question") or payload.get("itinerary") or (
            "أحتاج إلى مزيد من المعلومات للمتابعة." if lang == "ar" else "I need a bit more input to continue."
        )
        await repository.add_message(
            thread_id, "assistant", reply_text, metadata={"interrupt": payload, "trip_search_id": search_id}
        )
        if search_id is not None:
            await repository.update_trip_search(
                search_id,
                trip_request=values.get("trip_request") or {},
                flights_result=values.get("flights_result"),
                hotels_result=values.get("hotels_result"),
                weather_result=values.get("weather_result"),
                status="awaiting_human",
            )
        await repository.touch_thread(thread_id, title=title)
        if payload.get("type") == "approval" and search_id is not None:
            trip = values.get("trip_request") or {}
            await _record_event_best_effort(
                "plan_generated", agency_id=agency_id, thread_id=thread_id, visitor_id=visitor_id, internal=internal,
                dedupe_key=f"search:{search_id}",
                metadata={"search_id": search_id, "destination": trip.get("destination"),
                          "start_date": trip.get("start_date"), "end_date": trip.get("end_date")},
            )

        yield {
            "type": "final",
            "status": "interrupted",
            "interrupt": payload,
            "trip_request": values.get("trip_request"),
            "agent_trace": values.get("agent_trace", []),
            "trip_search_id": search_id,
        }
        return

    final_response = values.get("final_response") or _FALLBACK_ERROR_REPLY[lang]
    await repository.add_message(
        thread_id,
        "assistant",
        final_response,
        metadata={
            "trip_request": values.get("trip_request"),
            "data": _data_payload(values),
            "agent_trace": values.get("agent_trace", []),
            "guardrail_notes": values.get("guardrail_notes", []),
            "trip_search_id": search_id,
        },
    )
    if search_id is not None:
        await repository.update_trip_search(
            search_id,
            trip_request=values.get("trip_request") or {},
            flights_result=values.get("flights_result"),
            hotels_result=values.get("hotels_result"),
            weather_result=values.get("weather_result"),
            itinerary=final_response,
            guardrail_notes=values.get("guardrail_notes", []),
            status="completed",
        )
    await repository.touch_thread(thread_id, title=title)

    yield {
        "type": "final",
        "status": "completed",
        "reply": final_response,
        "trip_request": values.get("trip_request"),
        "data": _data_payload(values),
        "agent_trace": values.get("agent_trace", []),
        "guardrail_notes": values.get("guardrail_notes", []),
        "trip_search_id": search_id,
    }


async def run_turn(
    thread_id: str,
    message: str | None = None,
    resume_value: Any = None,
    *,
    agency_id: int | None = None,
    visitor_id: str | None = None,
    client_ip: str | None = None,
    language: str | None = None,
    skip_user_message_record: bool = False,
    internal: bool = False,
) -> dict:
    """Non-streaming convenience wrapper — drains `astream_turn` and returns
    only the terminal event."""
    result: dict | None = None
    async for event in astream_turn(
        thread_id, message=message, resume_value=resume_value,
        agency_id=agency_id, visitor_id=visitor_id, client_ip=client_ip, language=language,
        skip_user_message_record=skip_user_message_record, internal=internal,
    ):
        if event["type"] == "final":
            result = {k: v for k, v in event.items() if k != "type"}
    assert result is not None
    return result
