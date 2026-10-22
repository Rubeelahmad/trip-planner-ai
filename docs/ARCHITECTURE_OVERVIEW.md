# Architecture Overview

Plan To Travel is a multi-agent AI trip planner packaged as a multi-tenant B2B product. Travel agencies embed the traveler-facing planner on their own sites, and each agency gets a dashboard (visitors, leads, packages, billing, WhatsApp, proposals). A platform super admin runs the business.

Related docs: [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md), [FRONTEND_ARCHITECTURE.md](FRONTEND_ARCHITECTURE.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [AI_AGENTS.md](AI_AGENTS.md), [PLATFORM.md](PLATFORM.md), [INTEGRATIONS.md](INTEGRATIONS.md), [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md), [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md), [SECURITY.md](SECURITY.md), [DEPLOYMENT.md](DEPLOYMENT.md), [GLOSSARY.md](GLOSSARY.md).

## System diagram

```mermaid
flowchart TB
  subgraph Browser["Next.js frontend (frontend/)"]
    Portal["Traveler portal<br/>/, /flights, /hotels, /packages, /popular-searches"]
    AgencyUI["Agency dashboard<br/>/agency/*"]
    AdminUI["Super-admin dashboard<br/>/admin/*"]
    Marketing["/for-agencies, /signup, /login"]
  end

  subgraph API["FastAPI backend (app/)"]
    Chat["/api threads, turns, leads"]
    Public["/api/public (widget: search, packages, popular)"]
    Agency["/api/agency (+ WebSocket)"]
    Admin["/api/admin"]
    Hooks["Webhooks: /api/stripe, /api/paddle, /api/whatsapp"]
    Graph["LangGraph planner (app/agents)"]
    Loops["Background loops<br/>WhatsApp sweeps, Popular Searches warmers"]
  end

  PG[("PostgreSQL<br/>app tables + LangGraph checkpoints")]
  Redis[("Redis (optional)")]
  Ext["Duffel, Open-Meteo, Nominatim, ip-api.com,<br/>exchange-rate APIs, Groq / OpenAI"]
  Pay["Travel payment provider / Paddle (billing)"]
  WA["WhatsApp Cloud API"]
  Store["Local disk or S3-compatible storage"]

  Portal --> Chat
  Portal --> Public
  AgencyUI --> Agency
  AdminUI --> Admin
  Chat --> Graph
  Graph --> Ext
  Public --> Ext
  API --> PG
  API -.-> Redis
  Pay --> Hooks
  WA <--> Hooks
  API --> Store
```

The frontend calls the backend directly over HTTP from the browser (`NEXT_PUBLIC_API_URL`). The Next.js server is not a proxy for API calls (`frontend/src/lib/api.ts` builds URLs from `API_BASE_URL`). The agency dashboard also opens one WebSocket to `/api/agency/ws` for live WhatsApp updates.

## Tech stack (verified against the repo)

| Layer | Technology | Where it is pinned |
|---|---|---|
| Backend language | Python 3.12 in Docker; the local dev venv in this checkout is Python 3.14 | `Dockerfile` (`python:3.12-slim`) |
| API framework | FastAPI (>= 0.115 declared), Uvicorn | `requirements.txt` |
| Database | PostgreSQL 17 in docker-compose, `asyncpg` for app queries, `psycopg` 3 for the LangGraph checkpointer | `docker-compose.yml` (`postgres:17-alpine`) |
| Cache | Redis 7 in docker-compose (optional) | `docker-compose.yml` (`redis:7-alpine`) |
| Orchestration | LangGraph >= 1.2, LangChain >= 1.4, `langgraph-checkpoint-postgres` >= 3.1 | `requirements.txt` |
| LLM | Groq (default model `openai/gpt-oss-120b`) or OpenAI (`gpt-4o-mini`); automatic OpenAI fallback on Groq rate limits when both keys are set | `app/config.py`, `app/llm.py` |
| Payments | Agency software billing: Paddle or Stripe. Traveller bookings: a provider adapter (`none` by default, `sandbox`, `stripe`), never Paddle | `app/platform/paddle_gateway.py`, `stripe_gateway.py`, `travel_payments/` |
| Storage | Local `uploads/` or any S3-compatible bucket via boto3 | `app/platform/storage.py` |
| PDFs | `reportlab` on the backend (proposals); `jspdf` in the browser (itineraries) | `requirements.txt`, `frontend/package.json` |
| MCP | `fastapi-mcp`, mounted at `/mcp` | `app/main.py` |
| Frontend | Next.js 16.3.6, React 19.2.8, Tailwind CSS 4, TypeScript 5, Leaflet, react-markdown | `frontend/package.json` |
| Frontend runtime | Node 22 in Docker (`node:22-slim`), Next `output: "standalone"` | `frontend/Dockerfile`, `frontend/next.config.ts` |

Minimum versions in `requirements.txt` are lower bounds, not locks. There is no lock file for the backend.

## Key concepts

### LangGraph supervisor planner

`app/agents/graph.py` builds a `StateGraph(AgentState)` with these nodes: `extract_details`, `clarify`, `supervisor`, `weather_agent`, `flights_agent`, `select_flight`, `hotels_agent`, `select_hotel`, `itinerary_agent`, `output_guardrail` and `approval`. The supervisor is a structured-output LLM call guarded deterministically so it cannot re-select a finished worker, with a hop limit (`max_supervisor_hops`, default 8). Workers run bounded tool loops (`max_tool_iterations`, default 3). Details: [AI_AGENTS.md](AI_AGENTS.md).

### Human-in-the-loop interrupts

The graph pauses with LangGraph `interrupt()` at four places: `clarify` (missing details), `select_flight`, `select_hotel` (pick from a ranked shortlist) and `approval` (approve or request changes). Graph state, including a pending interrupt, is checkpointed in PostgreSQL (`AsyncPostgresSaver`), keyed by the thread id, so a conversation survives a page reload or backend restart.

### Guardrails

- Input (`app/guardrails/input_guardrails.py`): deterministic length, jailbreak and disallowed-content checks, PII redaction, then a cheap LLM topical-relevance check that is fail-open on LLM error.
- Output (`output_guardrails.py`): structural checks (empty, oversized, leaked prompt text) trigger a bounded retry; price-grounding checks are soft flags that are logged and delivered.

### Multi-tenancy

An agency is a row in `agencies` with a publishable `public_key` (`pk_...`). Widget requests carry `X-Agency-Key` and an anonymous `X-Visitor-Id`. A thread is reachable only with the same visitor id (and agency key) it was created with. Dashboard users authenticate with a JWT and a role (`super_admin`, `agency_admin`, `agency_agent`). See [PLATFORM.md](PLATFORM.md) and [SECURITY.md](SECURITY.md).

### Credits and billing

Agencies hold a credit balance (`agencies.credits_balance`) changed only together with an append-only `credit_transactions` row. A new AI trip message costs `CREDIT_COST_TRIP_SEARCH` and a plan download costs `CREDIT_COST_PLAN_DOWNLOAD`; flight and hotel tab searches are free by default. A failed run refunds its credit (`agents/runner.py`). Agencies buy plans or credit packs, paid through Paddle or Stripe (invoice rows, webhook idempotency tables, refund requests). Real flight bookings add an agency markup and a platform fee on top of Duffel's price (`booking_pricing.py`, `booking_ledger_entries`).

### Flight and hotel pages (not LangGraph)

The portal's Flights and Hotels tabs call `/api/public` search endpoints directly. The flight flow is `/flights` to `/flights/fare-options` to `/flights/checkout` to `/flights/booking-confirmation`; hotels use `/hotels`, `/hotels/details`, `/hotels/booking-confirmation`. For flights the payment is taken first and a webhook handler then creates the real Duffel order (or a "hold" order that is paid later), tracked in `flight_order_requests`. Hotel search runs on a mock fallback while Duffel Stays access is not granted (the API returns 403 for this account). See [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md).

### Popular Searches (stale-while-revalidate)

The Popular Searches page is served from precomputed data and never builds live results inside a visitor's request:

1. Each flight search, hotel search and trip combination view increments `popular_daily_counts` in the same transaction as its `activity_events` row. Rankings are sums over a 30 day window of those small rows.
2. The page bundle (rankings plus live preview prices) is cached in process memory, in fresh Redis (`popular_previews:{agency|all}`), in a 7 day "last known good" Redis copy, and durably in `popular_snapshots`.
3. If the fresh copy is missing, the request serves the last known good one immediately and refreshes it in the background (single-flight). With nothing at all, it returns the ranking cards flagged `pending` while the real build runs, and the frontend re-checks every 3 seconds, up to 8 times.
4. Background loops rebuild bundles proactively: every 45 minutes for agencies with recent traffic, every 5 hours for all active agencies.

Details: [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md).

### WhatsApp

Each agency can connect its own WhatsApp Business number. An inbound message becomes a `threads` row (through `whatsapp_conversations`) and runs through the same LangGraph planner as the web widget, so credits, history and checkpoints work identically. An agent can take over a conversation; if a custom-proposal request goes unanswered for `WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES`, the AI sends a priced proposal itself. See [INTEGRATIONS.md](INTEGRATIONS.md).

## Request flow: one chat turn

1. Browser sends `POST /api/threads/{id}/turn` (or `/turn/stream`) with `X-Visitor-Id` and optionally `X-Agency-Key`.
2. `routers/chat.py` verifies the thread belongs to that visitor and tenant, then calls `agents/runner.py`.
3. The runner takes a per-thread lock, applies the input guardrails, charges credits for a new search, records analytics events, and invokes the compiled graph with the thread id.
4. Nodes run and are checkpointed. If a node hits `interrupt()`, the response has `status: "interrupted"` plus the interrupt payload; the next turn resumes with a `resume` body.
5. Results (tool outputs, itinerary, guardrail notes) are persisted in `trip_searches`; messages in `messages`.
6. The streaming endpoint emits newline-delimited JSON `step` events as nodes finish, then one `final` event.
7. When the traveler downloads the itinerary, the frontend captures lead details (`POST /api/leads`), and the PDF is uploaded to storage with its URL saved in `trip_searches.pdf_url`.

## Known limitations

- Dashboard tokens are kept in `localStorage` (`ptt_token`), not httpOnly cookies.
- Login rate limits, per-thread locks, the agency WebSocket fan-out and the background loops are in-process. Running more than one backend instance needs these moved to a shared store such as Redis.
- Inbound webhooks (WhatsApp, Stripe, Paddle) need a publicly reachable URL. The dev setup used a temporary tunnel, which proved fragile for the WhatsApp webhook; a real domain and server are needed for production. See [DEPLOYMENT.md](DEPLOYMENT.md).
- Duffel Stays (hotels) returns 403 for the current account, so hotel results use the mock fallback until access is granted. No code change is needed when it is.
- `activity_events` has no retention policy.
- The frontend has no automated tests; the backend has a pytest suite in `tests/` (see [TESTING.md](TESTING.md)).
- The price-alert table stores subscribers only; no job sends the "price dropped" email.

## Observability

Python `logging` at INFO with the format set in `app/main.py`, and Uvicorn's own logs. There is no metrics, tracing or error-tracking integration in the code (Not found in code).
