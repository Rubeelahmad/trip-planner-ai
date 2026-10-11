"""Shared Redis read-through cache for the two live search tools
(flights.py's search_flights, hotels.py's search_hotels) — centralized
here so EVERY caller benefits from the same cache: the public HTTP
endpoints (routers/public.py), the agentic trip planner (agents/workers.py's
flights_agent/hotels_agent), and WhatsApp (which runs the same planner
graph, see routers/whatsapp.py). Caching used to live only inside
public.py's route handlers, which meant the planner and WhatsApp always
hit Duffel fresh even for a route/city someone had just searched via the
web widget seconds earlier. See app/platform/cache.py for the underlying
Redis client and its all-paths-degrade-to-cache-miss contract — nothing
here needs its own fallback logic, cache.get_json/set_json already never
raise."""
import asyncio
import logging
from collections.abc import Awaitable, Callable

from app.platform import cache

logger = logging.getLogger("trip_planner.tools.search_cache")

DEFAULT_TTL_SECONDS = 30 * 60

# In-process single-flight registry: while one coroutine in THIS process
# is already fetching a given cache_key, every other coroutine in the
# SAME process that asks for it (e.g. the Popular Searches page's hotel
# carousel and its destinations map both searching the same city/dates)
# just awaits that one in-flight call — no Redis round-trip needed to
# coordinate with yourself. This is the fast path; _acquire_build_lock
# below is the slow path that also coordinates ACROSS processes.
_inflight: dict[str, "asyncio.Future[dict]"] = {}

# How long a cross-process build lock is held before it expires on its
# own — generous enough to cover the slowest realistic fetch this wraps
# (a multi-route/city popular-searches bundle build has taken up to ~15s
# in testing), so a crashed lock-holder doesn't block every other
# instance for long, but doesn't expire mid-fetch under normal load either.
_LOCK_TTL_SECONDS = 45
# How long another process will wait (polling the cache, not the lock)
# for the lock-holder to finish before giving up and just fetching
# itself. Bounded so a stuck/crashed lock-holder can't hang a waiter
# forever — the fallback is "pay for one duplicate upstream call", not
# "wait indefinitely".
_LOCK_MAX_WAIT_SECONDS = 30
_LOCK_POLL_INTERVAL_SECONDS = 0.2


async def _fetch_with_cross_process_lock(
    cache_key: str,
    fetch: Callable[[], Awaitable[dict]],
    is_cacheable: Callable[[dict], bool],
    ttl_seconds: int | Callable[[dict], int],
) -> dict:
    """The slow path: coordinates with OTHER backend processes/instances
    via a Redis lock, not just other coroutines in this one. Only reached
    once per process per cache_key at a time (the in-process `_inflight`
    registry above already collapses same-process concurrency before this
    is ever called), so the lock contention this creates on Redis is
    bounded by instance count, not request count."""
    lock_key = f"lock:{cache_key}"
    waited = 0.0
    while True:
        # Checked first on every iteration, including the first — if
        # another process already finished and populated the cache, use
        # that instead of even touching the lock. Crucially, the lock-
        # holder below writes the cache BEFORE releasing its lock, so by
        # the time any waiter can observe the lock as free, this read is
        # guaranteed to see the result it just wrote — no window where a
        # waiter re-acquires a just-freed lock and fetches redundantly.
        cached = await cache.get_json(cache_key)
        if cached is not None:
            return cached

        if await cache.acquire_lock(lock_key, _LOCK_TTL_SECONDS):
            try:
                result = await fetch()
                if is_cacheable(result):
                    ttl = ttl_seconds(result) if callable(ttl_seconds) else ttl_seconds
                    if ttl > 0:
                        await cache.set_json(cache_key, result, ttl_seconds=ttl)
            finally:
                await cache.release_lock(lock_key)
            return result

        # Another process holds the lock and is presumably about to
        # populate the cache — poll for that rather than fetching
        # ourselves, so a thundering herd across instances still
        # collapses to one real upstream call in the common case.
        if waited >= _LOCK_MAX_WAIT_SECONDS:
            logger.warning(
                "Gave up waiting on cross-process lock for %s after %.0fs — fetching directly", cache_key, waited
            )
            return await fetch()
        await asyncio.sleep(_LOCK_POLL_INTERVAL_SECONDS)
        waited += _LOCK_POLL_INTERVAL_SECONDS


async def cached_search(
    cache_key: str,
    fetch: Callable[[], Awaitable[dict]],
    *,
    is_cacheable: Callable[[dict], bool] = lambda result: True,
    ttl_seconds: int | Callable[[dict], int] = DEFAULT_TTL_SECONDS,
) -> dict:
    """Read-through cache for one search call. `is_cacheable` gates out
    results that shouldn't be cached (e.g. a mock/fallback response, or an
    error with no offers) so a transient upstream hiccup never gets
    "stuck" cached. `ttl_seconds` can depend on the result itself (see
    flights.py's _flight_cache_ttl, which caps the TTL at the soonest
    offer expiry so a cache hit never outlives what Duffel itself
    considers bookable).

    Concurrent calls for the same `cache_key` while it's still a miss
    share one upstream fetch — both within this process (`_inflight`,
    free) and across processes (a Redis lock, see
    _fetch_with_cross_process_lock) — so a cold cache key doesn't turn
    into N upstream calls whether those N callers landed on one instance
    or were spread across a fleet of them behind a load balancer."""
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    existing = _inflight.get(cache_key)
    if existing is not None:
        return await existing

    future: "asyncio.Future[dict]" = asyncio.get_running_loop().create_future()
    _inflight[cache_key] = future
    try:
        result = await _fetch_with_cross_process_lock(cache_key, fetch, is_cacheable, ttl_seconds)
    except BaseException as exc:
        future.set_exception(exc)
        future.exception()  # mark retrieved so an unawaited future doesn't log a spurious warning
        raise
    finally:
        _inflight.pop(cache_key, None)

    future.set_result(result)
    return result
