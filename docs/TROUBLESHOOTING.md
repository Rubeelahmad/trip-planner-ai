# Troubleshooting

Symptom, cause, fix. Every row is backed by code or [HISTORY.md](../HISTORY.md). Setup details are in [DEPLOYMENT.md](./DEPLOYMENT.md).

## 1. Backend will not start

| Symptom | Cause | Fix |
|---|---|---|
| Startup fails on Windows with a psycopg / event-loop error | psycopg async (LangGraph Postgres checkpointer) needs a `SelectorEventLoop`; uvicorn hardcodes `ProactorEventLoop` on Windows ([app/loop_factory.py](../app/loop_factory.py), HISTORY.md "Windows-specific") | Run `uvicorn app.main:app --loop app.loop_factory:loop_factory`. Not needed on Linux/Docker. [README.md](../README.md) says `--reload` already picks a compatible loop. |
| `RuntimeError: JWT_SECRET must be set in production.` or `...at least 32 bytes in production.` | `ENVIRONMENT=production` with a blank or short `JWT_SECRET` ([app/platform/security.py](../app/platform/security.py)) | Set a random 32+ byte secret: `python -c "import secrets; print(secrets.token_urlsafe(48))"`. |
| `RuntimeError: CORS_ALLOW_ORIGINS must not include '*'` | Wildcard CORS with credentials ([app/main.py](../app/main.py)) | List explicit origins, comma-separated. |
| Connection refused or auth failure at `init_pool` | Postgres down or wrong `POSTGRES_*` / `DATABASE_URL`. In compose, `POSTGRES_HOST` must be `db` | Check the DB container is healthy. The DB itself is auto-created, so a missing database is not the cause. |
| `Refusing to auto-create database ...` | DB name is not `[A-Za-z_][A-Za-z0-9_]*` ([app/db/pool.py](../app/db/pool.py)) | Rename it or create it manually. |
| Schema change or `ALTER TABLE` hangs | A stale lock, e.g. an open pgAdmin session (HISTORY.md, security round) | Check `pg_locks`, close the session, restart the app. |
| LLM calls fail | Missing `GROQ_API_KEY` (or `OPENAI_API_KEY` when `LLM_PROVIDER=openai`) | Set the key. Set both for automatic fallback on rate limit (`LLM_FALLBACK_ENABLED`). |
| Cannot sign in to `/admin` | No super admin: `SUPER_ADMIN_EMAIL`/`PASSWORD` unset (startup logs a warning) or password under 10 characters (logs an error and skips) ([app/platform/seed.py](../app/platform/seed.py)) | Set both (password 10+ characters) and restart. Seeding only runs if that email does not exist yet. |
| Everyone logged out after every restart | `JWT_SECRET` blank in dev, so an ephemeral key is used | Set `JWT_SECRET` in `.env`. |
| Docker compose: backend will not start | `.env` missing (`env_file: .env`) | `cp .env.example .env`. |

## 2. Stale code after an edit (reload stall)

| Symptom | Cause | Fix |
|---|---|---|
| Code change has no effect; old behaviour persists | `uvicorn --reload` can silently stall on Windows. HISTORY.md (2026-09-24 cont. 10) describes a reload cycle that looked clean but served old code. Several entries (e.g. 2026-10-19 cont. 4/5/6) say "backend restart required" | Confirm the restart completed in `backend_err.log` (look for `trip planner ready` after your edit). If not: kill every `python.exe`/`uvicorn.exe`, confirm nothing listens on port 8000, start exactly one fresh process, re-verify. |
| New tables or backfill missing | Schema and backfill run only at startup ([app/db/pool.py](../app/db/pool.py), [app/main.py](../app/main.py)) | Restart the backend. |
| A server started without `--reload` keeps old code | By design (HISTORY.md, 2026-10-19 cont. 4) | Restart it. |

## 3. Duffel

| Symptom | Cause | Fix |
|---|---|---|
| Flights show illustrative data and `error` | `DUFFEL_API_KEY` blank (`DuffelNotConfigured`) or a Duffel HTTP error; [app/tools/flights.py](../app/tools/flights.py) returns `mock` data | Set a key. The log line is `Duffel flight search failed (<status>), falling back to mock data`. |
| Sandbox vs live | A `duffel_test_` key means sandbox (`duffel_test_mode`): simulated "Duffel Airways" offers for any real route ([app/config.py](../app/config.py)) | Use a live key for real inventory. Test-mode orders still create a real PNR in the sandbox. |
| `POST /stays/search` returns **403**; hotels are mock | Duffel Stays is a separately gated product; access was requested but is not approved. Log: `Duffel Stays search failed (403), falling back to mock data` ([app/tools/hotels.py](../app/tools/hotels.py)) | Expected until Duffel approves; no code change is needed once granted. Stays sandbox data also exists only at one fixed location. |
| Checkout returns **410** "This flight is no longer available" | The offer expired or vanished when `book_flight` re-fetched it ([public.py](../app/platform/routers/public.py), `_revalidate_flight_offer`) | Search again. A fare-options cache hit can occasionally yield a stale offer id (HISTORY.md 2026-10-16 cont. 3). The pre-charge revalidation is what prevents a wrong charge. |
| Checkout returns **409** with a new price | Live price moved more than `BOOKING_PRICE_TOLERANCE_BPS` (default 100 = 1%) | The frontend shows "confirm new price". Tune the tolerance in `.env` if cent-rounding trips it. |
| 410 "This hold has expired" / 409 "hold already paid, failed..." | Hold-order payment path ([public.py](../app/platform/routers/public.py) around lines 920-930) | Create a new hold by searching again. |
| 502 "Could not confirm this flight's current price" | Duffel unreachable during revalidation | Retry; check `backend_err.log` for the `offer revalidation failed` traceback. |
| 503 on booking | Duffel not configured | Set `DUFFEL_API_KEY`. |

