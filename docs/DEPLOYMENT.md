# Deployment

Evidence-based: every setting below comes from [`app/config.py`](../app/config.py), [`.env.example`](../.env.example), [`Dockerfile`](../Dockerfile), [`docker-compose.yml`](../docker-compose.yml) and [`frontend/Dockerfile`](../frontend/Dockerfile). Anything not in code is marked "Not found in code".

## 1. Environments

| Environment | How it runs | Notes |
|---|---|---|
| Local dev | `uvicorn app.main:app --reload` + `cd frontend && npm run dev` ([README.md](../README.md) lines 196-207) | On Windows, without `--reload` add `--loop app.loop_factory:loop_factory` ([app/loop_factory.py](../app/loop_factory.py)). Postgres and Redis can come from `docker run` (see `.env.example`). |
| Docker Compose | `docker compose up --build` | Starts `db`, `redis`, `backend`, `frontend`. HISTORY.md (initial-build entry) says the backend image build was not fully verified end-to-end in the original environment. |
| Single VPS | Not found in code (no systemd unit, nginx or Caddy config in the repo) | Run the same compose stack or the two images behind a reverse proxy; see sections 6 and 10. |

The dev setup the owner used (Cloudflare quick tunnel, `cloudflared.exe`, ngrok logs at repo root) is fragile: the WhatsApp webhook broke on it. Production should use a real domain on a VPS.

## 2. Environment variables

Loaded by `pydantic-settings` from `.env` (`extra="ignore"`, so unknown keys do not crash). Names are the upper-cased setting names. "Required" means required for that feature to work; only the items marked **Prod** must be set for a production boot.

### LLM

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `LLM_PROVIDER` | `groq` | No | `groq` or `openai`. |
| `LLM_MODEL` | empty | No | Override; resolves to `openai/gpt-oss-120b` (groq) or `gpt-4o-mini` (openai). |
| `LLM_TEMPERATURE` | `0.2` | No | Sampling temperature. |
| `GROQ_API_KEY` | empty | Yes if provider is groq | Chat planner LLM. |
| `OPENAI_API_KEY` | empty | Yes if provider is openai | Also enables rate-limit fallback when set next to the Groq key. |
| `LLM_FALLBACK_ENABLED` | `true` | No | Retry one call on the other provider after a rate limit (`app/llm.py`). |
| `ANTHROPIC_API_KEY` | empty | No | Legacy `/plan-trip` only; falls back to a rule-based planner. |
| `DUFFEL_API_KEY` | empty | No | Flights and hotels. Blank gives mock data. `duffel_test_` prefix means sandbox (`duffel_test_mode`). |
| `DUFFEL_BASE_URL` | `https://api.duffel.com` | No | Duffel API base. |
| `AMADEUS_API_KEY`, `AMADEUS_API_SECRET`, `AMADEUS_BASE_URL` | empty, empty, `https://test.api.amadeus.com` | No | Dead settings, kept so old `.env` files do not crash. |

### Database

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `DATABASE_URL` | empty | No | Wins over the discrete vars if set. |
| `POSTGRES_HOST` | `localhost` | Yes (unless URL set) | Compose sets `db`. |
| `POSTGRES_PORT` | `5432` | No | |
| `POSTGRES_DB` | `trip_planner` | No | Auto-created at first start; must match `[A-Za-z_][A-Za-z0-9_]*` ([app/db/pool.py](../app/db/pool.py)). |
| `POSTGRES_USER` | `postgres` | No | Needs CREATEDB for auto-create. |
| `POSTGRES_PASSWORD` | empty | Yes in practice | |

