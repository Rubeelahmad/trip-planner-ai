"""Redis read-through cache for hot, rarely-changing lookups (agency
rows, WhatsApp channel credentials, the public package listing) — see
repo.py's get_agency/get_agency_by_public_key/get_whatsapp_channel_*/
list_live_packages for what's actually wired up, and WHY those four.

Entirely optional: blank REDIS_URL (settings.redis_enabled == False) or a
Redis connection failure both degrade to "always a cache miss" rather than
raising, so caching is a pure performance optimization that can be flipped
off, or just never configured, without anything breaking. Every public
function here is safe to call unconditionally from repo.py regardless of
whether Redis is configured or currently reachable.
"""
import contextlib
import json
import logging
from typing import Any

import redis.asyncio as redis
from redis.exceptions import RedisError

from app.config import settings

logger = logging.getLogger("trip_planner.platform.cache")

_client: redis.Redis | None = None
_connection_failed = False  # set only when Redis is not configured / unreachable at startup (never retried)
# Circuit breaker: when a Redis call fails or times out, skip Redis entirely for this long. Without it a hung Redis cost
# every cache call its full socket timeout, several times per request, and turned each page into a 6-10 s wait.
_BREAKER_SECONDS = 30.0
_down_until = 0.0


async def init_cache() -> None:
    global _client, _connection_failed
    if not settings.redis_enabled:
        return
    client = redis.from_url(settings.redis_url, decode_responses=True, socket_connect_timeout=1, socket_timeout=1)
    _client = client
    try:
        await client.ping()
    except RedisError as e:
        # Keep the client: the breaker retries it every 30 s, so caching resumes by itself if Redis comes back.
        logger.warning("Redis configured (%s) but not answering — caching paused, retrying periodically: %s", settings.redis_url, e)
        _trip()
        return
    logger.info("Redis cache connected")


async def close_cache() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


def _trip() -> None:
    """Called when a Redis operation fails or times out: stop using Redis for a short while."""
    global _down_until
    import time

    if time.monotonic() >= _down_until:
        logger.warning("Redis is not responding; skipping the cache for %.0f s", _BREAKER_SECONDS)
    _down_until = time.monotonic() + _BREAKER_SECONDS


def _active() -> bool:
    import time

    return _client is not None and not _connection_failed and time.monotonic() >= _down_until


async def get_json(key: str) -> Any | None:
    if not _active():
        return None
    try:
        raw = await _client.get(key)
    except RedisError:
        _trip()
        logger.warning("Redis GET failed for %s — falling back to a direct read", key, exc_info=True)
        return None
    if raw is None:
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return None


async def set_json(key: str, value: Any, ttl_seconds: int | None = None) -> None:
    if not _active():
        return
    try:
        await _client.set(key, json.dumps(value, default=str), ex=ttl_seconds or settings.redis_cache_ttl_seconds)
    except RedisError:
        _trip()
        logger.warning("Redis SET failed for %s — proceeding without caching it", key, exc_info=True)


async def delete(*keys: str) -> None:
    if not _active() or not keys:
        return
    try:
        await _client.delete(*keys)
    except RedisError:
        _trip()
        logger.warning("Redis DELETE failed for %s", keys, exc_info=True)


async def delete_prefix(prefix: str) -> None:
    """Invalidates every key under a prefix (e.g. all cached package-listing
    filter combinations at once) — used where the write doesn't know the
    exact set of cached keys a read might have produced."""
    if not _active():
        return
    try:
        keys = [k async for k in _client.scan_iter(match=f"{prefix}*")]
        if keys:
            await _client.delete(*keys)
    except RedisError:
        _trip()
        logger.warning("Redis SCAN/DELETE failed for prefix %s", prefix, exc_info=True)


async def acquire_lock(key: str, ttl_seconds: int) -> bool:
    """A distributed mutual-exclusion lock (`SET key 1 NX EX ttl_seconds`) —
    used by search_cache.cached_search so that when MULTIPLE backend
    processes/instances race on the same cold cache key (e.g. two
    instances behind a load balancer both missing the same popular-route
    cache at once), only one of them actually calls the upstream API; the
    rest wait for it to finish and populate the cache instead of all
    paying for the same call. `ttl_seconds` bounds how long a crashed
    lock-holder can block others — it always expires on its own even if
    release_lock is never called. Degrades to "always acquired" (True)
    when Redis is unavailable, same as every other function here: a lock
    that can't be coordinated should never block the work it exists to
    make cheaper, just stop coordinating it (losing only the dedup, not
    correctness — the caller falls back to fetching directly)."""
    if not _active():
        return True
    try:
        return bool(await _client.set(key, "1", nx=True, ex=ttl_seconds))
    except RedisError:
        _trip()
        logger.warning("Redis lock acquire failed for %s — proceeding without coordination", key, exc_info=True)
        return True


