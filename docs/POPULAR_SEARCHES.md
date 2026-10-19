# Popular Searches

The "what other travelers are searching for" page: top flight routes, hotel cities and flight+hotel trips, each with one live representative price. This describes the subsystem as it exists in the code now. Measured numbers are quoted from [HISTORY.md](../HISTORY.md) (entries 2026-10-19 cont. 5 and cont. 6, and 2026-10-13); they are not re-measured here.

Sources: [app/platform/routers/public.py](../app/platform/routers/public.py), [app/platform/repo.py](../app/platform/repo.py), [app/db/schema.sql](../app/db/schema.sql), [app/main.py](../app/main.py), [app/tools/http.py](../app/tools/http.py), [frontend/src/app/(planner)/popular-searches/page.tsx](../frontend/src/app/(planner)/popular-searches/page.tsx), [frontend/src/components/portal/LazyMount.tsx](../frontend/src/components/portal/LazyMount.tsx).

## 1. Data flow at a glance

```
search request ──record_event / record_billable_event──┐   (one DB transaction)
                                                       ├─ INSERT activity_events
                                                       └─ UPSERT popular_daily_counts (scope 0 and scope = agency)

background loops ──_warm_popular_previews──> rollups (30 days of counters) + ~20 live Duffel/Stays previews
        └─ store: Redis fresh (6 h) + Redis stale (7 d) + popular_snapshots row + process memory

GET /api/public/popular-searches ──> memory → fresh Redis → stale Redis → DB snapshot → rollups-only (`pending`)
        (never runs the live fan-out)
```

## 2. Counters: `popular_daily_counts`

Schema (`schema.sql`):

| Column | Meaning |
|---|---|
| `day` DATE | UTC date (`(now() AT TIME ZONE 'UTC')::date`) |
| `kind` TEXT | `flight_search`, `hotel_search` or `trip_combo_viewed` |
| `scope_agency_id` BIGINT | `0` = whole platform (marketplace/direct site); otherwise one agency |
| `key_a` | origin (flights, trips) or city (hotels) |
| `key_b` | destination, `''` for hotels |
| `search_count` BIGINT | CHECK `>= 0` |

Primary key `(day, kind, scope_agency_id, key_a, key_b)`; index `idx_popular_counts_lookup (kind, scope_agency_id, day DESC)`.

**Bumping** (`repo._bump_popular_counts`, called from `record_event` and `record_billable_event` inside the same transaction as the `activity_events` insert, so a counter cannot drift from its event). `_popular_key` decides what counts:

| Event | Key | Not counted when |
|---|---|---|
| `flight_search`, `trip_combo_viewed` | `(origin, destination)` | either is missing, empty or not a string |
| `hotel_search` | `(city, "")` | `city` missing, empty or not a string |
| anything else | none | always |

Each counted event does `INSERT ... ON CONFLICT DO UPDATE SET search_count = search_count + 1` once for scope 0, and once more for the agency when `agency_id` is set. Who emits the events: `/flights/search` and `/hotels/search` (billable event, only when results exist), and `POST /api/public/trip-combo-viewed` (free, rate-limited to 30 per IP per 10 minutes, fired by `TripComboCard` when a real flight search finds a matching hotel).

The preview searches the page itself runs do not record events, deliberately, so the page cannot seed its own "popular trips" (comment in `repo.get_popular_trip_destinations`).

**Backfill** (`repo.backfill_popular_counts`, called in `app.main.lifespan` right after the DB pool starts and before the cache starts): runs only when the table is completely empty, under `pg_advisory_xact_lock(hashtext('popular_daily_counts_backfill'))` so two starting instances cannot both seed it. It aggregates `activity_events` for the three kinds, once for scope 0 (every event) and once per agency. Failures are logged and never block startup.