### Redis and CORS

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `REDIS_URL` | empty | No | Blank disables caching (never a hard dependency). Unreachable at startup also disables it for that run ([app/platform/cache.py](../app/platform/cache.py)). |
| `REDIS_CACHE_TTL_SECONDS` | `60` | No | Default TTL for `set_json`. |
| `CORS_ALLOW_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | **Prod** | Comma-separated frontend origins. `*` aborts startup (credentials are sent). |
| `ENVIRONMENT` | `development` | **Prod** | Set to `production` to make a missing or short (<32 bytes) `JWT_SECRET` fatal. |

### Auth and bootstrap

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `JWT_SECRET` | empty | **Prod** | HS256 signing key. Empty in dev uses an ephemeral key (logins reset on restart). |
| `JWT_TTL_HOURS` | `12` | No | Login token lifetime. |
| `SUPER_ADMIN_EMAIL` | empty | Recommended | Seeds the first super admin if absent. |
| `SUPER_ADMIN_PASSWORD` | empty | Recommended | 10+ characters, else seeding is skipped and an error is logged. |

### Credits and booking pricing

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `CREDIT_COST_TRIP_SEARCH` | `1` | No | Credits per trip search. |
| `CREDIT_COST_PLAN_DOWNLOAD` | `1` | No | Per itinerary download. |
| `CREDIT_COST_FLIGHT_SEARCH` | `0` | No | |
| `CREDIT_COST_HOTEL_SEARCH` | `0` | No | |
| `TRIAL_CREDITS` | `25` | No | Granted on agency approval. |
| `BOOKING_COMMISSION_BPS` | `500` | No | Legacy commission on manually-booked leads (500 = 5%, 0 disables). |
| `BOOKING_PLATFORM_FEE_BPS` | `100` | No | Platform cut of real flight bookings, on the provider price. |
| `BOOKING_MARKUP_DEFAULT_BPS` | `500` | No | Agency markup when unset. |
| `BOOKING_MARKUP_MIN_BPS` / `BOOKING_MARKUP_MAX_BPS` | `300` / `1000` | No | Permitted markup range. |
| `TRAVEL_PAYMENT_PROVIDER` | `none` | No | `none`, `sandbox` (never in production) or `stripe` for traveller flight and hotel payments. **Never Paddle.** |
| `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED` | `false` | **Prod** | A real travel provider is refused in production until this is `true`; set it only after the customer payment, supplier funding and commission settlement have been verified (see [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)). |
| `COMMISSION_MAX_BPS` | `1000` | No | The highest single commission rate the pricing engine accepts. |
| `QUOTE_TTL_MINUTES` | `30` | No | How long a quote stays valid. |
| `EARNINGS_HOTEL_AFTER_CHECKOUT` | `true` | No | Hotel earnings become payable only after the stay. |
| `BOOKING_PRICE_TOLERANCE_BPS` | `100` | No | Allowed drift before checkout returns 409 "price changed". |

### Billing: Stripe and Paddle

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | empty | No | Enables Stripe Checkout and sync-on-return. Blank gives the pending-invoice flow. |
| `STRIPE_PUBLISHABLE_KEY` | empty | No | Defined in `config.py`, not in `.env.example`. |
| `STRIPE_WEBHOOK_SECRET` | empty | No | Enables `/api/stripe/webhook` (needs the secret key too). |
| `FRONTEND_BASE_URL` | `http://localhost:3000` | **Prod** | Stripe success/cancel redirect base; no trailing slash. |
| `PADDLE_API_KEY` | empty | No | Server-side Paddle, for agency software billing (plans and credit packs) only. |
| `PADDLE_CLIENT_SIDE_TOKEN` | empty | No | Paddle.js overlay; both this and the API key are needed (`paddle_enabled`). |
| `PADDLE_WEBHOOK_SECRET` | empty | No | Enables `/api/paddle/webhook`. |
| `PADDLE_ENVIRONMENT` | `sandbox` | **Prod** | `production` switches to `https://api.paddle.com`. |

Which gateway handles new agency plan checkouts is a live admin toggle (Super Admin, provider status), not an env var.

