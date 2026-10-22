"""Global, per-client API rate limiting.

Every request is bucketed by route class and client IP and counted in a
fixed window. Counters live in Redis when it is configured (so the limit
holds across instances and restarts) and in process memory otherwise —
Redis failing never fails a request, it just drops to the local counter.

Layers:
1. A per-route-class limit (auth is strictest, LLM turns next, then public
   writes, then reads), so one expensive surface can't be hammered while
   another stays quiet.
2. A flood cap across all routes for the same client.
3. Escalation: a client that keeps getting 429s is banned for
   RATE_LIMIT_BAN_SECONDS, which makes sustained scanning and credential
   stuffing cost the attacker time instead of just retries.

Webhooks are limited generously (the providers retry, and their senders
share IPs); their authenticity comes from signature checks, not from here.
Signed-in dashboards are keyed on the client IP as well — a bearer token
is not trusted as an identity for limiting until it has been verified.
"""
import logging
import time
from dataclasses import dataclass

from starlette.requests import Request

from app.config import settings
from app.platform import cache
from app.platform.deps import SlidingWindowLimiter, client_ip

logger = logging.getLogger("trip_planner.ratelimit")


@dataclass(frozen=True)
class Policy:
    name: str
    limit: int
    window: int  # seconds


# First match wins. (method filter, path prefix/suffix test) -> policy.
_AUTH = Policy("auth", 10, 60)              # login / signup
_PASSWORD = Policy("password", 10, 60)      # forgot / reset / change password
_LLM_TURN = Policy("llm_turn", 30, 60)
_BOOKING = Policy("booking", 15, 60)        # flight / hotel bookings, hold payments
_PAYMENT = Policy("payment", 15, 60)        # billing checkout and payment sync
_PUBLIC_WRITE = Policy("public_write", 40, 60)
_PUBLIC_READ = Policy("public_read", 500, 60)
_WHATSAPP_WEBHOOK = Policy("whatsapp_webhook", 500, 60)
# Stripe/Paddle call from a handful of shared IPs and retry in bursts after
# an outage — a customer-style 15/min here would drop real payment events.
# Their authenticity is enforced by signature verification instead.
_PAYMENT_WEBHOOK = Policy("payment_webhook", 120, 60)
_DASHBOARD = Policy("dashboard", 300, 60)
_UPLOAD = Policy("upload", 12, 60)
_DEFAULT = Policy("default", 240, 60)
_FLOOD = Policy("flood", 1000, 60)          # every route combined, per client

_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_EXEMPT_PATHS = {"/health"}


def classify(method: str, path: str) -> Policy:
    if path.startswith("/api/whatsapp/webhook"):
        return _WHATSAPP_WEBHOOK
    if path.startswith(("/api/stripe/webhook", "/api/paddle/webhook")):
        return _PAYMENT_WEBHOOK
    if path.startswith("/api/auth") and (
        "password" in path or "forgot" in path or "reset" in path
    ):
        return _PASSWORD
    if path.startswith("/api/auth"):
        return _AUTH
    if method in _WRITE_METHODS and (
        "/billing/" in path and ("checkout" in path or "sync-paddle" in path)
        or path.endswith("/bookings/sync-payment")
    ):
        return _PAYMENT
    if method == "POST" and (path.endswith("/turn") or path.endswith("/turn/stream") or path.endswith("/recommendations")):
        return _LLM_TURN
    if method == "POST" and path.startswith("/api/public/") and ("/book" in path or "/holds/" in path):
        return _BOOKING
    if method == "POST" and ("upload" in path or path.endswith(("/logo", "/photo", "/image", "/images"))):
        return _UPLOAD
    if path.startswith("/api/public/"):
        return _PUBLIC_WRITE if method in _WRITE_METHODS else _PUBLIC_READ
    if path.startswith(("/api/admin", "/api/agency")):
        return _DASHBOARD
    return _DEFAULT