async def release_lock(key: str) -> None:
    await delete(key)


async def incr_window(key: str, ttl_seconds: int) -> int | None:
    """Atomically increments a fixed-window counter and returns the new
    count, setting the expiry on first hit. Returns None when Redis is
    unavailable so the caller can fall back to its in-process limiter —
    rate limiting must degrade, never fail requests."""
    if not _active():
        return None
    try:
        async with _client.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, ttl_seconds, nx=True)
            count, _ = await pipe.execute()
        return int(count)
    except RedisError:
        _trip()
        logger.warning("Redis rate-limit counter failed for %s — using in-process limiter", key, exc_info=True)
        return None


async def ttl(key: str) -> int | None:
    if not _active():
        return None
    try:
        value = await _client.ttl(key)
        return value if value and value > 0 else None
    except RedisError:
        _trip()
        return None


async def set_flag(key: str, ttl_seconds: int) -> None:
    if not _active():
        return
    try:
        await _client.set(key, "1", ex=ttl_seconds)
    except RedisError:
        _trip()
        logger.warning("Redis SET failed for %s", key, exc_info=True)


async def has_flag(key: str) -> bool:
    if not _active():
        return False
    try:
        return bool(await _client.exists(key))
    except RedisError:
        _trip()
        return False


# --- cross-instance mutual exclusion ------------------------------------------------

_local_locks: dict[str, "asyncio.Lock"] = {}

_RELEASE_SCRIPT = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"
_EXTEND_SCRIPT = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end"


def _local_lock(key: str) -> "asyncio.Lock":
    import asyncio

    if len(_local_locks) > 5000:  # bounded: drop locks nobody holds
        for k in [k for k, lock in _local_locks.items() if not lock.locked()]:
            _local_locks.pop(k, None)
    return _local_locks.setdefault(key, asyncio.Lock())



@contextlib.asynccontextmanager
async def distributed_lock(key: str, *, ttl: int = 180, wait: float = 90.0):
    """Mutual exclusion for `key` across ALL backend instances (Redis
    SET NX with an owner token, released only by its owner, auto-extended
    while held so a long AI turn can't lose it mid-run). Always also takes
    an in-process lock first, so waiters in the same process queue in
    order without polling Redis.

    Degrades rather than fails: with Redis unavailable it is just the
    in-process lock, and if the wait runs out it proceeds anyway (logged) —
    losing strict ordering is better than dropping a customer's message."""
    import asyncio
    import random
    import time
    import uuid

    local = _local_lock(key)
    async with local:
        token = uuid.uuid4().hex
        redis_key = f"lock:{key}"
        held = False
        keeper: "asyncio.Task | None" = None
        if _active():
            deadline = time.monotonic() + wait
            try:
                while True:
                    if await _client.set(redis_key, token, nx=True, px=ttl * 1000):
                        held = True
                        break
                    if time.monotonic() >= deadline:
                        logger.warning("lock %s not acquired within %.0fs — proceeding without it", key, wait)
                        break
                    await asyncio.sleep(0.05 + random.random() * 0.1)
            except RedisError:
                _trip()
                logger.warning("Redis lock unavailable for %s — using the in-process lock only", key, exc_info=True)
            if held:
                async def _keep_alive() -> None:
                    while True:
                        await asyncio.sleep(ttl / 3)
                        try:
                            await _client.eval(_EXTEND_SCRIPT, 1, redis_key, token, ttl * 1000)
                        except RedisError:
                            _trip()
                            return

                keeper = asyncio.create_task(_keep_alive())
        try:
            yield
        finally:
            if keeper is not None:
                keeper.cancel()
            if held:
                try:
                    await _client.eval(_RELEASE_SCRIPT, 1, redis_key, token)
                except RedisError:
                    _trip()
                    logger.warning("Redis lock release failed for %s (it will expire on its own)", key)