### Storage

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `STORAGE_PROVIDER` | `local` | **Prod** | `local` or `s3`. |
| `STORAGE_LOCAL_DIR` | `uploads` | No | Local dir, mounted at `/uploads`. |
| `STORAGE_LOCAL_BASE_URL` | `http://127.0.0.1:8000/uploads` | If local | Public URL of the mount. |
| `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_PUBLIC_BASE_URL` | empty | If s3 | All five are needed (`storage_enabled`). Otherwise storage falls back to local disk. |
| `S3_REGION` | `auto` | No | |
| `MAX_UPLOAD_MB` | `15` | No | |
| `LEGACY_TOOLS_ENABLED` | unset | No | `/plan-trip`, `/tools/*`, `/mcp`. Unset = on in development, off in production. |
| `TRUST_PROXY_HEADERS` | `false` | Behind a proxy | Honour `X-Forwarded-For` (last entry) for rate limiting. Only behind a proxy that overwrites it. |
| `TRUSTED_HOSTS` | empty | **Prod** | Accepted `Host` headers; production start-up fails if empty. |
| `MAX_REQUEST_BODY_MB` | `20` | No | Requests above this get 413 before being buffered. |
| `RATE_LIMIT_ENABLED` / `RATE_LIMIT_MULTIPLIER` / `RATE_LIMIT_BAN_SECONDS` | `true` / `1.0` / `600` | No | Global per-IP API limiter ([app/platform/ratelimit.py](../app/platform/ratelimit.py)); Redis-backed when `REDIS_URL` is set. |
| `PUBLIC_API_BASE_URL` | empty | **Prod** | API public https origin; itinerary links sent to customers are built from it. Blank = WhatsApp sends the PDF as an attachment and omits the link. |
| `MAX_CONCURRENT_AI_TURNS` | `8` | No | AI turns running at once per process; the rest queue. Size it to your model provider's tokens-per-minute limit. |
| `CUSTOMER_MSGS_PER_MINUTE` | `20` | No | Per-customer WhatsApp message cap. |
| `INTENT_LLM_ENABLED` | `false` | No | Model-based intent classification for unrecognised messages. |
| `LLM_FALLBACK_MODELS` | `openai/gpt-oss-120b,openai/gpt-oss-20b` | No | Extra models tried when the primary is rate limited. |
| `LLM_RATE_LIMIT_MAX_WAIT_SECONDS` | `25` | No | How long a turn waits for a model to refill when all are limited. |
| `LLM_HISTORY_MESSAGES` | `14` | No | Messages sent to the extraction model. |
| `PUBLIC_WEB_BASE_URL` | empty | **Prod** | Public https origin of the website; payment-page links for customers are built from it (falls back to `FRONTEND_BASE_URL`; a localhost value is never sent). |
| `MAX_BOOKING_AMOUNT` | `100000` | No | Ceiling on one online booking charge. |
| `DB_POOL_MIN_SIZE` / `DB_POOL_MAX_SIZE` | `2` / `10` | No | Postgres pool size. |
| `DB_STATEMENT_TIMEOUT_MS` | `60000` | No | Per-statement ceiling (schema bootstrap and the popular-counts backfill are exempt). |

### WhatsApp

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | empty | For WhatsApp | Blank makes the webhook return 404. |
| `WHATSAPP_TOKEN_ENCRYPTION_KEY` | empty | For WhatsApp | Fernet key that encrypts agency tokens. |
| `WHATSAPP_API_VERSION` | `v21.0` | No | Meta Graph API version. |
| `WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES` | `5` | No | Hand a human-held chat back to the AI (0 disables). |
| `WHATSAPP_ABANDONMENT_NUDGE_MINUTES` | `180` | No | Idle nudge (0 disables). |
| `WHATSAPP_ABANDONMENT_NUDGE_MAX_AGE_DAYS` | `14` | No | Do not nudge older threads. |
| `PLATFORM_WHATSAPP_PHONE_NUMBER_ID`, `PLATFORM_WHATSAPP_ACCESS_TOKEN`, `DEMO_REQUEST_NOTIFY_WHATSAPP` | empty | No | All three enable WhatsApp alerts for demo requests. |

### Email and calendar

