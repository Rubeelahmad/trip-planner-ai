# Plan To Travel — Agentic Trip Planner

A production-style, multi-agent AI trip planner:

- **LangGraph** drives a **supervisor** that routes work between four
  specialist agents (**weather**, **flights**, **hotels**, **itinerary**)
  based on a real routing decision from an LLM, not a hardcoded pipeline.
- **LangChain** wraps the travel tools (flight/hotel search, weather,
  geocoding) as agent-callable tools with bounded, safe tool-calling loops.
- **Guardrails** run on both the way in (jailbreak/prompt-injection
  heuristics, off-topic filtering, PII redaction, length limits) and the
  way out (structural checks + best-effort hallucination/grounding checks
  on prices, with bounded auto-retry).
- **Human-in-the-loop**, via LangGraph `interrupt()`: the graph pauses to
  ask for missing trip details, again to let the traveler pick a specific
  flight and a specific hotel from a ranked shortlist (cheapest/fastest/
  top-rated) before drafting, and again to get explicit approval on the
  drafted itinerary (or take revision feedback) before finishing.
- **Thread-scoped sessions**: every conversation has a `thread_id`. All
  graph state (including *mid-interrupt* state) is checkpointed to
  **PostgreSQL**, so a conversation — and any pending question — survives
  a page reload or a backend restart.