**Reads** (`get_popular_flight_routes`, `get_popular_hotel_cities`, `get_popular_trip_destinations`): sum the last 30 days (`day > today - 30`) for the scope, order by `searches DESC, max(day) DESC`, limit 6. `trending` is true when the last 7 days have at least 3 searches and exceed 1.5 times the 7 days before (`_mark_trending`, day granularity). Results are cached in Redis for 15 minutes under `popular:{flights|hotels|trips}:{agency id or all}:{limit}`. If an agency/scope has no rows at all, curated fallback rows are used (DXB routes, six well-known cities; `searches: 0`); as soon as there is one real row, the fallback is dropped entirely. Price trend per row (`price_change_pct`) comes from `repo.get_price_trend`, backed by a Redis price-history list (one cheapest price per day, max 60 samples, 60-day TTL), written by the live flight/hotel search routes.

HISTORY.md (cont. 6) verification on the dev DB: 1,197 events became 121 rows, rankings were identical to the old raw-event query for every scope, and a read costs about 1 ms.

### Rebuilding the counters

Raw `activity_events` remain the source of truth. After suspected drift:

```sql
TRUNCATE popular_daily_counts;
```

then restart the backend. The startup backfill sees an empty table and reseeds it from events (per the `backfill_popular_counts` docstring). Note: the backfill's SQL excludes events whose key is empty, same as the live bump, and it only runs on a fully empty table. Clearing the Redis rollup keys (`popular:*`) as well makes the page pick up the new numbers sooner; their TTL is 15 minutes anyway.

## 3. Durable last-good: `popular_snapshots`

`cache_key TEXT PRIMARY KEY`, `payload JSONB`, `generated_at`. One row per cache key (`popular_previews:<agency id|all>`), overwritten by `repo.save_popular_snapshot` on every successful build (`_store_popular_bundle`; a failure to save is logged and ignored). It is read by `repo.load_popular_snapshot` only when Redis has nothing (flush or restart). HISTORY.md: with Redis flushed and the process restarted, the first response took 0.26 s with all prices, marked `stale`.

## 4. Request path (stale-while-revalidate)

`GET /api/public/popular-searches` (`public.popular_searches`) calls `require_feature(ctx, "popular_searches")`, then `_popular_bundle_for_request(agency_id)`, which does bounded work only:

| Order | Source | Returns | Notes |
|---|---|---|---|
| 1 | Process memory `_popular_memory[key]` if not expired | fresh | A bundle stored by this process is remembered for its full TTL; a Redis hit is remembered for 60 s |
| 2 | Redis key `popular_previews:<id\|all>` | fresh | TTL 6 h (`_POPULAR_PREVIEW_TTL_SECONDS`), or 2 min if no preview in the bundle resolved (`_popular_preview_ttl`) so an outage is not locked in |
| not fresh | `_schedule_popular_refresh(agency_id)` | n/a | Starts one background task per key (guarded by `_popular_refreshing`); concurrent requests do not start more |
| 3 | Expired memory copy, else Redis `...:stale` | `{**bundle, "stale": True}` | stale key TTL 7 days (`_POPULAR_STALE_TTL_SECONDS`) |
| 4 | `popular_snapshots` row | `{**bundle, "stale": True}` | Redis flushed/restarted |
| 5 | `_build_popular_rollups_only` | cards with `cheapest: None` / `combo: None`, `pending: true` | only the cheap rollups; first deploy, brand-new agency |

Response headers: fresh gets `Cache-Control: public, max-age=60`; stale gets `public, max-age=10`; `pending` gets `no-store`; always `Vary: X-Agency-Key`. A stored bundle is stamped with `generated_at` and `pending: false`.

Why requests never build: the full build is about 20 live Duffel/Stays searches (12-14 s measured, HISTORY.md), and it used to run inside whichever request found the cache empty, so that visitor waited 10-20 s with every section arriving at once.

Tests ([tests/test_popular_swr.py](../tests/test_popular_swr.py), fully offline, Redis and builders stubbed, build slept 2 s): nothing built serves instant `pending` cards and builds once in the background; a stale bundle is served immediately while refreshing; 25 concurrent requests trigger exactly one build; a fresh bundle triggers no refresh.