| Name | Default | Required? | Purpose |
|---|---|---|---|
| `SMTP_HOST` | empty | No | Email is on only with host and from-address. |
| `SMTP_PORT` | `587` | No | |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | empty | No | |
| `SMTP_FROM_EMAIL` | empty | With host | Use the domain mailbox once it exists, with SPF, DKIM and DMARC published. |
| `EMAIL_LOGO_URL` / `EMAIL_SUPPORT_EMAIL` / `EMAIL_COMPANY_ADDRESS` | empty / empty / Dubai line | No | Email header logo (hosted PNG), "Need help?" address, footer line. |
| `NEXT_PUBLIC_CONTACT_EMAIL` / `NEXT_PUBLIC_CONTACT_PHONE` | dev defaults | No (frontend, rebuild) | Public contact details in the site footer. |
| `DEMO_REQUEST_NOTIFY_EMAIL` | empty | No | Falls back to `SUPER_ADMIN_EMAIL`. |
| `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, `GOOGLE_CALENDAR_REFRESH_TOKEN` | empty | No | All three give automatic Meet links. Setup steps are in the comment in `config.py`. |

### Safety limits

| Name | Default | Purpose |
|---|---|---|
| `MAX_SUPERVISOR_HOPS` | `8` | Graph hop cap. |
| `MAX_TOOL_ITERATIONS` | `3` | Tool-loop cap. |
| `MAX_GUARDRAIL_RETRIES` | `2` | Output-guardrail retries. |

Rate limiters (login, search, places, chat turns) are hard-coded `SlidingWindowLimiter` instances in [app/platform/deps.py](../app/platform/deps.py), [public.py](../app/platform/routers/public.py) and [app/routers/chat.py](../app/routers/chat.py), not env-configurable.

## 3. Dockerfile (backend)

[`Dockerfile`](../Dockerfile): `python:3.12-slim`, `curl` installed for the healthcheck, `pip install -r requirements.txt` with 120 s timeout and 10 retries, copies only `app/`, exposes 8000, and runs `uvicorn app.main:app --host 0.0.0.0 --port 8000` (no `--loop` flag, which is Linux-safe). `HEALTHCHECK` curls `/health` every 30 s with a 15 s start period. [`.dockerignore`](../.dockerignore) excludes `venv/`, `.env*` (except `.env.example`), `tests/`, `frontend/` and `.git/`, so secrets never enter the image. Nothing sets `ENVIRONMENT=production`; do that in `.env`.

## 4. docker-compose.yml walkthrough

| Service | Image / build | Key points |
|---|---|---|
| `db` | `postgres:17-alpine` | User, password and DB all `trip_planner_app` / `trip_planner`; volume `pgdata`; port 5432 published; `pg_isready` healthcheck. |
| `redis` | `redis:7-alpine` | Port 6379 published; `redis-cli ping` healthcheck. |
| `backend` | `build: .` | `env_file: .env` (must exist). Overrides `POSTGRES_*` to host `db`, `CORS_ALLOW_ORIGINS=http://localhost:3000` and `REDIS_URL=redis://redis:6379/0`. Waits for healthy `db` and `redis`. Port 8000. |
| `frontend` | `build: ./frontend` | Build arg `NEXT_PUBLIC_API_URL=http://localhost:8000`. Depends on `backend` (no health condition). Port 3000. |

Gotchas from the file itself:

- Compose has only the `pgdata` volume. There is no volume for `uploads/`, so local-storage files are lost when the backend container is recreated. Use `STORAGE_PROVIDER=s3` or add a mount.
- The default DB credentials and the published 5432/6379 ports are dev values. Change them and drop the `ports:` entries for a server.
- `NEXT_PUBLIC_SITE_URL` is not passed to the frontend build (see section 5).

## 5. Frontend build and start

