import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi_mcp import FastApiMCP

from app.agent import plan_trip
from app.agents.graph import close_graph, init_graph
from app.config import settings
from app.db.pool import close_pool, init_pool
from app.platform import booking_records, repo, storage
from app.platform.cache import close_cache, init_cache
from app.platform.deps import SlidingWindowLimiter, client_ip
from app.platform.hardening import (
    BodySizeLimitMiddleware,
    SecurityHeadersMiddleware,
    install_log_redaction,
    production_config_problems,
)
from app.platform.pricing import PricingError
from app.platform.ratelimit import RateLimitMiddleware
from app.platform.routers.admin import router as admin_router
from app.platform.routers.agency import router as agency_router
from app.platform.routers.agency_planner import router as agency_planner_router
from app.platform.routers.auth import router as auth_router
from app.platform.routers.paddle_webhook import router as paddle_webhook_router
from app.platform.routers.public import router as public_router
from app.platform.routers.public import popular_previews_cold_sweep_loop, popular_previews_warm_loop
from app.platform.routers.bookings import admin_router as bookings_admin_router, agency_router as bookings_agency_router, public_router as bookings_public_router
from app.platform.routers.earnings import admin_router as earnings_admin_router, agency_fee_router as earnings_agency_fee_router, agency_router as earnings_agency_router
from app.platform.routers.manage_booking import router as manage_booking_router
from app.platform.routers.admin_notifications import router as admin_notifications_router, ws_router as admin_notifications_ws_router
from app.platform.routers.commissions import admin_router as commissions_admin_router, agency_router as commissions_agency_router
from app.platform.routers.finance import admin_router as finance_admin_router, agency_router as finance_agency_router, public_router as finance_public_router
from app.platform.routers.site import admin_router as site_admin_router, agency_router as site_agency_router, public_router as site_public_router
from app.platform.routers.stripe_webhook import router as stripe_webhook_router
from app.platform.routers.whatsapp import router as whatsapp_router
from app.platform.routers.whatsapp import whatsapp_inbox_recovery_loop, whatsapp_takeover_sweep_loop
from app.platform.credit_lifecycle import credit_lifecycle_loop
from app.platform.payment_reconcile import reconcile_loop
from app.platform.security import resolve_jwt_secret
from app.platform.seed import run_seed
from app.routers.chat import router as chat_router
from app.schemas import TripRequest, TripResponse
from app.tools.currency import convert_currency
from app.tools.flights import search_flights
from app.tools.geocode import geocode_city
from app.tools.hotels import search_hotels
from app.tools.weather import get_weather_forecast

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("trip_planner")
install_log_redaction()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Fail fast (before touching the DB) if production is missing its
    # token-signing key, rather than on the first login attempt.
    resolve_jwt_secret()
    problems = production_config_problems()
    if problems:
        raise RuntimeError("Unsafe production configuration:\n - " + "\n - ".join(problems))
    await init_pool()
    try:
        seeded = await repo.backfill_popular_counts()
        if seeded:
            logging.getLogger("trip_planner").info("seeded popular_daily_counts with %d rows from activity_events", seeded)
    except Exception:  # noqa: BLE001 — the page falls back to curated rows; never block startup on this
        logging.getLogger("trip_planner").exception("popular_daily_counts backfill failed")
    try:
        from app.db import repository

        filled = await repository.backfill_trip_refs()
        if filled:
            logging.getLogger("trip_planner").info("gave %d existing trips a public reference", filled)
    except Exception:  # noqa: BLE001 — never block startup on this
        logging.getLogger("trip_planner").exception("trip reference backfill failed")
    await init_cache()
    try:
        await run_seed()
        await init_graph()
    except Exception:
        # init_graph() failing after init_pool() succeeded must not leak
        # the already-open DB pool.
        await close_pool()
        raise
    logger.info("trip planner ready (environment=%s, llm_provider=%s)", settings.environment, settings.llm_provider)
    sweep_task = asyncio.create_task(whatsapp_takeover_sweep_loop())
    inbox_task = asyncio.create_task(whatsapp_inbox_recovery_loop())
    credits_task = asyncio.create_task(credit_lifecycle_loop())
    reconcile_task = asyncio.create_task(reconcile_loop())
    backfill_task = asyncio.create_task(booking_records.backfill())       # booking rows + invoices for payments from before they existed
    popular_warm_task = asyncio.create_task(popular_previews_warm_loop())
    popular_cold_sweep_task = asyncio.create_task(popular_previews_cold_sweep_loop())
    try:
        yield
    finally:
        sweep_task.cancel()
        inbox_task.cancel()
        credits_task.cancel()
        reconcile_task.cancel()
        backfill_task.cancel()
        popular_warm_task.cancel()
        popular_cold_sweep_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await sweep_task
        with contextlib.suppress(asyncio.CancelledError):
            await inbox_task
        with contextlib.suppress(asyncio.CancelledError):
            await reconcile_task
        with contextlib.suppress(asyncio.CancelledError):
            await backfill_task
        with contextlib.suppress(asyncio.CancelledError):
            await popular_warm_task
        with contextlib.suppress(asyncio.CancelledError):
            await popular_cold_sweep_task
        await close_graph()
        await close_pool()
        await close_cache()