## 5. Building the bundle: the preview fan-out

`_build_popular_previews(agency_id)`:

1. `_popular_rollups` runs the three rollups plus the per-row price trends (no live calls).
2. Collects unique keys: flight keys = popular flights union popular trips (origin, destination); hotel keys = popular hotel cities union trip destinations. A route or city appearing in several lists is searched once (`_gather_dict`).
3. Fans out: `_preview_flight` (1 adult, depart today+14, return today+21, `max_results=10`) and `_preview_hotel` (2 adults, check-in today+14, 4 nights, `max_results=10`), each wrapped in `asyncio.wait_for(..., 12 s)` (`_PREVIEW_FETCH_TIMEOUT_SECONDS`). Any exception or timeout makes that one card price-less, never the whole bundle. Each preview is the cheapest option of the sorted results.
4. Trips get a `combo` (flight + hotel, total price) only if both previews resolved.

With six rows per list this is up to about 24 searches (HISTORY.md says up to ~24, measured at about 20 on the dev data). They go through the ordinary cached `search_flights` / `search_hotels`, so a hit on the normal search caches is reused and the single-flight lock applies ([search_cache.py](../app/tools/search_cache.py)). Separately, `resolve_place()` results are cached in Redis for 7 days (HISTORY.md, 2026-10-13), which roughly halved concurrent hotel-search time and took a cold build from 0 of 6 to 6 of 6 hotels resolving.

### Background warming

| Loop | Interval | Targets | Started in |
|---|---|---|---|
| `popular_previews_warm_loop` (hot) | 45 min (`_POPULAR_WARM_INTERVAL_SECONDS`) | the platform-wide `None` bundle plus agencies with `flight_search`/`hotel_search`/`trip_combo_viewed` events in the last 24 h (`list_agencies_with_recent_search_activity`) | `app.main.lifespan` |
| `popular_previews_cold_sweep_loop` (floor) | 5 h (`_POPULAR_COLD_SWEEP_INTERVAL_SECONDS`) | `None` plus every agency with `status = 'active'` (`list_active_agency_ids`), no traffic filter | `app.main.lifespan` |

Both call `_warm_many`: concurrency capped at 3 agencies at once (`_POPULAR_WARM_CONCURRENCY`), one agency's failure never stops the rest, and a failed pass is logged without killing the loop. `_warm_popular_previews` takes a Redis lock `warm-lock:popular_previews:<id|all>` (TTL 120 s) so only one backend instance rebuilds a given key per cycle, then builds and calls `_store_popular_bundle`. The 6 h bundle TTL is matched to the 5 h cold sweep so a quiet agency's bundle is refreshed before it would expire (comments in `public.py`).

## 6. The shared SSL context fix ([app/tools/http.py](../app/tools/http.py))

`httpx.AsyncClient(...)` built a fresh SSL context per client, loading the CA bundle: about 0.5 s of CPU on the event loop each time (module docstring, HISTORY.md). A build made about 28 such calls, stalling the whole server for roughly 14 s in total, so unrelated requests waited too. `http.py` builds `ssl.create_default_context(cafile=certifi.where())` once at import and `new_client()` passes it as `verify=`; each call still gets its own short-lived client. All 19 call sites in `app/` use `new_client()` (a grep finds 19 uses and no other `httpx.AsyncClient(` outside `http.py`).

## 7. Frontend