[`frontend/Dockerfile`](../frontend/Dockerfile): three stages on `node:22-slim` (`npm ci`, then `npm run build`, then a runner). [`next.config.ts`](../frontend/next.config.ts) sets `output: "standalone"`, so the runner copies `.next/standalone`, `.next/static` and `public/`, runs as user `nextjs`, and starts `node server.js` on `PORT=3000`, `HOSTNAME=0.0.0.0`. Outside Docker use `npm run build` then `npm start` (scripts in [package.json](../frontend/package.json)). Next.js is 16.3.6, so read [frontend/AGENTS.md](../frontend/AGENTS.md) first.

`NEXT_PUBLIC_*` values are inlined at build time. Changing them needs a rebuild, not a restart.

| Variable | Default | Used by | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://127.0.0.1:8000` (trailing slash stripped) | [src/lib/api.ts](../frontend/src/lib/api.ts) | Backend base URL. The agency WebSocket is derived from it (`http` becomes `ws`, path `/api/agency/ws`) in [b2bApi.ts](../frontend/src/lib/b2bApi.ts). The Dockerfile declares it as a build `ARG`. |
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3000` | `layout.tsx`, `robots.ts`, `sitemap.ts`, [siteUrl.ts](../frontend/src/lib/siteUrl.ts) | Canonical public URL for metadata and copied links. The frontend Dockerfile has no `ARG` for it, so it is not baked in under compose. Add an `ARG`/`ENV` pair before relying on it. |

## 6. First-start behaviour

Order in `lifespan` ([app/main.py](../app/main.py)):

1. `resolve_jwt_secret()` fails fast in production if `JWT_SECRET` is missing or shorter than 32 bytes ([app/platform/security.py](../app/platform/security.py)).
2. `init_pool()` ([app/db/pool.py](../app/db/pool.py)): connects, creates the database if it does not exist, opens an asyncpg pool (1-10), and runs [`schema.sql`](../app/db/schema.sql) on **every** start. It is idempotent (`IF NOT EXISTS`). There is no migration tool (Not found in code), so destructive schema changes need manual SQL.
3. `repo.backfill_popular_counts()` seeds `popular_daily_counts` from `activity_events` only when the table is empty, under an advisory lock. Failures are logged and never block startup. To rebuild after drift: `TRUNCATE popular_daily_counts` and restart (HISTORY.md, 2026-10-19 cont. 6).
4. `init_cache()` connects Redis, or logs a warning and disables caching.
5. `run_seed()` ([app/platform/seed.py](../app/platform/seed.py)): inserts 5 default plans only when the plans table is empty, so admin edits survive. It creates the super admin from `SUPER_ADMIN_EMAIL`/`SUPER_ADMIN_PASSWORD` if that email does not exist. It only warns when no super admin exists and the vars are unset.
6. `init_graph()` sets up the LangGraph Postgres checkpointer. A failure here closes the pool before re-raising.
7. Three background tasks start, and are cancelled on shutdown:

| Loop | Interval | Does |
|---|---|---|
| `whatsapp_takeover_sweep_loop` | 60 s | Takeover auto-release and abandonment nudges. |
| `popular_previews_warm_loop` | 45 min | Refreshes Popular Searches bundles for agencies active in the last 24 h. |
| `popular_previews_cold_sweep_loop` | 5 h | Refreshes every active agency (matches the 6 h bundle TTL). |

Every instance runs all three loops (see section 9).

## 7. Reverse proxy and TLS

Not found in code: no proxy config is shipped. Guidance derived from the code:

- Terminate TLS at the proxy (Caddy, nginx or similar) and route the public API domain to `:8000` and the site domain to `:3000`.
- Forward WebSocket upgrades on `/api/agency/ws`; the frontend opens `wss://` automatically when `NEXT_PUBLIC_API_URL` is `https`.
- Webhooks need a public HTTPS URL: `/api/stripe/webhook` (travel payments, if the Stripe provider is used, and agency billing), `/api/paddle/webhook` (agency software billing only), `/api/whatsapp/webhook`.
- `GET /api/public/popular-searches` sends `Cache-Control: public` and a `Vary` header, so it is safe to cache at the edge.
- `CORS_ALLOW_ORIGINS`, `FRONTEND_BASE_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL` and `STORAGE_LOCAL_BASE_URL` (if local storage) must all use the final https domains.
- Allow uploads up to `MAX_UPLOAD_MB` (15) through the proxy body limit.