## 4. Cache and Redis

| Symptom | Cause | Fix |
|---|---|---|
| Log: `Redis configured (...) but unreachable - caching disabled for this run` | Redis down at startup. `_connection_failed` is sticky for the process ([app/platform/cache.py](../app/platform/cache.py)) | Start Redis and restart the backend. Compose uses `redis://redis:6379/0`. Locally: `docker run -d -p 6379:6379 redis:7-alpine`. |
| Everything works but is slow | `REDIS_URL` blank, so caching is intentionally off | Set it. |
| Prices or listings look old | Cached search TTL is capped at the soonest fare expiry. Agency, WhatsApp-channel and package lookups use `REDIS_CACHE_TTL_SECONDS` (60 s) | Wait for TTL, or delete keys with `cache.delete` / `delete_prefix`. |
| Popular Searches shows blanks with all prices missing | A bundle with zero resolved previews is cached only 2 minutes (`_POPULAR_PREVIEW_RETRY_TTL_SECONDS`) | Wait and reload; look for Duffel rate-limit/outage in the log. |
| Rate-limit lockout (login, search, chat turns) clears only after a restart | Rate limiters are in-process ([deps.py](../app/platform/deps.py)) and reset on restart | Restart clears them. Not shared across instances. |

## 5. Slow Popular Searches

`docs/POPULAR_SEARCHES.md` does not exist. This is from [app/platform/routers/public.py](../app/platform/routers/public.py) and HISTORY.md (2026-10-19 cont. 5-6, 2026-10-11).

How `/api/public/popular-searches` works: the request path never builds the bundle. It serves process memory, then a fresh Redis copy, then the last-known-good Redis copy (`popular_previews:<agency>:stale`, 7-day TTL), then rollups-only cards flagged `pending`. Anything not fresh triggers a single-flight background refresh. Loops warm active agencies every 45 min and all agencies every 5 h. Counts come from the small `popular_daily_counts` table, not raw `activity_events`.

| Symptom | Cause | Fix |
|---|---|---|
| First load after a deploy or Redis flush shows cards without prices for a few seconds | Cold cache; `pending` cards are re-polled every 3 s, up to 8 times | Normal. Prices arrive in about 3 s. |
| Page is empty or never gets prices | Redis disabled or unreachable (no bundle storage), or Duffel failing | Fix Redis (section 4); check the log for Duffel errors. |
| Hotel cards missing or slow | Stays 403 triggers mock fallback; city geocoding is cached in Redis for 7 days to avoid re-geocoding | Ensure Redis is up. See section 3 for the 403. |
| Whole-server stalls during a bundle build | Fixed in HISTORY.md (blocking SSL context per HTTP call, now shared via `app/tools/http.py`) | Make sure the backend was restarted on current code. |
| Counts look wrong | `popular_daily_counts` drift | `TRUNCATE popular_daily_counts` and restart; it re-backfills from `activity_events`. Never delete `activity_events` (no retention policy; analytics needs up to 365 days). |

## 6. Webhooks