class _LocalCounters:
    """In-process fallback: one sliding-window limiter per (policy, window)."""

    def __init__(self):
        self._limiters: dict[tuple[str, int, int], SlidingWindowLimiter] = {}
        self._bans: dict[str, float] = {}

    def hit(self, policy: Policy, limit: int, ident: str) -> tuple[int, int]:
        key = (policy.name, limit, policy.window)
        lim = self._limiters.get(key)
        if lim is None:
            lim = self._limiters[key] = SlidingWindowLimiter(max_events=limit, window_seconds=policy.window)
        limited = lim.hit_and_check(ident)
        count = limit + 1 if limited else lim._recent_count(ident, time.monotonic())
        return count, policy.window

    def banned(self, ident: str) -> int:
        until = self._bans.get(ident)
        if until is None:
            return 0
        remaining = int(until - time.monotonic())
        if remaining <= 0:
            self._bans.pop(ident, None)
            return 0
        return remaining

    def ban(self, ident: str, seconds: int) -> None:
        if len(self._bans) > 20_000:  # bounded: drop expired, then oldest
            now = time.monotonic()
            self._bans = {k: v for k, v in self._bans.items() if v > now}
        self._bans[ident] = time.monotonic() + seconds


_local = _LocalCounters()


def _scaled(limit: int) -> int:
    return max(1, int(limit * settings.rate_limit_multiplier))


async def _count(policy: Policy, limit: int, ident: str) -> int:
    window = int(time.time() // policy.window)
    redis_count = await cache.incr_window(f"rl:{policy.name}:{ident}:{window}", policy.window + 1)
    if redis_count is not None:
        return redis_count
    return _local.hit(policy, limit, f"{policy.name}:{ident}")[0]


async def check(method: str, path: str, ident: str) -> tuple[bool, Policy, int, int, int]:
    """Returns (allowed, policy, limit, remaining, retry_after_seconds)."""
    policy = classify(method, path)
    limit = _scaled(policy.limit)

    ban_key = f"rl:ban:{ident}"
    local_ban = _local.banned(ident)
    if local_ban or await cache.has_flag(ban_key):
        return False, policy, limit, 0, local_ban or (await cache.ttl(ban_key)) or settings.rate_limit_ban_seconds

    count = await _count(policy, limit, ident)
    flood_limit = _scaled(_FLOOD.limit)
    flood_count = await _count(_FLOOD, flood_limit, ident)

    if count <= limit and flood_count <= flood_limit:
        return True, policy, limit, max(0, limit - count), 0

    # Over the line: count the violation, and ban repeat offenders.
    violations = await _count(Policy("violations", 10, 300), 10, ident)
    if violations >= 10:
        _local.ban(ident, settings.rate_limit_ban_seconds)
        await cache.set_flag(ban_key, settings.rate_limit_ban_seconds)
        logger.warning("rate limit: blocked %s for %ds after repeated violations (last policy %s)", ident, settings.rate_limit_ban_seconds, policy.name)
        return False, policy, limit, 0, settings.rate_limit_ban_seconds
    return False, policy, limit, 0, policy.window - int(time.time() % policy.window) or 1


class RateLimitMiddleware:
    """Pure ASGI. Sits inside CORS so a 429 still carries CORS headers and
    the browser can read it instead of reporting an opaque network error."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] != "http"
            or not settings.rate_limit_enabled
            or scope["method"] == "OPTIONS"
            or scope["path"] in _EXEMPT_PATHS
        ):
            await self.app(scope, receive, send)
            return

        ident = client_ip(Request(scope))
        try:
            allowed, policy, limit, remaining, retry_after = await check(scope["method"], scope["path"], ident)
        except Exception:  # noqa: BLE001 — a limiter bug must never take the API down
            logger.exception("rate limiter failed open")
            await self.app(scope, receive, send)
            return

        if not allowed:
            body = b'{"detail":"Too many requests - please slow down and try again shortly."}'
            await send({
                "type": "http.response.start", "status": 429,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                    (b"retry-after", str(retry_after).encode()),
                    (b"x-ratelimit-limit", str(limit).encode()),
                    (b"x-ratelimit-remaining", b"0"),
                ],
            })
            await send({"type": "http.response.body", "body": body})
            return

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                headers = message.setdefault("headers", [])
                headers.append((b"x-ratelimit-limit", str(limit).encode()))
                headers.append((b"x-ratelimit-remaining", str(remaining).encode()))
            await send(message)

        await self.app(scope, receive, send_wrapper)


async def allow(name: str, ident: str, limit: int, window: int = 60) -> tuple[bool, int]:
    """Counts one event for (name, ident) in a fixed window and reports
    (allowed, count). Shares the Redis-or-memory counters the HTTP limiter
    uses, so it holds across instances when Redis is configured."""
    policy = Policy(name, limit, window)
    count = await _count(policy, limit, ident)
    return count <= limit, count
