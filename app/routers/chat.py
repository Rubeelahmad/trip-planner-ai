"""Chat/session API: thread lifecycle + turn-taking against the LangGraph
supervisor. `thread_id` is the session key — persisted client-side and sent
on every call, so a conversation (and any pending human-in-the-loop
interrupt) survives page reloads and backend restarts alike (state lives in
Postgres, not memory)."""
import json
import logging
import uuid

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.agents.graph import get_graph
from app.agents.recommend import get_place_recommendations
from app.agents.runner import astream_turn, run_turn
from app.config import settings
from app.db import repository
from app.llm import LLMNotConfigured
from app.platform import notifications, repo as platform_repo
from app.platform.deps import (
    SlidingWindowLimiter, WidgetContext, client_ip, get_widget_context, require_feature, require_service,
)
from app.tools.hotels import search_hotels
from app.schemas import (
    CreateThreadRequest,
    LeadRequest,
    LeadResponse,
    MessagesResponse,
    RecommendationRequest,
    RecommendationResponse,
    SearchesResponse,
    ThreadListResponse,
    ThreadSummary,
    TurnRequest,
    TurnResponse,
)

logger = logging.getLogger("trip_planner.api")

router = APIRouter(prefix="/api", tags=["chat"])

# Every turn can spend an agency's credits (and, unlike the public search
# endpoints, has no per-request credit-balance short-circuit until deep
# inside the graph run) — bound by IP so a script can't hammer a widget's
# public key to drain credits or spam an LLM. 30/min covers genuine rapid
# back-and-forth conversation with room to spare.
turn_limiter = SlidingWindowLimiter(max_events=30, window_seconds=60)
leads_limiter = SlidingWindowLimiter(max_events=20, window_seconds=60)


async def _require_thread(thread_id: uuid.UUID, ctx: WidgetContext) -> dict:
    """A thread is only reachable by the browser (visitor id) that created
    it, on the same tenant it was created on — so one visitor can't read
    another's trip, and a thread started on agency A's widget can't be
    continued (and billed) under agency B's key. 404 rather than 403 so
    thread ids can't be probed for existence."""
    thread = await repository.get_thread(thread_id)
    if (
        thread is None
        or thread["visitor_id"] != ctx.visitor_id
        or thread["agency_id"] != ctx.agency_id
    ):
        raise HTTPException(status_code=404, detail="Thread not found")
    return thread


def _validate_turn_request(req: TurnRequest) -> None:
    if (req.message is None) == (req.resume is None):
        raise HTTPException(
            status_code=400, detail="Provide exactly one of `message` or `resume`."
        )


@router.post("/threads", response_model=ThreadSummary, status_code=201)
async def create_thread(
    req: CreateThreadRequest | None = Body(default=None),
    ctx: WidgetContext = Depends(get_widget_context),
):
    require_feature(ctx, "plan_with_ai")
    if ctx.visitor_id is None:
        raise HTTPException(status_code=400, detail="Missing or invalid X-Visitor-Id header.")
    thread = await repository.create_thread(
        req.title if req else None, agency_id=ctx.agency_id, visitor_id=ctx.visitor_id
    )
    try:
        await platform_repo.record_event(
            "session_started", agency_id=ctx.agency_id, thread_id=thread["id"], visitor_id=ctx.visitor_id
        )
    except Exception:  # noqa: BLE001 — analytics must not block starting a trip
        logger.exception("failed to record session_started")
    return thread


@router.get("/threads", response_model=ThreadListResponse)
async def list_threads(ctx: WidgetContext = Depends(get_widget_context)):
    return {"threads": await repository.list_threads(ctx.visitor_id, ctx.agency_id)}


@router.delete("/threads/{thread_id}", status_code=204)
async def delete_thread(thread_id: uuid.UUID, ctx: WidgetContext = Depends(get_widget_context)):
    await _require_thread(thread_id, ctx)
    # Best-effort: also drop the LangGraph checkpoint state (conversation +
    # any pending interrupt) so a deleted thread doesn't leave orphaned rows
    # behind in the checkpointer's own tables. The app-level row is the
    # source of truth for what the UI shows, so it's still deleted below
    # even if this fails for some reason.
    try:
        await get_graph().checkpointer.adelete_thread(str(thread_id))
    except Exception:  # noqa: BLE001
        logger.exception("failed to delete checkpoint state for thread_id=%s", thread_id)
    await repository.delete_thread(thread_id)


@router.get("/threads/{thread_id}/messages", response_model=MessagesResponse)
async def get_messages(thread_id: uuid.UUID, ctx: WidgetContext = Depends(get_widget_context)):
    await _require_thread(thread_id, ctx)
    return {"messages": await repository.list_messages(thread_id)}


@router.get("/threads/{thread_id}/searches", response_model=SearchesResponse)
async def get_searches(thread_id: uuid.UUID, ctx: WidgetContext = Depends(get_widget_context)):
    await _require_thread(thread_id, ctx)
    return {"searches": await repository.list_trip_searches(thread_id)}


