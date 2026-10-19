"""The agency dashboard's OWN conversational AI trip planner — the exact
same LangGraph engine (clarifying questions, flight/hotel selection with
skip, approval) that powers the client-facing chat widget (app/routers/
chat.py), but reachable by a logged-in agency admin instead of an
anonymous website visitor, so an agency can build a trip the same
interactive way a traveler would, then save it straight into their own
Trip Plans (see routers/agency.py's /trip-plans/from-planner).

Deliberately a separate, parallel set of routes rather than reusing
chat.py's: that router's ownership model is `(visitor_id, agency_id)` from
anonymous `X-Visitor-Id`/`X-Agency-Key` headers (`WidgetContext`), which
has no concept of an authenticated user at all. Here, ownership is scoped
to `(agency_id, user.id)` instead — encoded as a synthetic visitor_id
(`agencyuser-<id>`) so the existing `threads` table (and its UNIQUE-free
but visitor_id-keyed `list_threads`) needs no schema change to support
this, while still keeping each admin's own planning threads private from
their teammates.
"""
import logging
import uuid

from fastapi import APIRouter, Body, Depends, HTTPException

from app.agents.graph import get_graph
from app.agents.runner import run_turn
from app.db import repository
from app.llm import LLMNotConfigured
from app.platform.deps import CurrentUser, require_agency_user
from app.schemas import (
    CreateThreadRequest,
    MessagesResponse,
    ThreadListResponse,
    ThreadSummary,
    TurnRequest,
    TurnResponse,
)

logger = logging.getLogger("trip_planner.platform.agency_planner")

router = APIRouter(prefix="/api/agency/ai-planner", tags=["agency-ai-planner"])


def _visitor_id_for(user: CurrentUser) -> str:
    return f"agencyuser-{user.id}"


async def _require_thread(thread_id: uuid.UUID, user: CurrentUser) -> dict:
    """Mirrors chat.py's _require_thread — 404 (not 403) so thread ids
    can't be probed for existence; ownership is this admin's own synthetic
    visitor_id AND the agency, so one admin can't reach a teammate's
    in-progress planning thread, nor another agency's."""
    thread = await repository.get_thread(thread_id)
    if thread is None or thread["visitor_id"] != _visitor_id_for(user) or thread["agency_id"] != user.agency_id:
        raise HTTPException(status_code=404, detail="Thread not found")
    return thread


@router.post("/threads", response_model=ThreadSummary, status_code=201)
async def create_thread(
    req: CreateThreadRequest | None = Body(default=None), user: CurrentUser = Depends(require_agency_user)
):
    return await repository.create_thread(
        req.title if req else None, agency_id=user.agency_id, visitor_id=_visitor_id_for(user), is_agency_internal=True,
    )


@router.get("/threads", response_model=ThreadListResponse)
async def list_threads(user: CurrentUser = Depends(require_agency_user)):
    return {"threads": await repository.list_threads(_visitor_id_for(user), user.agency_id)}


@router.delete("/threads/{thread_id}", status_code=204)
async def delete_thread(thread_id: uuid.UUID, user: CurrentUser = Depends(require_agency_user)):
    await _require_thread(thread_id, user)
    try:
        await get_graph().checkpointer.adelete_thread(str(thread_id))
    except Exception:  # noqa: BLE001
        logger.exception("failed to delete checkpoint state for thread_id=%s", thread_id)
    await repository.delete_thread(thread_id)


@router.get("/threads/{thread_id}/messages", response_model=MessagesResponse)
async def get_messages(thread_id: uuid.UUID, user: CurrentUser = Depends(require_agency_user)):
    await _require_thread(thread_id, user)
    return {"messages": await repository.list_messages(thread_id)}


@router.post("/threads/{thread_id}/turn", response_model=TurnResponse)
async def post_turn(thread_id: uuid.UUID, req: TurnRequest, user: CurrentUser = Depends(require_agency_user)):
    if (req.message is None) == (req.resume is None):
        raise HTTPException(status_code=400, detail="Provide exactly one of `message` or `resume`.")
    await _require_thread(thread_id, user)
    try:
        return await run_turn(
            str(thread_id), message=req.message, resume_value=req.resume,
            agency_id=user.agency_id, visitor_id=_visitor_id_for(user), language=req.language, internal=True,
        )
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        logger.exception("agency planner turn failed for thread_id=%s", thread_id)
        raise HTTPException(status_code=502, detail="Trip planner failed unexpectedly.") from e
