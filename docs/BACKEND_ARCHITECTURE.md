# Backend Architecture

The backend is a single FastAPI application in `app/`. It talks to PostgreSQL through `asyncpg` (no ORM) and to LangGraph's Postgres checkpointer through `psycopg`. Redis is optional.

Related docs: [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [API_REFERENCE.md](API_REFERENCE.md), [AI_AGENTS.md](AI_AGENTS.md), [INTEGRATIONS.md](INTEGRATIONS.md), [PLATFORM.md](PLATFORM.md), [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md), [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md), [SECURITY.md](SECURITY.md), [TESTING.md](TESTING.md), [DEPLOYMENT.md](DEPLOYMENT.md).

## Module tree

Verified by listing `app/` (excluding `__pycache__`).

```
app/
  main.py              FastAPI app, lifespan, CORS, router mounting, legacy endpoints, MCP mount
  config.py            pydantic-settings Settings (env-driven), `settings` singleton
  llm.py               Chat-model factory: Groq or OpenAI, with rate-limit fallback
  loop_factory.py      SelectorEventLoop factory for uvicorn on Windows
  schemas.py           Pydantic models for the legacy /plan-trip endpoint
  agent.py             Legacy single-shot planner (used by /plan-trip and MCP)
  agents/              LangGraph multi-agent planner
    state.py             AgentState, TripDetails
    graph.py             Builds the StateGraph, owns the Postgres checkpointer lifecycle
    runner.py            HTTP-facing orchestration: guardrails, persistence, streaming, per-thread locks
    extractor.py         NL -> structured trip details
    clarify.py           interrupt: ask for missing details
    supervisor.py        routing LLM call plus deterministic guards
    workers.py           weather_agent, flights_agent, hotels_agent
    selection.py         interrupts: pick a flight / a hotel from a ranked shortlist
    itinerary.py         day-by-day itinerary synthesis (also reused by platform/trip_plans.py)
    guardrail_node.py    output guardrail node with bounded retry
    approval.py          interrupt: approve / revise the draft
    dates.py             fills dates when only a duration was given
    recommend.py         post-download destination recommendations
    llm_utils.py         structured-output retry helper
    tools.py             LangChain tool wrappers around app/tools/*
  guardrails/          input_guardrails.py, output_guardrails.py, patterns.py
  db/
    pool.py              asyncpg pool + schema bootstrap + auto-create database
    schema.sql           all application tables (idempotent)
    repository.py        data access for threads / messages / trip_searches / leads
  routers/
    chat.py              /api threads, turns, leads, recommendations
  platform/            B2B layer (agencies, users, billing, WhatsApp, proposals, analytics)
    repo.py              data access for the B2B tables (about 3,700 lines)
    analytics.py         read-only aggregates for the dashboards
    deps.py              auth dependencies, widget tenancy, login rate limiters
    security.py          scrypt password hashing, JWT issue/verify, resolve_jwt_secret
    seed.py              default plans and first super admin
    cache.py             Redis read-through cache helpers
    crypto.py            encryption of per-agency WhatsApp tokens
    schemas.py           request bodies for the platform API
    stripe_gateway.py, paddle_gateway.py (agency billing only), travel_payments/ (the traveller payment adapter), booking_payments.py, booking_pricing.py, pricing.py,
    commission_policy.py, earnings.py, booking_records.py, invoices.py, booking_refunds.py, reconciliation.py, arrangement.py, refunds.py (agency billing refunds)
    whatsapp_gateway.py, ws_manager.py, notifications.py, email_gateway.py, email_templates.py
    google_calendar.py, proposals.py, proposal_pdf.py, trip_plans.py, package_copy.py, storage.py
    routers/             admin.py, agency.py, agency_planner.py, auth.py, public.py,
                         stripe_webhook.py, paddle_webhook.py, whatsapp.py
  tools/               external API clients
    http.py              shared outbound httpx client factory (one SSL context)
    duffel_client.py, flights.py, hotels.py, weather.py, geocode.py, currency.py,
    ip_geolocation.py, search_cache.py
```

See [AI_AGENTS.md](AI_AGENTS.md) for what each graph node does, and [INTEGRATIONS.md](INTEGRATIONS.md) for the external APIs.

## Startup and shutdown (`app/main.py`, `lifespan`)

In order:

1. `resolve_jwt_secret()` fails fast if `ENVIRONMENT=production` and `JWT_SECRET` is missing or shorter than the minimum.
2. `init_pool()` creates the asyncpg pool (min 1, max 10), auto-creates the database if needed, and executes `schema.sql`.
3. `repo.backfill_popular_counts()` seeds `popular_daily_counts` from `activity_events` when the table is empty. Failure is logged and does not block startup.
4. `init_cache()` connects to Redis if `REDIS_URL` is set. An unreachable Redis is logged and caching is disabled for that run.
5. `run_seed()` seeds default plans (only if the `plans` table is empty) and the super admin, then `init_graph()` opens the Postgres checkpointer, calls `setup()` and compiles the graph. If either fails, the pool is closed and startup aborts.
6. Three background tasks are created with `asyncio.create_task`:

| Task | Defined in | Interval | Purpose |
|---|---|---|---|
| `whatsapp_takeover_sweep_loop` | `platform/routers/whatsapp.py` | 60 s | runs `run_whatsapp_takeover_sweep()` (auto-send a proposal when a human takeover has gone stale) and `run_whatsapp_abandonment_sweep()` (the "still there?" nudge) |
| `popular_previews_warm_loop` | `platform/routers/public.py` | 45 min | rebuilds Popular Searches bundles for agencies with recent traffic |
| `popular_previews_cold_sweep_loop` | `platform/routers/public.py` | 5 h | rebuilds bundles for every active agency |

On shutdown the three tasks are cancelled, then `close_graph()`, `close_pool()` and `close_cache()` run. All three loops are in-process, so running more than one backend instance means each runs its own copy (the warm loop uses a Redis lock per cache key to avoid duplicate rebuilds). See [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md).

Other `main.py` facts:

- App title "AI Trip Planner", version `2.0.0`.
- CORS uses `settings.cors_origins_list` with `allow_credentials=True`; the app raises at import time if `*` appears in `CORS_ALLOW_ORIGINS`.
- `/uploads` is a `StaticFiles` mount of `settings.storage_local_dir`, used by the local-disk storage fallback.
- `GET /health` returns `{"status": "ok"}` (used by the Dockerfile `HEALTHCHECK`).
- Legacy unauthenticated endpoints still exist: `POST /plan-trip` and `GET /tools/{geocode,weather,flights,hotels,currency}`.
- `FastApiMCP` exposes the app's operations at `/mcp`, excluding the tags `auth`, `agency`, `admin`, `public`, `stripe`, `whatsapp`. The tags `chat`, `paddle` and `agency-ai-planner` are not in that exclusion list.

## Routers and prefixes

Each prefix below is taken from the `APIRouter(...)` declaration. The count is the number of `@router.*` decorators in the file (a rough size indicator, includes the one WebSocket). The full route list belongs in [API_REFERENCE.md](API_REFERENCE.md).

| Prefix | File | Tag | Auth | Decorators |
|---|---|---|---|---|
| `/api` | `app/routers/chat.py` | chat | visitor headers | 9 |
| `/api/auth` | `platform/routers/auth.py` | auth | login/signup open, `/me*` bearer | 6 |
| `/api/agency` | `platform/routers/agency.py` | agency | bearer, agency roles (includes `WS /api/agency/ws`) | 77 |
| `/api/agency/ai-planner` | `platform/routers/agency_planner.py` | agency-ai-planner | bearer | 5 |
| `/api/admin` | `platform/routers/admin.py` | admin | router-level `require_super_admin` | 47 |
| `/api/public` | `platform/routers/public.py` | public | widget context (`X-Agency-Key`, `X-Visitor-Id`) | 26 |
| `/api/stripe` | `platform/routers/stripe_webhook.py` | stripe | signature | 1 (`POST /webhook`) |
| `/api/paddle` | `platform/routers/paddle_webhook.py` | paddle | signature | 1 (`POST /webhook`) |
| `/api/whatsapp` | `platform/routers/whatsapp.py` | whatsapp | Meta verify token / signature | 2 (`GET` and `POST /webhook`) |

Chat routes (`app/routers/chat.py`): `POST /api/threads`, `GET /api/threads`, `DELETE /api/threads/{thread_id}`, `GET .../messages`, `GET .../searches`, `POST .../turn`, `POST .../turn/stream`, `POST /api/leads`, `POST /api/recommendations`.

### Authentication and tenancy dependencies (`platform/deps.py`)

- Dashboard users: `get_current_user` decodes the bearer JWT, then loads role, agency and active flag from the database (`repo.get_user_auth_state`) rather than trusting claims, and compares the token `iat` with `users.password_changed_at`. Role guards: `require_super_admin`, `require_agency_user`, `require_agency_admin`.
- Widget traffic: `get_widget_context` reads `X-Agency-Key` and `X-Visitor-Id`. An invalid key returns 403 "This planner link isn't valid."; an inactive agency returns 403. No key means the platform's own site. `require_feature` enforces `agencies.enabled_features` server-side.
- Rate limiting: `SlidingWindowLimiter` (in-process) instances `login_limiter` (10 per 15 min), `login_ip_limiter` (60 per 15 min) and `signup_limiter` (15 per hour). Being in-process, the counters are per instance.
- Passwords use `hashlib.scrypt` (`security.py`).

See [SECURITY.md](SECURITY.md).

## Configuration (`app/config.py`)

`Settings(BaseSettings)` is instantiated once as `settings` (via `get_settings()` with `lru_cache`). Fields are grouped by comment banners in the file:

| Group | Examples |
|---|---|
| Environment | `environment` (default `development`) |
| Legacy planner | `anthropic_api_key`, `amadeus_*` (legacy, still present), `duffel_api_key`, `duffel_base_url` |
| LLM | `llm_provider` (`groq` default), `llm_model`, `llm_temperature`, `llm_fallback_enabled`, `groq_api_key`, `openai_api_key` |
| PostgreSQL | `database_url` or `postgres_host/port/db/user/password` (`resolved_database_url`) |
| Redis | `redis_url`, `redis_cache_ttl_seconds` (60) |
| CORS | `cors_allow_origins` |
| Graph limits | `max_supervisor_hops` (8), `max_tool_iterations` (3), `max_guardrail_retries` (2) |
| Auth | `jwt_secret`, `jwt_ttl_hours` (12), `super_admin_email`, `super_admin_password` |
| Credits | `credit_cost_trip_search` (1), `credit_cost_plan_download` (1), `credit_cost_flight_search` (0), `credit_cost_hotel_search` (0), `trial_credits` (25) |
| Booking pricing | the commission policy table (default agency 1.8 % + platform 1.2 %), `commission_max_bps` (1000), `booking_tax_bps`, `booking_payment_fee_bps` / `_fixed_minor`, `quote_ttl_minutes`, `booking_price_tolerance_bps` (100), `refund_review_hours`, `earnings_hotel_after_checkout`; legacy `booking_commission_bps` and `booking_markup_*` are unused |
| Travel payments | `travel_payment_provider` (`none`/`sandbox`/`stripe`), `travel_payments_settlement_verified`, `allow_stripe` |
| Stripe | `stripe_secret_key`, `stripe_publishable_key`, `stripe_webhook_secret`, `frontend_base_url` |
| Paddle (agency software billing only) | `paddle_api_key`, `paddle_client_side_token`, `paddle_webhook_secret`, `paddle_environment` (`sandbox`) |
| Storage | `storage_provider` (`local` or `s3`), `storage_local_dir`, `storage_local_base_url`, `s3_*`, `max_upload_mb` (15) |
| WhatsApp | `whatsapp_webhook_verify_token`, `whatsapp_token_encryption_key`, `whatsapp_api_version` (`v21.0`), `whatsapp_takeover_auto_release_minutes` (5), `whatsapp_abandonment_nudge_minutes` (180), `whatsapp_abandonment_nudge_max_age_days` (14) |
| Demo notifications | `smtp_*`, `demo_request_notify_email`, `demo_request_notify_whatsapp`, `platform_whatsapp_*` |
| Google Calendar | `google_calendar_client_id`, `google_calendar_client_secret`, `google_calendar_refresh_token` |

Derived properties include `smtp_enabled`, `google_calendar_enabled`, `stripe_enabled`, `paddle_enabled`, `redis_enabled`, `duffel_enabled`, `duffel_test_mode`, `storage_enabled`, `whatsapp_webhook_enabled`, `resolved_llm_model` (`openai/gpt-oss-120b` for Groq, `gpt-4o-mini` for OpenAI) and `cors_origins_list`. Environment variable names are the upper-cased field names (see `.env.example`).

## Persistence

- `app/db/repository.py` holds thread / message / trip-search / lead queries; `app/platform/repo.py` holds everything B2B. Both use the shared pool from `get_pool()` and raw SQL. A custom codec in `pool.py` converts `jsonb` to and from Python objects.
- Billable actions (credits) and events are written in transactions; for example `agencies.credits_balance` changes in the same transaction as the `credit_transactions` row, and `popular_daily_counts` is bumped in the same transaction as the search event.
- Schema handling is described in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## Caching layers

All Redis use degrades to a cache miss when `REDIS_URL` is blank or Redis is unreachable.

1. **`app/platform/cache.py`**: thin wrappers `get_json`, `set_json` (default TTL `redis_cache_ttl_seconds`), `delete`, `delete_prefix`, `acquire_lock` (`SET NX EX`) and `release_lock`. The client uses 2-second connect and socket timeouts, and a failed operation does not raise.
2. **Entity caches in `platform/repo.py`**: agency by id (`agency:id:{id}`), by public key (`agency:pubkey:{key}`, 30 s TTL), by slug (`agency:slug:{slug}`), WhatsApp channel lookups, the live package listing (prefix key, 20 s TTL, invalidated on package change), provider status (`provider_status:{provider}`) and platform settings (`platform_setting:{key}`). Writes call explicit invalidation helpers.
3. **Popular-search rollups in `platform/repo.py`**: 15 minute TTL (`_POPULAR_SEARCH_CACHE_TTL_SECONDS`), plus price-history samples (`price_history:{kind}:{key}`, 60 day TTL).
4. **`app/tools/search_cache.py`**: `cached_search(cache_key, fetch, is_cacheable, ttl_seconds)` wraps live flight and hotel searches. It adds single-flight de-duplication inside one process (`_inflight`) and across processes (a Redis lock, 45 s lock TTL, waiters poll the cache up to 30 s). Default TTL is 30 minutes (`DEFAULT_TTL_SECONDS`); flight and fare-option TTLs are capped to the soonest offer expiry. Used by `tools/flights.py` (`search_flights`, fare options), `tools/hotels.py` and `routers/public.py`.
5. **Popular Searches bundle** (`platform/routers/public.py`): stale-while-revalidate across process memory, a fresh Redis key `popular_previews:{agency_id|all}`, a 7 day "last known good" Redis key with the `:stale` suffix, and the Postgres table `popular_snapshots`. The request path never builds the bundle. See [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md).
6. **Browser/edge**: the popular previews endpoint sets `Cache-Control: public, max-age=60`.

## Concurrency notes

- `agents/runner.py` keeps `_thread_locks` (an in-process `asyncio.Lock` per thread id) so two requests cannot run the same graph thread at once.
- `platform/ws_manager.py` is an in-process WebSocket fan-out for agency dashboards, used when a WhatsApp conversation changes.
- Both, plus the login limiters and the background loops, are single-process designs. Running several backend instances would need Redis (or similar) for locks, rate limits and WebSocket fan-out.
- Outbound HTTP uses `tools/http.new_client()`, which shares one SSL context built at import. Building an SSL context per call was measured to block the event loop (see `HISTORY.md`, 2026-10-19 cont. 5).
- On Windows, psycopg async needs a `SelectorEventLoop`: run uvicorn with `--loop app.loop_factory:loop_factory` when not using `--reload`.

## Error handling conventions

- Legacy `POST /plan-trip` maps any exception to HTTP 502.
- Optional integrations (Duffel, Redis, SMTP, Stripe, Paddle, S3) are feature-flagged by whether their settings are populated; the `settings.*_enabled` properties are the checks. Without a Duffel key, flight and hotel tools return illustrative mock data.
- Input guardrails are documented as fail-open: a transient LLM failure in the check must not block a legitimate request (`guardrails/input_guardrails.py`).