- [popular-searches/page.tsx](../frontend/src/app/(planner)/popular-searches/page.tsx) fetches `publicApi.popularSearches()` once through `useApi` and passes the data to every section (earlier versions made four requests and ran separate live hotel searches).
- While `data.pending` is true it calls `reload()` every 3 s, up to 8 times (a `useRef` counter), and shows "Fetching live prices...". If the request errors, rows degrade to empty instead of staying in loading state. A `stale` bundle is simply rendered; the page does not poll for it (not found in the page code).
- [LazyMount](../frontend/src/components/portal/LazyMount.tsx): renders children only near the viewport (`rootMargin` `500px 0px`), holds the height with a skeleton. `once={false}` also unmounts when far away and keeps the last measured height. Used for the hotels carousel (`minHeight` 330, `once={false}`), the trips carousel (340, `once={false}`) and the destinations map (420, mounted once). The flights carousel is not lazy-mounted.
- Sections: `PopularFlightsCarousel`, `PopularHotelsCarousel`, `PopularTripsCarousel`, `PopularDestinationsMapSection` in `components/portal/PopularSearchCarousels`. Wrapped in `RequireFeature feature="popular_searches"`, mirroring the server check.
- Clicking a flight or hotel card deep-links into `/flights` or `/hotels` with the search pre-applied and auto-run (see [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md)); a trip card hands off to the AI planner (page docstring).
- "Notify me if cheaper": `POST /api/public/price-alerts` stores a `price_alerts` row and emails a confirmation; detecting a price drop and sending a follow-up is not built (`schema.sql` and the route docstring).

## 8. Numbers recorded in HISTORY.md

All attributed to [HISTORY.md](../HISTORY.md):

| Measurement | Before | After | Entry |
|---|---|---|---|
| Full cold bundle build | 16.2 s | 4.6 s | 2026-10-19 cont. 5 (shared SSL context) |
| Worst event-loop stall | 3.1 s | 0.4 s | same |
| Test suite | 26 s | 11 s | same |
| Cold start from empty Redis | 10-20 s for the unlucky visitor | first response 0.6 s, prices in about 3 s, then 6-10 ms | same (stale-while-revalidate) |
| Redis flushed plus restart | empty page | first response 0.26 s with all prices, marked `stale` | 2026-10-19 cont. 6 |
| Rollup query | `GROUP BY` over raw `activity_events` | about 1 ms per read from counters (1,197 events became 121 rows) | cont. 6 |
| Context numbers | warm endpoint about 8 ms; rollups over `activity_events` about 0.2 s; full build 12-14 s for about 20 searches; about 28 clients at 0.5 s each blocking about 14 s | n/a | cont. 5 diagnosis |
| Earlier page load | 6-10 s with hotels often missing | `resolve_place` cached 7 d; hot and cold warm loops; bundle TTL 1 h to 6 h; preview timeout 15 s to 8 s to 12 s; cold build 0/6 to 6/6 hotels | 2026-10-13 |

HISTORY.md also records what was deliberately not built: durable lifetime-count or outbox tables ("revisit when `activity_events` grows into the millions", cont. 5; the counter table in cont. 6 later covered the 30-day rollup).

## 9. Tests

- [tests/test_popular_swr.py](../tests/test_popular_swr.py): the four request-path behaviours above.
- [tests/test_popular_counts.py](../tests/test_popular_counts.py): pure-logic only: `_popular_key` for each event type and for missing or wrong-typed fields, every ranked event type is handled, and `_mark_trending` (needs both the floor and a real jump). The SQL side (`_bump_popular_counts`, `backfill_popular_counts`, the rollup queries) is not covered by tests in the repo (the test file's docstring says it is checked against a real database separately; no such test exists under `tests/`): Not found in code.
- Tests for the warm loops, locks and the snapshot read/write: Not found in code.

## 10. Operational notes

- A backend restart is required to activate changes (creates tables and runs the backfill); HISTORY.md also warns that a no-reload dev server keeps old code.
- Single-process state: `_popular_memory`, `_popular_refreshing` and the refresh task set are per process. Cross-instance coordination is via Redis (warm lock, search build lock) and the snapshot table; with Redis disabled, [cache.py](../app/platform/cache.py) degrades every call to a miss, so each process relies on memory plus the snapshot row and the warm lock always succeeds.
- Retention: counters are not pruned in code (reads only look at the last 30 days); no cleanup job for `popular_daily_counts` or `activity_events`: Not found in code.