- **Free LLM by default**: [Groq](https://console.groq.com/keys) running
  Llama 3.3 70B. Swap to OpenAI with one env var.
- A **chat UI** (Next.js) where you can just type *"Plan for me a trip for
  7 days to Japan"* and watch the supervisor route through agents live.

**Documentation:** start at [docs/INDEX.md](docs/INDEX.md) (quick start, architecture,
API, security, deployment). AI coding assistants: read [AGENTS.md](AGENTS.md).

A legacy single-shot planner (`/plan-trip`) from an earlier iteration is
kept for backward compatibility and as MCP tools — see
[Legacy endpoint](#legacy-single-shot-endpoint) below.

## Architecture

```
                        ┌─────────────────┐
   user message  ─────▶ │  input guardrail │  (jailbreak / off-topic / PII)
                        └────────┬─────────┘
                                 ▼
                        ┌─────────────────┐
                        │ extract_details  │  LLM → structured TripDetails
                        └────────┬─────────┘
                        missing? │  │ complete
                    ┌────────────┘  └────────────┐
                    ▼                             ▼
             ┌─────────────┐              ┌───────────────┐
             │   clarify   │◀── resume ──▶ │   supervisor  │◀─────────┐
             │ (interrupt) │               └───────┬───────┘          │
             └─────────────┘             picks one of:                │
                                    ┌────────┬────────┬─────────┐      │
                                    ▼        ▼        ▼         ▼      │
                              weather_a  flights_a hotels_a  itinerary_a
                                    │        │        │         │      │
                                    │        ▼        ▼         │      │
                                    │  select_flight select_hotel      │
                                    │  (interrupt if │(interrupt if    │
                                    │   >1 option)   │ >1 option)      │
                                    │        │        │         │      │
                                    └────────┴────────┴─────────┘      │
                                              back to supervisor ──────┘
                                                       │  (all gathered)
                                                       ▼
                                              ┌──────────────────┐
                                              │ output guardrail  │──▶ retry (bounded)
                                              └────────┬───────────┘
                                                        ▼
                                              ┌──────────────────┐
                                       ┌─────▶│     approval      │
                                       │      │   (interrupt)     │
                                  revise      └────────┬───────────┘
                                       │           approve │
                                       └───────────────    ▼
                                                          END
```

Every node reads/writes one shared `AgentState` (`app/agents/state.py`).
Routing uses LangGraph's `Command(goto=..., update=...)` pattern — the
supervisor's choice is a real structured-output LLM call
(`app/agents/supervisor.py`), hardened with a deterministic guard so it can
never re-select an already-completed worker, plus a hop-limit safety net
so the graph always converges even if the model misbehaves.

## Project layout

```
app/
  main.py                 FastAPI app: lifespan (DB pool + graph), routers, legacy endpoints
  config.py                Settings (env-driven)
  llm.py                    Chat-model factory (Groq / OpenAI)
  schemas.py                 Pydantic request/response models
  agents/
    state.py                  AgentState, TripDetails
    tools.py                   LangChain tool wrappers around app/tools/*
    dates.py                    Fills in concrete dates when only a duration is given
    extractor.py                 NL → structured TripDetails
    clarify.py                    Human-in-the-loop: ask for missing info
    supervisor.py                  Routing agent + safety guards
    workers.py                      weather_agent / flights_agent / hotels_agent
    selection.py                     Human-in-the-loop: pick a flight / a hotel from a ranked shortlist
    itinerary.py                     Synthesizes the day-by-day draft
    guardrail_node.py                 Output guardrail + bounded retry
    approval.py                        Human-in-the-loop: approve / revise
    graph.py                            Builds + compiles the StateGraph, owns the Postgres checkpointer
    runner.py                            HTTP-facing orchestration: guardrails, persistence, streaming
  guardrails/                Input/output guardrail logic (deterministic + LLM-assisted)
  db/                        asyncpg pool, schema.sql, repository (threads/messages/trip_searches/leads)
  routers/chat.py            /api/threads, /api/threads/{id}/turn(/stream), /api/leads
  platform/                  B2B layer: security (scrypt/JWT), deps (auth + tenancy), repo, analytics,
                             seed (plans + super admin), schemas, routers/{auth,agency,admin,public}.py
  tools/                     Free travel-API clients (Duffel, Open-Meteo, Nominatim, FX)
  agent.py                   Legacy single-shot planner (kept for /plan-trip + MCP)
frontend/                  Next.js: traveller portal (chat, flights, hotels, packages), agency + admin
                             dashboards, B2B landing/auth pages, public/embed.js website launcher
tests/                      pytest suite — graph routing + guardrails, fully offline (fake LLM)
```

## Setup

### 1. Backend

```bash
python -m venv venv
./venv/Scripts/activate        # Windows
pip install -r requirements.txt
copy .env.example .env
```

### 2. PostgreSQL

Used for two things: the **LangGraph checkpointer** (per-`thread_id`
conversation + interrupt state) and the app's own **thread / message /
trip-search history** tables.

Create a dedicated role (don't use the `postgres` superuser for the app):

```sql
CREATE ROLE trip_planner_app WITH LOGIN PASSWORD 'change-me';
ALTER ROLE trip_planner_app CREATEDB;
```

`CREATEDB` lets the app auto-create the `trip_planner` database itself on
first startup if it doesn't exist yet. Then set in `.env`:

```
POSTGRES_USER=trip_planner_app
POSTGRES_PASSWORD=change-me
POSTGRES_DB=trip_planner
```

(Or set `DATABASE_URL` directly, e.g. for a managed/cloud Postgres —
it takes precedence over the discrete `POSTGRES_*` vars.)

### 3. LLM key (free)

Get a free key at **https://console.groq.com/keys** and set
`GROQ_API_KEY` in `.env`. That's it — `LLM_PROVIDER=groq` and
`openai/gpt-oss-120b` (an open-weight 120B model, hosted on Groq's fast
inference infrastructure) are the defaults. Groq's free-tier model lineup
changes over time — if `LLM_MODEL` ever 404s, check
`GET https://api.groq.com/openai/v1/models` with your key and pick a
current one with `"tools"` support. To use OpenAI instead, set
`LLM_PROVIDER=openai` and `OPENAI_API_KEY`.

### 4. (Optional) live flight/hotel data

Leave `DUFFEL_API_KEY` blank for illustrative mock data, or get a free,
permanent test-mode key (no credit card, no time limit) at
https://app.duffel.com/join. Replaces Amadeus's Self-Service sandbox,
decommissioned 2026-07-17.

### 5. (Optional) Redis cache

Leave `REDIS_URL` blank and everything works exactly as before, just
without the read-through cache in front of a handful of hot, rarely-
changing lookups (agency rows, WhatsApp channel credentials, the public
package listing — see `app/platform/cache.py`). To enable it locally:

```bash
docker run -d -p 6379:6379 redis:7-alpine
```

then set `REDIS_URL=redis://localhost:6379/0` in `.env`.

### 6. Frontend

```bash
cd frontend
npm install
```

`frontend/.env.local` already points `NEXT_PUBLIC_API_URL` at
`http://127.0.0.1:8000` — change it if your backend runs elsewhere.

## Run

```bash
uvicorn app.main:app --reload
```

> **Windows note:** psycopg's async mode (used by the LangGraph Postgres
> checkpointer) needs a `SelectorEventLoop`, not Windows' default
> `ProactorEventLoop`. `--reload` already runs the server in a subprocess
> that picks the compatible loop automatically, so the command above just
> works. If you ever run **without** `--reload` on Windows (e.g. testing a
> production-style start), add `--loop app.loop_factory:loop_factory`.

```bash
cd frontend && npm run dev
```

- Chat UI: http://localhost:3000 — try *"Plan for me a trip for 7 days to
  Japan"*. Flights / Hotels / Packages tabs: `/flights`, `/hotels`, `/packages`.
- For agencies (landing + pricing): http://localhost:3000/for-agencies —
  sign up at `/signup`, sign in at `/login` (the super admin signs in with
  `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` from `.env` and lands on `/admin`).
- Quick single-shot form (legacy): http://localhost:3000/quick
- API docs: http://127.0.0.1:8000/docs
- MCP endpoint: http://127.0.0.1:8000/mcp

## Chat API

Sessions are scoped by `thread_id` (a Postgres UUID). Every thread belongs
to one browser (`X-Visitor-Id`, an opaque 8–64 char `[A-Za-z0-9_-]` id the
frontend generates and keeps in `localStorage`) and one tenant (the
optional `X-Agency-Key` of the agency whose widget it runs on — omit it for
the platform's own site). A thread is only reachable with the same pair of
headers it was created with. Create one, then send turns:

```bash
H='-H X-Visitor-Id:my-test-visitor-01'   # add -H X-Agency-Key:pk_... for an agency widget

curl -X POST $H http://127.0.0.1:8000/api/threads
# => {"id": "...", "title": "New trip", ...}

curl -X POST $H http://127.0.0.1:8000/api/threads/<id>/turn \
  -H "Content-Type: application/json" \
  -d '{"message": "Plan for me a trip for 7 days to Japan"}'
```

(Send the same headers on every call below.)

If the response has `"status": "interrupted"`, the graph is paused
waiting on you — reply with the *same* `thread_id`:

```bash
# interrupt.type == "clarification"
curl -X POST http://127.0.0.1:8000/api/threads/<id>/turn \
  -d '{"resume": {"answer": "Tokyo, starting Oct 10 for a week"}}'

# interrupt.type == "flight_selection" / "hotel_selection"
# option_id is one of interrupt.options[].option_id; label is optional,
# just used for the displayed chat text.
curl -X POST http://127.0.0.1:8000/api/threads/<id>/turn \
  -d '{"resume": {"option_id": "0", "label": "USD 249.00 (Cheapest)"}}'

# interrupt.type == "approval"
curl -X POST http://127.0.0.1:8000/api/threads/<id>/turn \
  -d '{"resume": {"decision": "approve"}}'
# or: {"resume": {"decision": "revise", "feedback": "make it cheaper"}}
```

`POST /api/threads/{id}/turn/stream` takes the same body and streams
newline-delimited JSON progress events (`{"type":"step","node":"..."}`)
followed by one `{"type":"final", ...}` — this is what the chat UI uses to
show which agent is working live.

`GET /api/threads/{id}/searches` returns everything persisted for that
thread: the raw query, extracted trip params, each tool's raw result, the
final itinerary, and guardrail notes.

`DELETE /api/threads/{id}` deletes a thread (and, via cascade, its messages
and trip searches, plus its LangGraph checkpoint state) — this is what the
sidebar's trash icon calls.

## B2B platform (travel agencies)

Plan To Travel is sold to travel agencies and companies. Each agency embeds
the traveller-facing portal on its own website, and gets a dashboard showing
every visitor, search, generated plan, PDF download and lead, all billed
against a credit balance. A platform super admin runs the business.

**Who uses what**

| Surface | URL | Who |
|---|---|---|
| Portal tabs — Plan with AI, Flights, Hotels, Packages | `/`, `/flights`, `/hotels`, `/packages` (`?agency=pk_…` for an agency's branded version) | Travellers |
| B2B landing + pricing | `/for-agencies` | Prospective agencies |
| Sign up / sign in | `/signup`, `/login` | Agency staff, super admin |
| Agency dashboard | `/agency` (Overview, Visitors, Leads, Packages, Billing & credits, Embed & branding, Team) | `agency_admin` (full), `agency_agent` (read-only on packages/billing/settings/team) |
| Super-admin dashboard | `/admin` (Overview, Agencies, Package requests, Sales & invoices, Plans & pricing) | `super_admin` |

**Lifecycle**

1. An agency signs up at `/signup` → status `pending` (it can already set up
   branding, packages and team). A super admin approves it → `active`, and
   `TRIAL_CREDITS` are granted exactly once.
2. The agency embeds its planner from *Embed & branding*: a one-line
   floating launcher (`<script src="…/embed.js" data-agency="pk_…" async>`,
   see `frontend/public/embed.js`), an `<iframe>`, or plain links. The
   `pk_…` key is publishable (like a Stripe publishable key) — it only
   identifies the tenant; abuse is bounded by the agency's credits. It can be
   rotated at any time.
3. Travellers use the portal in the agency's brand colour/logo. Each browser
   gets an anonymous visitor id; sessions, AI searches, generated plans,
   PDF downloads, flight/hotel searches and package enquiries are recorded
   as `activity_events` for that agency. Downloading a plan requires
   name/email/phone, which creates (or updates, matched by email/phone
   *within that agency*) a lead.
4. Credits: `CREDIT_COST_TRIP_SEARCH` per new AI trip message (blocked with
   a friendly "please contact us" reply when the balance can't cover it,
   refunded automatically if the run fails) and `CREDIT_COST_PLAN_DOWNLOAD`
   per plan downloaded (once per plan; re-downloads are free). Flight and
   hotel tab searches are free by default (`CREDIT_COST_FLIGHT_SEARCH` /
   `CREDIT_COST_HOTEL_SEARCH`). Every change goes through an append-only
   ledger (`credit_transactions`) in the same transaction as the balance
   update.
5. Pricing plans are `monthly`, `annual` or one-time `credits` packs
   (defaults seeded on first start; editable in *Plans & pricing*). An agency
   admin picks a plan → a pending invoice. With `STRIPE_SECRET_KEY` +
   `STRIPE_WEBHOOK_SECRET` set, choosing a plan redirects to a Stripe
   Checkout Session instead, and the invoice is marked paid (credits
   granted, plan/period updated) automatically via webhook, idempotently —
   see `app/platform/stripe_gateway.py`. Without Stripe configured, the
   original flow is unchanged: the super admin marks the invoice paid once
   money arrives.
6. Package promotion: agencies submit packages (with AI-drafted copy and
   up to 10 uploaded photos — see below); the super admin approves them
   with an optional promotion window (`starts_at`/`ends_at`), rejects them
   with a note, or removes them. "Live / scheduled / expired" is derived at
   read time, so a package drops off the marketplace the moment its window
   ends — no background job. Editing an approved package sends it back to
   review. The public listing is ordered by a popularity score (views +
   enquiries × 5), not just newest-first.

**File storage** (package photos, generated itinerary PDFs):
`STORAGE_PROVIDER=local` (default) saves to `./uploads`, served at
`/uploads` — zero setup, fine for development. `STORAGE_PROVIDER=s3`
targets any S3-compatible bucket via one boto3 client — Cloudflare R2
(10GB free, no egress fees), Backblaze B2 (10GB free), AWS S3 (5GB
free/12mo), or DigitalOcean Spaces/MinIO. Only the resulting URL is ever
stored in Postgres. See `.env.example`'s "File storage" section for exact
setup steps (R2 walkthrough included).

**Configuration** (`.env`, see `.env.example`): `JWT_SECRET` (required in
production, ≥ 32 bytes), `JWT_TTL_HOURS`, `SUPER_ADMIN_EMAIL` +
`SUPER_ADMIN_PASSWORD` (bootstraps the first super admin on startup if that
email doesn't exist yet), the `CREDIT_COST_*` values and `TRIAL_CREDITS`,
the `STRIPE_*` / `FRONTEND_BASE_URL` and `STORAGE_*` / `S3_*` settings above
(all optional — every one defaults to the pre-Stripe/local-storage behavior).

**API** (all under `/api`, OpenAPI at `/docs`): `auth/*` (login, signup,
me), `agency/*` (bearer token, scoped to the caller's own agency from their
DB row — never from the request), `admin/*` (super admin only), and
`public/*` (unauthenticated portal endpoints; `X-Agency-Key` selects the
tenant). Code lives in `app/platform/` (security, deps, repo, analytics,
seed, schemas, routers).

**Known MVP trade-offs**: dashboard tokens live in `localStorage` (simple,
but readable by any script on the dashboard origin — move to httpOnly
cookies before handling sensitive data at scale); login/signup/search rate
limits and the per-thread locks are in-process (a multi-instance deployment
needs Redis/Postgres-backed equivalents); threads created before visitor
scoping existed have no visitor id and no longer appear in anyone's sidebar.

## Guardrails

- **Input** (`app/guardrails/input_guardrails.py`): message-length cap,
  regex-based jailbreak/prompt-injection detection, a hard-disallowed-
  content filter, PII redaction before persistence, and an LLM-assisted
  topical-relevance check (skipped for conversational follow-ups, since
  those legitimately look off-topic in isolation) — all **fail open** on
  an unexpected error so a guardrail bug never blocks a legitimate trip
  request.
- **Output** (`app/guardrails/output_guardrails.py`): structural checks
  (empty/oversized/leaked-instructions) trigger a bounded auto-retry of
  the itinerary draft; a best-effort grounding check flags (without
  blocking) prices mentioned in the draft that don't match any tool
  result, surfaced to the user as a note on the approval card.

These are implemented as small, dependency-free, fully auditable modules
rather than a heavyweight external guardrails framework — deliberately,
to keep the safety-critical path simple and fast.

## Human-in-the-loop

Four `interrupt()` points, all backed by the Postgres checkpointer so
they survive reloads/restarts:

1. **Clarify** — if the destination or dates/duration can't be extracted
   from the conversation, the graph pauses and asks. The departure city
   (`origin`) is never one of these — if it's not mentioned, it's silently
   filled in from the traveler's IP (`app/tools/ip_geolocation.py`, best-effort,
   no key needed) instead of interrupting to ask, and labeled "detected" in
   the itinerary header so it's clear it wasn't something the traveler said.
2. **Select a flight** — once `flights_agent` finds offers, up to 3 are
   shown (always including the cheapest, plus the fastest) and the graph
   waits for a pick before continuing. Skipped automatically if there's
   0 or 1 option — nothing to actually choose.
3. **Select a hotel** — same idea after `hotels_agent`, ranked by cheapest
   and top-rated (by star rating, when available).
4. **Approval** — before finishing, the drafted itinerary — grounded in
   the flight/hotel you actually picked, plus the weather data — is shown.
   "Download PDF" exports it (flights/hotels/weather/itinerary) and
   finalizes the trip; "Change / Edit" feeds your feedback back through the
   supervisor, which can re-run any agent or just rewrite the itinerary.

## Legacy single-shot endpoint

`POST /plan-trip` (+ `/tools/*`) from the original iteration still work
unchanged — a single request/response, either a bounded Claude tool-use
loop (if `ANTHROPIC_API_KEY` is set) or a deterministic fixed pipeline
(if not). Useful for MCP clients or anywhere a chat/session model is
overkill. The Next.js `/quick` route is a thin form over this endpoint.

## Tests

```bash
pip install -r requirements-dev.txt
pytest
```

The suite exercises the full graph (routing, both interrupts, the revise
loop, the supervisor's hop-limit safety net) and the guardrails, fully
offline via a fake LLM + stubbed tool calls — no API key or database
needed. `tests/test_platform.py` covers the B2B layer's auth primitives
(scrypt, JWT tampering/expiry, production secret checks), tenancy guards,
rate limiting, CSV-injection hardening, the dynamic-UPDATE column allowlist
and request validation. `tests/test_location.py` covers IP-based origin
auto-fill (via the compiled graph) and the geolocation tool itself, fully
offline via `respx`-mocked HTTP.

## Docker (optional)

`docker-compose.yml` runs Postgres + Redis + the backend + the frontend
together for a from-scratch local setup:

```bash
docker compose up --build
```

The backend image installs the full LangChain/LangGraph dependency tree,
which is a few hundred MB — the first build can take a while on a slow
connection. Set `GROQ_API_KEY` (and any other secrets) in `.env` first;
`docker-compose.yml` loads it via `env_file` and overrides the Postgres
connection to point at the `db` service.
