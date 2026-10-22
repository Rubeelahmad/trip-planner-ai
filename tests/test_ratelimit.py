"""Global rate limiter: policy routing, 429 + Retry-After, per-client
isolation, repeat-offender ban, health exemption, fail-open. In-process
counters only (no Redis)."""
import httpx
import pytest
from fastapi import FastAPI

from app.config import settings
from app.platform import ratelimit


@pytest.fixture(autouse=True)
def _fresh_state(monkeypatch):
    monkeypatch.setattr(ratelimit, "_local", ratelimit._LocalCounters())
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_multiplier", 1.0)
    monkeypatch.setattr(settings, "trust_proxy_headers", True)


def _app():
    app = FastAPI()
    app.add_middleware(ratelimit.RateLimitMiddleware)

    @app.post("/api/auth/login")
    async def login():
        return {"ok": True}

    @app.get("/api/public/plans")
    async def plans():
        return {"ok": True}

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    return app


def _client(app):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


def test_classify_routes():
    c = ratelimit.classify
    assert c("POST", "/api/auth/login").name == "auth"
    assert c("POST", "/api/threads/abc/turn").name == "llm_turn"
    assert c("POST", "/api/threads/abc/turn/stream").name == "llm_turn"
    assert c("POST", "/api/public/flights/book").name == "booking"
    assert c("POST", "/api/public/flights/holds/3/pay").name == "booking"
    assert c("GET", "/api/public/plans").name == "public_read"
    assert c("POST", "/api/public/price-alerts").name == "public_write"
    assert c("POST", "/api/paddle/webhook").name == "payment_webhook"
    assert c("POST", "/api/whatsapp/webhook").name == "whatsapp_webhook"
    assert c("POST", "/api/auth/forgot-password").name == "password"
    assert c("POST", "/api/auth/me/password").name == "password"
    assert c("POST", "/api/agency/billing/invoices/3/checkout").name == "payment"
    assert c("POST", "/api/public/bookings/sync-payment").name == "payment"
    assert c("GET", "/api/agency/leads").name == "dashboard"


async def test_auth_route_returns_429_with_retry_after():
    async with _client(_app()) as c:
        codes = [(await c.post("/api/auth/login", headers={"x-forwarded-for": "9.9.9.9"})).status_code for _ in range(22)]
        last = await c.post("/api/auth/login", headers={"x-forwarded-for": "9.9.9.9"})
    assert codes[:10] == [200] * 10 and 429 in codes[10:]
    assert last.status_code == 429 and int(last.headers["retry-after"]) >= 1
    assert last.headers["x-ratelimit-remaining"] == "0"


async def test_limits_are_per_client():
    async with _client(_app()) as c:
        for _ in range(25):
            await c.post("/api/auth/login", headers={"x-forwarded-for": "1.1.1.1"})
        other = await c.post("/api/auth/login", headers={"x-forwarded-for": "2.2.2.2"})
    assert other.status_code == 200
    assert other.headers["x-ratelimit-limit"] == "10"


async def test_repeat_offender_is_banned_even_on_other_routes():
    async with _client(_app()) as c:
        for _ in range(40):
            await c.post("/api/auth/login", headers={"x-forwarded-for": "3.3.3.3"})
        blocked = await c.get("/api/public/plans", headers={"x-forwarded-for": "3.3.3.3"})
    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) > 60  # ban, not just a window


async def test_health_is_exempt_and_disabled_flag_bypasses(monkeypatch):
    async with _client(_app()) as c:
        for _ in range(30):
            assert (await c.get("/health", headers={"x-forwarded-for": "4.4.4.4"})).status_code == 200
        monkeypatch.setattr(settings, "rate_limit_enabled", False)
        for _ in range(30):
            assert (await c.post("/api/auth/login", headers={"x-forwarded-for": "5.5.5.5"})).status_code == 200


async def test_multiplier_tightens_limits(monkeypatch):
    monkeypatch.setattr(settings, "rate_limit_multiplier", 0.1)  # auth: 10 -> 1
    async with _client(_app()) as c:
        codes = [(await c.post("/api/auth/login", headers={"x-forwarded-for": "6.6.6.6"})).status_code for _ in range(4)]
    assert codes == [200, 429, 429, 429]


async def test_limiter_bug_fails_open(monkeypatch):
    async def boom(*a, **k):
        raise RuntimeError("redis exploded")

    monkeypatch.setattr(ratelimit, "check", boom)
    async with _client(_app()) as c:
        assert (await c.get("/api/public/plans")).status_code == 200