app = FastAPI(
    title="AI Trip Planner",
    description=(
        "Agentic AI trip planner: a LangGraph supervisor routes between "
        "flights/hotels/weather/itinerary agents, with guardrails and "
        "human-in-the-loop checkpoints, backed by Postgres session state."
    ),
    version="2.0.0",
    lifespan=lifespan,
    # The interactive docs list every endpoint to anyone who asks, so they are served in local development only (see
    # settings.api_docs_active); the Super Admin gets the schema from GET /api/admin/openapi.json.
    docs_url="/docs" if settings.api_docs_active else None,
    redoc_url="/redoc" if settings.api_docs_active else None,
    openapi_url="/openapi.json" if settings.api_docs_active else None,
)

# allow_credentials=True (cookies/Authorization headers) combined with a
# wildcard origin is a real credentialed-CORS hole — browsers forbid it in
# practice (wildcard + credentials is rejected client-side), but failing
# fast here catches the misconfiguration at startup instead of as a
# confusing runtime CORS failure, in case CORS_ALLOW_ORIGINS=* is ever
# set by mistake (e.g. copy-pasted from another project's .env).
if "*" in settings.cors_origins_list:
    raise RuntimeError(
        "CORS_ALLOW_ORIGINS must not include '*' — this app sends credentials "
        "(cookies/Authorization headers), so every allowed origin must be listed "
        "explicitly. Set it to your actual frontend URL(s), comma-separated."
    )

# Added before CORS so it sits inside it: a 429 still carries CORS headers.


@app.exception_handler(PricingError)
async def _pricing_error(_request: Request, exc: PricingError):
    # An invalid commission/tax/amount means the price cannot be built safely: checkout stops with a clear message.
    return JSONResponse(status_code=409, content={"detail": str(exc)})


app.add_middleware(RateLimitMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Agency-Key", "X-Visitor-Id", "Accept", "Accept-Language"],
    max_age=600,
)
app.add_middleware(SecurityHeadersMiddleware)
# JSON payloads on the dashboard are 5-20 KB of repetitive text; compressing them helps most over a tunnel or mobile
# link. Event streams are excluded by Starlette itself, so chat streaming is unaffected.
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)
app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.max_request_body_mb * 1024 * 1024)
if settings.trusted_hosts_list:
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.trusted_hosts_list)

# The local-disk storage fallback (used whenever storage_provider != "s3")
# serves its files back from here. The directory must exist *before*
# StaticFiles() is constructed (it checks at mount time, ahead of
# lifespan), so it's created eagerly here rather than in the lifespan —
# harmless even when S3 storage is actually in use, since nothing writes
# to it in that case.
storage.new_local_dir_ready()
app.mount("/uploads", StaticFiles(directory=settings.storage_local_dir), name="uploads")