| Symptom | Cause | Fix |
|---|---|---|
| Paddle, Stripe or WhatsApp webhook returns **404** | Feature disabled: `PADDLE_WEBHOOK_SECRET` (with API key), `STRIPE_WEBHOOK_SECRET` (with secret key) or `WHATSAPP_WEBHOOK_VERIFY_TOKEN` is blank | Set the secret and restart. HISTORY.md (2026-10-15 cont. 2) hit this with a blank Paddle secret. |
| Paddle or Stripe **400** "Missing/Invalid signature" | Wrong signing secret (sandbox vs production, or a Stripe CLI `whsec_` vs the dashboard one), or the body was altered by a proxy ([paddle_webhook.py](../app/platform/routers/paddle_webhook.py), [stripe_webhook.py](../app/platform/routers/stripe_webhook.py)) | Use the secret from the matching environment; pass the raw body through unchanged. |
| **500** "Temporary error - please retry" | A DB error while applying the event. The provider will retry | Check the log; a retry is safe (Stripe events are recorded in `stripe_events` for idempotency, HISTORY.md 2026-09-24). |
| Payment succeeded but invoice or booking stays pending | Webhook not reachable (local machine, tunnel down) | The payment is also confirmed on return from checkout: travel payments `POST /bookings/sync-payment` (and the reconciler), agency billing `sync-stripe` / `sync-paddle`. Tick `transaction.completed` for Paddle. |
| WhatsApp verification fails with **403** | `hub.verify_token` differs from `WHATSAPP_WEBHOOK_VERIFY_TOKEN` ([whatsapp.py](../app/platform/routers/whatsapp.py)) | Paste the exact value into every agency's Meta App. |
| WhatsApp messages never arrive; log says `signature mismatch ... message dropped` | The agency's stored app secret does not match | Re-save the channel credentials. The endpoint still answers 200 so Meta does not retry. |
| WhatsApp messages stopped after a tunnel restart | Quick-tunnel URL changed; the Meta callback still points to the old one (owner note) | Use a stable domain (see DEPLOYMENT.md section 10). |
| Meta status events appear in the log, no reply | Delivery/read events are logged (`non-message event`) and ignored | Not a bug. |
| WhatsApp channel will not save tokens | `WHATSAPP_TOKEN_ENCRYPTION_KEY` blank (`whatsapp_encryption_configured` false) | Generate a Fernet key (command in `.env.example`). |

## 7. Frontend dev

| Symptom | Cause | Fix |
|---|---|---|
| API calls fail or hit the wrong host | `NEXT_PUBLIC_API_URL` defaults to `http://127.0.0.1:8000`; it is inlined at build | Set it in `frontend/.env.local` for dev, or as a build arg for Docker, then rebuild. |
| Next.js API or convention differs from what you remember | This is Next.js 16.3.6; [frontend/AGENTS.md](../frontend/AGENTS.md) says to read `node_modules/next/dist/docs/` before coding | Read the relevant guide first. |
| Stale compile or type errors after deleting/renaming a page | `.next/types/validator.ts` references the deleted route (e.g. the deleted `flights/details/page.tsx`); tsconfig includes `.next/types/**` and `.next/dev/types/**` | Stop the dev server, delete `frontend/.next`, rerun. |
| Strange behaviour from the Turbopack dev cache (`next dev` runs Turbopack per `frontend_dev.log`) | Cache under `.next` | Stop the server, delete `.next`, restart. Turbopack-specific problems are Not found in HISTORY.md. |
| `Export X doesn't exist in target module` / `ReferenceError: Sparkles is not defined` | Missing or renamed export or missing import, seen in `frontend_dev.log` and `frontend_err.log` | Fix the import; Fast Refresh then does a full reload. |
| Hydration warning on `<html>` or theme/language flash | `layout.tsx` runs inline `THEME_INIT_SCRIPT` and `LANG_INIT_SCRIPT` before hydration and sets `suppressHydrationWarning` on `<html>` | Expected for `<html>`. For other mismatches, avoid reading `localStorage`/`window` during render. Read in an effect, as done for `?q=` via `useSearchParams` (HISTORY.md 2026-10-11). |
| `?q=` deep link lands with an empty box | Client router cache reusing a mounted page | Already fixed with `useSearchParams()`; keep that pattern. |
| Language or theme reset | Stored in `localStorage`; old browsers may hold a stale language value (owner note) | Clear site data. |
| Agency dashboard live updates missing | WebSocket `/api/agency/ws` blocked by a proxy, or multi-instance backend ([ws_manager.py](../app/platform/ws_manager.py) is in-process) | Forward upgrades; run one instance. |

## 8. Reading `backend_err.log`

Uvicorn and the app log to stderr, so [`backend_err.log`](../backend_err.log) (repo root, git-ignored via `*.log`) is the main file; `backend_out.log` holds stdout. Format from `logging.basicConfig` in [app/main.py](../app/main.py): `YYYY-MM-DD HH:MM:SS LEVEL logger: message`.

| Look for | Meaning |
|---|---|
| `trip planner ready (environment=..., llm_provider=...)` | Startup finished; after your edit this proves the restart took. |
| `postgres pool ready, schema verified` | DB and schema step done. |
| `Redis cache connected` or `... unreachable - caching disabled` | Cache state. |
| `seeded popular_daily_counts with N rows` | One-time backfill ran. |
| `created super admin account for ...` / `No super admin exists...` | Seed result. |
| `httpx: HTTP Request: POST https://api.duffel.com/... "HTTP/1.1 403 Forbidden"` | Duffel call status; a Stays 403 is followed by the mock-fallback warning. |
| `WARNING ... falling back to mock data` | A Duffel failure was masked by mock data. |
| `WhatsApp signature mismatch` / `non-message event` | See section 6. |
| `Stripe webhook signature verification failed` | Wrong webhook secret. |
| `popular_daily_counts backfill failed` | Backfill exception (startup continues). |

Quick checks: `GET /health` should return `{"status":"ok"}`. Search the log by level (`ERROR`, `Traceback`) first, then by logger name (`trip_planner.tools.hotels`, `trip_planner.platform.seed`).
