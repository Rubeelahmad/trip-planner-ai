# Architecture Decision Records

Short records of decisions that shaped the codebase, with the reason and the trade-off. Newest first. The full dated narrative is in [HISTORY.md](../HISTORY.md); this file is the index of *why*.

Format: **Decision** — **Context** — **Consequences**. Status is "Accepted" unless noted.

---

## ADR-012 · Precomputed popularity counters, not live aggregation
**Decision.** Popular Searches reads `popular_daily_counts` (one row per day, event type, scope and route/city), bumped in the same transaction that records each search event. A durable `popular_snapshots` row keeps the last built bundle.
**Context.** The page ranked searches by `GROUP BY` over raw `activity_events`, which grows without bound. Verified on the dev database: 1,197 events collapse to 121 counter rows with identical rankings and ~1 ms reads.
**Consequences.** Cost no longer grows with total searches; counters can be rebuilt (truncate + restart) because raw events remain the source of truth. Cost: a second write on every search event and a backfill at first start. See [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md).

## ADR-011 · Requests never build the Popular Searches bundle (stale-while-revalidate)
**Decision.** The request path serves memory → fresh Redis → stale Redis → DB snapshot → rollups-only cards flagged `pending`; anything not fresh triggers one single-flight background refresh.
**Context.** A cache miss used to run ~20 live Duffel/Stays searches inside the visitor's own request (12–14 s) and every section arrived at once.
**Consequences.** Cold start from an empty cache: first response ≈ 0.6 s, prices ≈ 3 s later. Prices on a stale bundle can lag by one refresh. The page polls while `pending`.

## ADR-010 · One shared SSL context for outbound HTTP
**Decision.** All outbound clients come from `app/tools/http.py` (`new_client`), which builds the SSL context once at startup.
**Context.** Profiling showed each `httpx.AsyncClient()` spent ~0.5 s of CPU loading the CA bundle on the event loop; a 28-call build blocked the whole server for ~14 s.
**Consequences.** Full cold build 16.2 s → 4.6 s; worst event-loop stall 3.1 s → 0.4 s; test suite 26 s → 11 s. Rule: never construct `httpx.AsyncClient` directly.

## ADR-009 · Stops preference is sent to Duffel; results always keep nonstop flights
**Decision.** The search form's stops control maps to Duffel `max_connections` (0/1/2; default 1). `_select_results` reserves up to half the list for the cheapest nonstop flights and sorts by price. The response carries `total_found` / `nonstop_found`.
**Context.** Measured against Duffel's sandbox: omitting the field equals `max_connections=1`; `0` returns only nonstop. The old code kept the first 10 offers Duffel returned (unsorted), which could drop the cheapest fares and the few nonstop flights.
**Consequences.** Stops is part of the search cache key. The sandbox only has 0–1 stop itineraries, so "up to 2 stops" matters on live inventory.

## ADR-008 · Server-side pricing for real bookings
**Decision.** The charge is `customer_facing = provider_base + agency_markup`; Duffel is paid `provider_base`; the platform fee is a share of the markup, never added on top. The browser never supplies a trusted total; every booking is revalidated against Duffel first.
**Context / consequences.** See [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md) and `app/platform/booking_pricing.py`. Extra baggage is folded into `provider_base` before markup.

## ADR-007 · Traveller drafts live in sessionStorage
**Decision.** Passenger details and counts are persisted per tab session (`detailStorage.ts`), not localStorage.
**Context.** Passport numbers and dates of birth must not outlive the search they were entered for; losing typed data on navigation was a real bug, fixed by carrying counts with the draft.
**Consequences.** Drafts survive refresh and back/forward but not a closed tab. Dashboard JWTs remain in localStorage (known trade-off; see [SECURITY.md](SECURITY.md)).

## ADR-006 · Hero artwork is drawn in code, one scene per tab
**Decision.** `HeroScene` renders layered SVG scenery (sunset, night, city, dawn, ocean, flight) instead of photos; a shared `SearchHero` gives every tab the same structure.
**Context.** No licensed photography available; SVG keeps the bundle small, themes cleanly and avoids image loading. Swap `HeroScene`'s output for `next/image` when real photos exist.
**Consequences.** Scenes are decorative only (`aria-hidden`). See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).

## ADR-005 · Placeholder testimonials and partner logos removed from the landing page
**Decision.** The "Sample quote" testimonials and "Partner One…" strip are not rendered; the components remain for when real content exists.
**Context.** Fabricated social proof undermines trust and a premium brand.

## ADR-004 · Redis is optional and fails soft
**Decision.** `app/platform/cache.py` never raises: no Redis, a down Redis or a bad value all behave as a cache miss; locks degrade to "acquired".
**Consequences.** Local development needs no Redis. Cross-process coordination (build locks, warm locks) only works when Redis is configured.

## ADR-003 · Human approval at every consequential step; guardrails fail open
**Decision.** The planner interrupts to clarify, to choose a flight, to choose a hotel and to approve the itinerary. Input/output guardrails are small auditable modules that fail open on unexpected errors.
**Context.** A guardrail bug must never block a legitimate trip request; the traveller, not the model, finalises choices. See [AI_AGENTS.md](AI_AGENTS.md).

## ADR-002 · Idempotent `schema.sql`, no migration framework
**Decision.** `app/db/schema.sql` uses `CREATE … IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` and is applied on every start (`app/db/pool.py`).
**Consequences.** Simple and safe for additive changes; destructive or data-rewriting changes need a manual, reviewed step. Keep changes backward compatible.

## ADR-001 · Duffel replaces Amadeus
**Decision.** Flights, places and stays go through Duffel (test-mode keys are free and permanent).
**Context.** Amadeus Self-Service was decommissioned 2026-07-17 (see `README.md`). Duffel Stays currently returns 403, so hotel search uses a mock fallback until access is approved.
