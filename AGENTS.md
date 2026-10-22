# AGENTS.md — instructions for AI coding assistants

Plan To Travel is an AI travel platform: travellers plan and book trips (flights, hotels, packages) through an agentic planner; travel agencies embed it on their own site and manage leads, bookings, proposals and billing in a dashboard. This file is the fast path for anyone (human or AI) changing the code. Detail lives in [docs/INDEX.md](docs/INDEX.md); the dated decision log is [HISTORY.md](HISTORY.md).

## Stack at a glance

| Layer | Technology | Where |
|---|---|---|
| API | FastAPI (async), Python | `app/` |
| Agent graph | LangGraph + LangChain, Groq / OpenAI | `app/agents/`, `app/llm.py` |
| Database | PostgreSQL (asyncpg; LangGraph checkpoints via psycopg) | `app/db/` (`schema.sql` applied idempotently at startup) |
| Cache | Redis, optional (degrades to "cache miss") | `app/platform/cache.py`, `app/tools/search_cache.py` |
| B2B layer | multi-tenant agencies, credits, billing, WhatsApp | `app/platform/` |
| Travel data | Duffel (flights, places, stays), Open-Meteo, Nominatim | `app/tools/` |
| Frontend | Next.js 16 (App Router), React 19, Tailwind 4 | `frontend/` |
| Tests | pytest (fully offline) | `tests/` |

## Commands

```bash
# backend (from the repo root, venv activated)
uvicorn app.main:app --reload --loop app.loop_factory:loop_factory   # the loop factory is REQUIRED on Windows
./venv/Scripts/python.exe -m pytest tests -q                         # all tests run offline, no API keys or DB

# frontend (from frontend/)
npm run dev
npx tsc --noEmit        # a stale .next/types/validator.ts error about a deleted page is not yours; clear .next to remove it
npx eslint src
```

Always run the backend tests after backend edits and `tsc` + `eslint` after frontend edits. Say so plainly when you could not verify something in a browser.

## Rules that prevent real bugs

**Backend**
- **Tenancy:** an agency's id is derived from its own DB row / the validated `X-Agency-Key`, never read from a request body or query. Keep every query scoped. See [docs/SECURITY.md](docs/SECURITY.md).
- **Money:** never trust a client price. Bookings are repriced server-side from the revalidated Duffel offer and the Super Admin's commission policy (`app/platform/booking_pricing.py`, `pricing.py`, `commission_policy.py`); the card is charged `customer_facing`, Duffel is paid `provider_base`. An agency can never set a commission. **Paddle is for agency software billing only, never for travel** (its policy prohibits it): traveller payments and refunds go through `app/platform/travel_payments`.
- **Outbound HTTP:** create clients with `app.tools.http.new_client(...)`, never `httpx.AsyncClient(...)` directly — building an SSL context per call blocks the event loop for ~0.5 s (this was the root cause of the 10–20 s Popular Searches load).
- **Events:** record analytics through `repo.record_event` / `record_billable_event`; they bump `popular_daily_counts` in the same transaction. Do not insert into `activity_events` directly.
- **`activity_events` has no retention policy and agency analytics needs up to 365 days — do not delete from it without asking.**
- **Schema:** edit `app/db/schema.sql` with `IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`; there is no migration framework. Keep changes backward compatible.
- **Popular Searches:** the request path must never run the live-price build (see [docs/POPULAR_SEARCHES.md](docs/POPULAR_SEARCHES.md)). Serve stored data, refresh in the background.
- **Single-process limits:** per-thread locks (`app/agents/runner.py`) and the WebSocket manager are in-process. Do not assume they work across instances.
- **Reload on Windows stalls silently.** After backend edits, confirm the server actually restarted (`backend_err.log` should show "Started server process"), or restart it. Never kill a server you did not start.

**Frontend**
- **Next.js 16 is not the Next.js in your training data.** Read the relevant guide in `frontend/node_modules/next/dist/docs/` before using framework APIs (see `frontend/AGENTS.md`).
- **i18n:** every user-visible string needs both English and Arabic keys in `frontend/src/lib/i18n/translations.ts`. Layout must work in RTL.
- **Design system:** use `HeroScene` + `SearchHero` for page heroes (one scene per tab), `font-display` for serif headlines, the `ui/` kit for controls, theme tokens from `app/globals.css` (works in light and dark). No new raw hex colours for surfaces; fixed dark-scene colours are the exception on hero sections.
- **State:** booking drafts live in `sessionStorage` (`components/portal/search/detailStorage.ts`) on purpose — passport data must not outlive the session. Dashboard tokens are in `localStorage` (known trade-off).
- **Lint rules in force:** `react-hooks/set-state-in-effect`, `react-hooks/refs`, `react/no-children-prop`. Follow the existing `queueMicrotask` idiom rather than disabling them.

## Working agreements

- Add a dated entry to [HISTORY.md](HISTORY.md) (newest first) for any meaningful change, with the reason, not just the what.
- Do not commit or push unless asked. Never commit `.env*`, logs, `uploads/`, or keys. Never skip hooks or force-push.
- Prefer editing existing files; do not add features or abstractions beyond the task. Comments only for non-obvious *why*.
- Keep docs honest: if code and docs disagree, fix the doc (or the code) in the same change. Unknowns are written as "Not found in code", not guessed.
- Known external state: Duffel Stays currently returns 403 (hotel search uses the mock fallback until access is approved); WhatsApp webhooks need a stable public domain (quick tunnels break them); live travel checkout is off (`TRAVEL_PAYMENT_PROVIDER=none`) because no payment arrangement is verified (see [docs/TRAVEL_PAYMENT_ARCHITECTURE.md](docs/TRAVEL_PAYMENT_ARCHITECTURE.md)).
