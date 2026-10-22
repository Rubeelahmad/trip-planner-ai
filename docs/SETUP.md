# Setup

Detailed local setup for the backend, database, frontend and optional services. For the shortest path see [QUICKSTART.md](QUICKSTART.md). The canonical environment reference is `.env.example` in the repo root, and the canonical field list is `app/config.py`.

Related docs: [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md), [DEPLOYMENT.md](DEPLOYMENT.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [TESTING.md](TESTING.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## Requirements

| Component | Version used by the project | Source |
|---|---|---|
| Python | 3.12 in the Docker image. The dev virtualenv in this checkout runs 3.14. No minimum is declared in the repo, so use 3.12 or newer. | `Dockerfile` |
| Node.js | 22 in the Docker image | `frontend/Dockerfile` |
| PostgreSQL | 17 in docker-compose. No minimum is declared in the repo. | `docker-compose.yml` |
| Redis | 7 in docker-compose. Optional. | `docker-compose.yml` |
| Docker and Docker Compose | Optional | |

A free Groq API key (https://console.groq.com/keys) is enough to run the AI planner. Everything else is optional in development.

## 1. Backend

```bash
python -m venv venv
./venv/Scripts/activate          # Windows (Git Bash); in PowerShell: .\venv\Scripts\Activate.ps1
# source venv/bin/activate       # macOS / Linux
pip install -r requirements.txt
pip install -r requirements-dev.txt   # only needed to run the tests
```

Create the environment file:

```bash
copy .env.example .env           # Windows cmd
# cp .env.example .env           # macOS / Linux
```

Minimum values to edit in `.env`:

| Variable | Notes |
|---|---|
| `GROQ_API_KEY` | needed for the default `LLM_PROVIDER=groq`. Use `LLM_PROVIDER=openai` with `OPENAI_API_KEY` instead if you prefer OpenAI. Setting both keys enables automatic OpenAI fallback on a Groq rate limit (`LLM_FALLBACK_ENABLED=true`). |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_HOST`, `POSTGRES_PORT` | defaults in `.env.example`: host `localhost`, port `5432`, db `trip_planner`, user `postgres`. Alternatively set `DATABASE_URL`, which wins when both are present. |
| `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD` | creates the first super admin at startup if that email does not exist. The password must be at least 10 characters or the admin is not created (an error is logged). |
| `JWT_SECRET` | required when `ENVIRONMENT=production`, at least 32 bytes. In development a blank value uses an ephemeral key, so logins reset on every restart. Generate one with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. |

Optional values (all listed in `.env.example`): `DUFFEL_API_KEY` (live flights and hotels; blank gives illustrative mock data), `REDIS_URL`, `STRIPE_*`, `PADDLE_*` (agency software billing only), `TRAVEL_PAYMENT_PROVIDER` (`sandbox` for local development), `STORAGE_PROVIDER` and `S3_*`, `WHATSAPP_*`, `SMTP_*`, `GOOGLE_CALENDAR_*`, `ANTHROPIC_API_KEY` (legacy `/plan-trip` only).

## 2. PostgreSQL

The app uses the database for application tables (`app/db/schema.sql`) and for LangGraph checkpoints (created by `langgraph-checkpoint-postgres`).

Option A, a local install. Create a dedicated role and let the app create the database:

```sql
CREATE ROLE trip_planner_app WITH LOGIN PASSWORD 'change-me';
ALTER ROLE trip_planner_app CREATEDB;
```

then set `POSTGRES_USER=trip_planner_app`, `POSTGRES_PASSWORD=change-me`, `POSTGRES_DB=trip_planner` in `.env`. `CREATEDB` lets `init_pool()` auto-create the database on first start (the name must match `[A-Za-z_][A-Za-z0-9_]*`).

Option B, Docker (matches the compose file):

```bash
docker run -d --name trip-planner-db -p 5432:5432 \
  -e POSTGRES_USER=trip_planner_app \
  -e POSTGRES_PASSWORD=trip_planner_app \
  -e POSTGRES_DB=trip_planner \
  postgres:17-alpine
```

with `POSTGRES_USER=trip_planner_app`, `POSTGRES_PASSWORD=trip_planner_app`, `POSTGRES_DB=trip_planner` in `.env`.

### What happens on first start

At startup (`app/main.py` lifespan) the backend:

1. creates the database if missing, then runs all of `schema.sql` (idempotent, runs on every start, there are no migrations);
2. backfills `popular_daily_counts` from `activity_events` when that table is empty;
3. connects to Redis if `REDIS_URL` is set;
4. seeds the default pricing plans (only when the `plans` table is empty) and the super admin;
5. opens the LangGraph checkpointer and creates its tables.

No manual `psql` step is required. Details: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## 3. Frontend

```bash
cd frontend
npm install
```

`frontend/.env.local` holds the public variables. The repo's copy sets:

```
NEXT_PUBLIC_API_URL=http://localhost:8000
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

`NEXT_PUBLIC_API_URL` is the only variable the API clients need (default `http://127.0.0.1:8000` if unset); it is compiled into the build. `NEXT_PUBLIC_SITE_URL` feeds `metadataBase`. These are the only two `NEXT_PUBLIC_*` variables the code reads. A multi-tenant test is done with a URL parameter (`?agency=pk_...` or `?agy=<slug>`), not an environment variable.

## 4. Run

Backend, from the repo root with the virtualenv active:

```bash
uvicorn app.main:app --reload
```

On Windows, psycopg's async mode needs a `SelectorEventLoop`. `--reload` runs the server in a subprocess that picks a compatible loop. Without `--reload` (or if the reloader appears stuck and the old process keeps serving), start it explicitly:

```bash
uvicorn app.main:app --loop app.loop_factory:loop_factory
```

Check the startup log for `trip planner ready (environment=..., llm_provider=...)` to confirm the restart actually completed.

Frontend, in a second terminal:

```bash
cd frontend
npm run dev
```

| URL | What |
|---|---|
| http://localhost:3000 | traveler portal (AI planner) |
| http://localhost:3000/flights, `/hotels`, `/packages`, `/popular-searches` | portal tabs |
| http://localhost:3000/for-agencies, `/signup`, `/login` | agency marketing, sign-up, sign-in |
| http://localhost:3000/admin | super-admin dashboard (sign in with `SUPER_ADMIN_EMAIL`) |
| http://127.0.0.1:8000/docs | Swagger UI |
| http://127.0.0.1:8000/health | health check, returns `{"status": "ok"}` |
| http://127.0.0.1:8000/mcp | MCP endpoint (legacy tools plus chat routes) |

## 5. Verify

```bash
curl http://127.0.0.1:8000/health
curl -X POST http://127.0.0.1:8000/api/threads -H "X-Visitor-Id: setup-check-visitor-01"
# -> {"id": "...", "title": "New trip", ...}
```

`X-Visitor-Id` must be 8 to 64 characters of `[A-Za-z0-9_-]`. Run the backend tests with `pytest` (see [TESTING.md](TESTING.md)).

## Optional services

### Redis cache

```bash
docker run -d --name trip-planner-redis -p 6379:6379 redis:7-alpine
```

then `REDIS_URL=redis://localhost:6379/0` in `.env`. Blank `REDIS_URL` disables caching with no other effect (an unreachable Redis is logged and ignored). Several features are faster or cheaper with it, notably live search de-duplication and the Popular Searches bundle; see [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md).

### File storage

`STORAGE_PROVIDER=local` (default) writes to `./uploads` and serves it at `/uploads` (`STORAGE_LOCAL_BASE_URL` must point at the backend). For an S3-compatible bucket set `STORAGE_PROVIDER=s3` plus `S3_ENDPOINT_URL`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_PUBLIC_BASE_URL`. `.env.example` has a Cloudflare R2 walkthrough.

### Docker Compose

```bash
docker compose up --build
```

Starts `db` (postgres:17-alpine, port 5432), `redis` (redis:7-alpine, port 6379), `backend` (port 8000) and `frontend` (port 3000, built with `NEXT_PUBLIC_API_URL=http://localhost:8000`). The backend reads `.env` through `env_file` and the compose file overrides the database host and credentials (`POSTGRES_HOST=db`, user and password `trip_planner_app`, db `trip_planner`), `CORS_ALLOW_ORIGINS=http://localhost:3000` and `REDIS_URL=redis://redis:6379/0`, so you do not set those in `.env` for compose. Put `GROQ_API_KEY` and other secrets in `.env` first. The first backend image build is slow because of the LangChain dependency tree.

### Payments, WhatsApp, email, calendar

These are configured through environment variables documented in `.env.example` and walked through in [INTEGRATIONS.md](INTEGRATIONS.md). Webhook-based ones (Stripe, Paddle, WhatsApp) need a publicly reachable URL.

## Environment variable reference (common)

| Variable | Default | Purpose |
|---|---|---|
| `ENVIRONMENT` | `development` | `production` makes `JWT_SECRET` mandatory |
| `LLM_PROVIDER` | `groq` | `groq` or `openai` |
| `LLM_MODEL` | (blank) | blank uses `openai/gpt-oss-120b` for Groq, `gpt-4o-mini` for OpenAI |
| `GROQ_API_KEY`, `OPENAI_API_KEY` | blank | provider keys |
| `DATABASE_URL` | blank | full DSN, overrides `POSTGRES_*` |
| `REDIS_URL`, `REDIS_CACHE_TTL_SECONDS` | blank, `60` | optional cache |
| `CORS_ALLOW_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | comma-separated, `*` is rejected at startup |
| `JWT_SECRET`, `JWT_TTL_HOURS` | blank, `12` | dashboard token signing |
| `CREDIT_COST_TRIP_SEARCH` / `_PLAN_DOWNLOAD` / `_FLIGHT_SEARCH` / `_HOTEL_SEARCH` | `1` / `1` / `0` / `0` | credits per action |
| `TRIAL_CREDITS` | `25` | granted once when an agency is approved |
| `DUFFEL_API_KEY` | blank | live flights/hotels; a `duffel_test_` prefix means sandbox |
| `STORAGE_PROVIDER` | `local` | `local` or `s3` |
| `FRONTEND_BASE_URL` | `http://localhost:3000` | where payment gateways redirect back to |

The full list of 70 or so settings is in `app/config.py`.

## Common setup problems

- **Connection refused / cannot connect to Postgres**: the database is not running, or host/port/credentials in `.env` are wrong.
- **Role lacks permission to create the database**: grant `CREATEDB` or create the database manually (`CREATE DATABASE trip_planner;`); the app then only creates tables.
- **LLM errors on a chat turn**: `GROQ_API_KEY` is blank or Groq's model catalog changed; check `LLM_MODEL`.
- **`ModuleNotFoundError`**: the virtualenv is not active or `pip install -r requirements.txt` was not run.
- **Windows event-loop error**: use `--reload` or `--loop app.loop_factory:loop_factory` as above.
- **Browser calls fail with a CORS error**: the frontend origin is missing from `CORS_ALLOW_ORIGINS`.

More in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