## 8. Backup and restore

Not found in code (no scripts). Everything persistent lives in Postgres: app tables, LangGraph checkpoints, and `activity_events`. Also back up `uploads/` if `STORAGE_PROVIDER=local`.

```bash
# backup (compose service "db", credentials from docker-compose.yml)
docker compose exec -T db pg_dump -U trip_planner_app -Fc trip_planner > trip_planner_$(date +%F).dump

# restore into an empty database
docker compose exec -T db pg_restore -U trip_planner_app -d trip_planner --clean --if-exists < trip_planner_YYYY-MM-DD.dump
```

`activity_events` has no retention policy and agency analytics needs up to 365 days of history. Do not prune it without asking the owner. `popular_daily_counts` is derived and can be rebuilt from it.

## 9. Health check and scaling limits

- `GET /health` returns `{"status":"ok"}`. It does not touch the DB or Redis; it only proves the process is up. The Dockerfile `HEALTHCHECK` uses it.
- Run **one** backend instance (one uvicorn worker). These are in-process only:

| State | Where | Needed before 2+ instances |
|---|---|---|
| Per-thread chat locks | `cache.distributed_lock` in [app/platform/cache.py](../app/platform/cache.py), used by [runner.py](../app/agents/runner.py) and the WhatsApp webhook | Redis-backed, so turns and messages for one conversation are ordered across instances. Set `REDIS_URL`; without it the lock is per process. |
| WebSocket fan-out | [app/platform/ws_manager.py](../app/platform/ws_manager.py) | Redis pub/sub (or LISTEN/NOTIFY). |
| Lead upsert lock | `_lead_upsert_lock` in [app/db/repository.py](../app/db/repository.py) | Advisory lock. |
| Rate limiters | [app/platform/ratelimit.py](../app/platform/ratelimit.py) (global) and the per-endpoint `SlidingWindowLimiter`s | The global limiter shares counters through Redis when `REDIS_URL` is set; set it for 2+ instances. The per-endpoint limiters are still per process. |
| Local file storage | `uploads/` | `STORAGE_PROVIDER=s3`. |
| Background loops | `app/main.py` lifespan | The warm path takes a Redis lock (`acquire_lock`); the WhatsApp sweep has no cross-process guard found in code. |

Redis itself is optional but strongly advised: without it every Popular Searches request misses its cache layers.

## 10. Production go-live checklist