@router.post("/threads/{thread_id}/turn", response_model=TurnResponse, dependencies=[Depends(require_service("plan"))])
async def post_turn(
    thread_id: uuid.UUID, req: TurnRequest, request: Request, ctx: WidgetContext = Depends(get_widget_context)
):
    _validate_turn_request(req)
    if turn_limiter.is_limited(client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests — please slow down a little.")
    turn_limiter.hit(client_ip(request))
    await _require_thread(thread_id, ctx)
    try:
        return await run_turn(
            str(thread_id), message=req.message, resume_value=req.resume,
            agency_id=ctx.agency_id, visitor_id=ctx.visitor_id, client_ip=client_ip(request),
            language=req.language,
        )
    except LLMNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        logger.exception("turn failed for thread_id=%s", thread_id)
        raise HTTPException(status_code=502, detail="Trip planner failed unexpectedly.") from e


@router.post("/threads/{thread_id}/turn/stream", dependencies=[Depends(require_service("plan"))])
async def post_turn_stream(
    thread_id: uuid.UUID, req: TurnRequest, request: Request, ctx: WidgetContext = Depends(get_widget_context)
):
    _validate_turn_request(req)
    if turn_limiter.is_limited(client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests — please slow down a little.")
    turn_limiter.hit(client_ip(request))
    await _require_thread(thread_id, ctx)

    async def event_stream():
        try:
            async for event in astream_turn(
                str(thread_id), message=req.message, resume_value=req.resume,
                agency_id=ctx.agency_id, visitor_id=ctx.visitor_id, client_ip=client_ip(request),
                language=req.language,
            ):
                yield json.dumps(event, default=str) + "\n"
        except LLMNotConfigured as e:
            yield json.dumps(
                {"type": "final", "status": "completed", "reply": str(e), "error": True}
            ) + "\n"
        except Exception:  # noqa: BLE001
            logger.exception("stream turn failed for thread_id=%s", thread_id)
            yield json.dumps(
                {
                    "type": "final",
                    "status": "completed",
                    "reply": "Something went wrong while planning your trip. Please try again.",
                    "error": True,
                }
            ) + "\n"

    return StreamingResponse(event_stream(), media_type="application/x-ndjson")


@router.post("/leads", response_model=LeadResponse, dependencies=[Depends(require_service("download"))])
async def submit_lead(
    req: LeadRequest, request: Request, ctx: WidgetContext = Depends(get_widget_context)
):
    """Captures a lead (name/email/phone) right before a PDF download and
    links this specific trip to them — upserted by email/phone within the
    agency so a returning visitor's new trip attaches to their existing
    record (see repository.upsert_lead). `trip_search_id` must be a trip
    this same visitor actually ran on this same tenant: the endpoint is
    reachable with nothing but an agency's *publishable* key (by design
    public/embeddable), so without this check anyone could upsert
    arbitrary contact details onto an agency's leads with no proof of any
    real interaction — including overwriting a real customer's saved name/
    email/phone by guessing or knowing them. The lead belongs to the
    agency whose widget the trip was planned on, and the download is
    billed once per plan (a re-download of the same plan is free)."""
    if leads_limiter.is_limited(client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests — please try again in a moment.")
    leads_limiter.hit(client_ip(request))

    owner = await repository.get_trip_search_owner(req.trip_search_id)
    if (
        owner is None
        or owner["visitor_id"] != ctx.visitor_id
        or owner["agency_id"] != ctx.agency_id
    ):
        raise HTTPException(status_code=404, detail="Trip not found")

    lead = await repository.upsert_lead(req.name, req.email, req.phone, agency_id=ctx.agency_id)
    await platform_repo.bill_new_lead(ctx.agency_id, lead)
    await repository.link_lead_to_search(owner["search_id"], lead["id"])
    if lead["is_new"] and ctx.agency:
        try:
            await notifications.notify_new_lead(lead, ctx.agency)
        except Exception:  # noqa: BLE001 — the lead/download is already saved; a notification failure must not fail this call
            logger.warning("new lead email notification failed for lead_id=%s", lead["id"], exc_info=True)
    if req.pdf_url and ctx.agency:
        try:
            await notifications.notify_itinerary_ready(lead, ctx.agency, pdf_url=req.pdf_url)
        except Exception:  # noqa: BLE001 — the lead/download is already saved; a notification failure must not fail this call
            logger.warning("itinerary-ready email failed for lead_id=%s", lead["id"], exc_info=True)
    await platform_repo.record_billable_event(
        "plan_downloaded",
        agency_id=ctx.agency_id,
        cost=settings.credit_cost_plan_download,
        dedupe_key=f"search:{owner['search_id']}",
        thread_id=owner["thread_id"],
        visitor_id=ctx.visitor_id,
        metadata={"search_id": owner["search_id"], "lead_id": lead["id"], "destination": owner["destination"]},
        reference=f"search:{owner['search_id']}",
    )
    return {"lead_id": lead["id"]}


@router.post("/recommendations", response_model=RecommendationResponse, dependencies=[Depends(require_service("plan"))])
async def recommendations_endpoint(req: RecommendationRequest):
    """Stateless — not scoped to a thread_id, since it's just "given this
    destination, suggest others (and, with dates, real hotels there too),"
    triggered client-side after a download or an idle-timeout wind-down
    (see ChatWindow.tsx)."""
    places = await get_place_recommendations(req.destination)

    hotels = None
    if req.start_date and req.end_date:
        try:
            hotels = await search_hotels(
                req.destination, req.start_date, req.end_date, req.adults or 1, max_results=4,
            )
        except Exception:  # noqa: BLE001 — a nice-to-have surfaced after the main task is already done
            logger.exception("hotel recommendation search failed for destination=%s", req.destination)

    return {"recommendations": places, "hotels": hotels}