app.include_router(chat_router)
app.include_router(auth_router)
app.include_router(agency_router)
app.include_router(agency_planner_router)
app.include_router(admin_router)
app.include_router(public_router)
app.include_router(site_agency_router)
app.include_router(site_public_router)
app.include_router(finance_public_router)
app.include_router(bookings_public_router)
app.include_router(bookings_agency_router)
app.include_router(bookings_admin_router)
app.include_router(commissions_agency_router)
app.include_router(earnings_agency_router)
app.include_router(earnings_agency_fee_router)
app.include_router(earnings_admin_router)
app.include_router(commissions_admin_router)
app.include_router(manage_booking_router)
app.include_router(admin_notifications_router)
app.include_router(admin_notifications_ws_router)
app.include_router(finance_agency_router)
app.include_router(finance_admin_router)
app.include_router(site_admin_router)
app.include_router(stripe_webhook_router)
app.include_router(paddle_webhook_router)
app.include_router(whatsapp_router)


@app.get("/health", operation_id="health_check")
async def health():
    return {"status": "ok"}


# --- Legacy single-shot planner (deterministic pipeline / direct Claude tool
# loop) — kept for backward compatibility and as MCP tools. The primary
# product surface is now the /api/threads chat flow above. ---------------

_legacy_limiter = SlidingWindowLimiter(max_events=20, window_seconds=60)


def _legacy_guard(request: Request) -> None:
    """These routes are unauthenticated and spend paid provider quota, so
    they're off in production unless LEGACY_TOOLS_ENABLED=true, and always
    rate limited per IP."""
    if not settings.legacy_tools_active:
        raise HTTPException(status_code=404, detail="Not found")
    if _legacy_limiter.hit_and_check(client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests — slow down.")


@app.post("/plan-trip", response_model=TripResponse, operation_id="plan_trip")
async def plan_trip_endpoint(req: TripRequest, request: Request):
    _legacy_guard(request)
    try:
        result = await plan_trip(req.model_dump())
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(e)) from e
    return result


@app.get("/tools/geocode", operation_id="geocode_city_tool")
async def geocode_tool(request: Request, city: str):
    _legacy_guard(request)
    return await geocode_city(city)


@app.get("/tools/weather", operation_id="get_weather_tool")
async def weather_tool(request: Request, lat: float, lon: float, start_date: str, end_date: str):
    _legacy_guard(request)
    return await get_weather_forecast(lat, lon, start_date, end_date)


@app.get("/tools/flights", operation_id="search_flights_tool")
async def flights_tool(
    request: Request,
    origin: str,
    destination: str,
    departure_date: str,
    return_date: str | None = None,
    adults: int = 1,
):
    _legacy_guard(request)
    return await search_flights(origin, destination, departure_date, return_date, adults)


@app.get("/tools/hotels", operation_id="search_hotels_tool")
async def hotels_tool(request: Request, city: str, check_in: str, check_out: str, adults: int = 1):
    _legacy_guard(request)
    return await search_hotels(city, check_in, check_out, adults)


@app.get("/tools/currency", operation_id="convert_currency_tool")
async def currency_tool(request: Request, amount: float, from_currency: str, to_currency: str):
    _legacy_guard(request)
    return await convert_currency(amount, from_currency, to_currency)


# Expose every endpoint above as an MCP tool over HTTP/SSE at /mcp, so any
# MCP-compatible client (Claude Desktop, agents, etc.) can drive this trip
# planner directly.
# The B2B platform routes (dashboards, auth, tenant widget API) are
# deliberately left out — they're an authenticated web-app surface, not
# trip-planning tools.
mcp = FastApiMCP(
    app,
    name="ai-trip-planner",
    description="Agentic AI trip planner tools",
    exclude_tags=["auth", "agency", "admin", "public", "stripe", "paddle", "whatsapp"],
)
if settings.legacy_tools_active:
    mcp.mount()