- [ ] **WhatsApp outreach template** (per agency that wants to message customers first): create and get a message template approved in the agency's Meta WhatsApp Manager, then enter its name in *Embed & branding, WhatsApp*. Without it an agency can only reply to customers who wrote in the last 24 hours.
- [ ] **LLM: set `LLM_MODEL=openai/gpt-oss-120b` (paid Groq Developer plan, OpenAI key as overflow) and ship the cost-cutting work before launch:** small model (`gpt-oss-20b`) for routing/extraction/confirmations, Redis cache for repeat trip requests, shorter `LLM_HISTORY_MESSAGES` (14 → ~8), template replies for fixed answers, per-user daily token cap and max output length. Not built yet.
- [ ] **Agency software billing uses Paddle — complete [PADDLE_GO_LIVE.md](PADDLE_GO_LIVE.md).** **Travel payments do not use Paddle** (its policy prohibits travel reservation services): decide the travel payment arrangement first ([TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)); until then `TRAVEL_PAYMENT_PROVIDER=none` and online travel checkout stays off.
- [ ] Domain and VPS ready; TLS in place; no Cloudflare quick-tunnel or ngrok in the path.
- [ ] `ENVIRONMENT=production`; `JWT_SECRET` is 32+ random bytes.
- [ ] `SUPER_ADMIN_EMAIL`/`PASSWORD` (10+ characters) set, first login tested, then password rotated.
- [ ] Postgres password changed from the compose default; 5432 and 6379 not exposed publicly.
- [ ] `CORS_ALLOW_ORIGINS`, `FRONTEND_BASE_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL` all use https domains; frontend rebuilt after changing them.
- [ ] `STORAGE_PROVIDER=s3` (or a persistent volume) and `S3_*` set.
- [ ] **Rate limiting behind the proxy (do this at go-live):** set `TRUST_PROXY_HEADERS=true` so limits are per visitor, not one shared limit for the proxy's IP, and make sure the backend port is reachable only through the proxy (otherwise clients can spoof `X-Forwarded-For` and bypass limits). The proxy must append the real client IP to `X-Forwarded-For` (nginx `proxy_add_x_forwarded_for`; Caddy does this by default). Behind Cloudflare, add `CF-Connecting-IP` support first. Check: from two different networks, `X-RateLimit-Remaining` should count down independently.
- [ ] `REDIS_URL` set and "Redis cache connected" seen in the startup log.
- [ ] LLM key set (`GROQ_API_KEY` and/or `OPENAI_API_KEY`).
- [ ] `DUFFEL_API_KEY` is a live key, or mock data is accepted. Duffel Stays returns 403 until access is approved, so hotels use the mock fallback with no code change needed once granted.
- [ ] Paddle (agency software billing): `PADDLE_ENVIRONMENT=production`, API key, client token, webhook secret, and webhook pointed at `/api/paddle/webhook` (subscribe to `transaction.completed`). Stripe likewise if used for billing or as the travel provider (`checkout.session.completed`, `charge.dispute.created`).
- [ ] WhatsApp: verify token and Fernet key set; each agency's Meta App points at `https://<api-domain>/api/whatsapp/webhook`.
- [ ] **Scale the chat:** run several uvicorn workers (or instances) behind the proxy with `REDIS_URL` set (shared conversation locks and counters), size `MAX_CONCURRENT_AI_TURNS` to your model provider's tokens-per-minute limit, and move off the free model tier — the free tier allows about 8,000 tokens a minute per model, which a handful of simultaneous customers will exhaust. Run `python scripts/load_test_whatsapp.py` against a development database to measure overhead on your hardware.
- [ ] **Set `PUBLIC_API_BASE_URL`** to the API's https domain so itinerary links work on a customer's phone (a `127.0.0.1` link opens their own device).
- [ ] **After the domain is bought: set up email** — domain mailbox, `SMTP_*`/`SMTP_FROM_EMAIL`, SPF + DKIM + DMARC DNS records, `EMAIL_SUPPORT_EMAIL`, `EMAIL_LOGO_URL`, `NEXT_PUBLIC_CONTACT_EMAIL`/`NEXT_PUBLIC_CONTACT_PHONE` (rebuild the frontend), then a real test in Gmail, Outlook and a phone (see [INTEGRATIONS.md](INTEGRATIONS.md)).
- [ ] **WhatsApp on the agency's own phone (coexistence)** — a number connected to the Cloud API cannot also be used in the phone's WhatsApp app. Meta's coexistence feature allows the WhatsApp *Business* app and the API on one number, but only for numbers onboarded through Embedded Signup. Plan: (1) start Meta Tech Provider approval, business verification and app review early (they take time, and need the production domain); (2) build Embedded Signup to replace the manual phone-number-id and token paste; (3) handle the `smb_message_echoes` webhook so messages typed on the phone show in the dashboard and pause the AI (human takeover); (4) import the history sync Meta provides. Check Meta's current country list first (Nigeria and South Africa are excluded; some sources also list the EU/EEA, UK and South Korea). Until then: one dedicated number per agency for the AI planner.
- [ ] SMTP (and optionally Google Calendar) configured and a test demo request sent.
- [ ] Single backend instance; `pg_dump` backup scheduled and a restore tested.
- [ ] `/health` monitored; `backend_err.log` or container logs collected.
