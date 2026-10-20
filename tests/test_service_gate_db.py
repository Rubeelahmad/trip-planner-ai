"""An independent agency with no credits keeps a reachable planner page that does no work: no search, plan,
enquiry or booking, on the web or on WhatsApp. The main website is never paused. Real Postgres."""
import httpx
import pytest

from app.db import repository
from app.platform import repo
from datetime import datetime, timedelta, timezone

from app.platform.deps import grace_ends_at, service_paused, service_state
from app.platform.routers import whatsapp as wa
from app.platform.seed import seed_platform_agency
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)

VISITOR = "visitor-service-gate-0001"
SEARCH = {"origin": "DXB", "destination": "LHR", "departure_date": "2099-01-10", "adults": 1}


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _set_credits(agency_id: int, credits: int, zero_days_ago: float | None = None):
    """zero_days_ago: how long the agency has been at zero (None = no clock, e.g. it has credits)."""
    since = None if zero_days_ago is None else datetime.now(timezone.utc) - timedelta(days=zero_days_ago)
    await repo.get_pool().execute("UPDATE agencies SET credits_balance = $2, credits_zero_since = $3 WHERE id = $1", agency_id, credits, since)
    await repo.invalidate_agency_cache(agency_id)


def _headers(agency):
    return {"X-Visitor-Id": VISITOR, "X-Agency-Key": agency["public_key"]}


def test_three_states_active_grace_unpublished():
    now = datetime.now(timezone.utc)
    ago = lambda d: (now - timedelta(days=d)).isoformat()                        # the cache hands back ISO strings
    assert service_state({"credits_balance": 5}) == "active"
    assert service_state({"credits_balance": 0, "credits_zero_since": ago(1)}) == "grace"            # online for 30 days
    assert service_state({"credits_balance": 0, "credits_zero_since": ago(29.5)}) == "grace"
    assert service_state({"credits_balance": 0, "credits_zero_since": ago(30.5)}) == "unpublished"
    assert service_state({"credits_balance": 0}) == "grace"                                           # no clock yet: never unpublish on a missing timestamp
    assert service_state({"credits_balance": 0, "credits_zero_since": ago(90), "is_platform_owned": True}) == "active"
    assert service_state(None) == "active"
    assert service_paused({"credits_balance": 0, "credits_zero_since": ago(31)}) and not service_paused({"credits_balance": 0, "credits_zero_since": ago(2)})
    assert grace_ends_at({"credits_zero_since": ago(10)}) - now > timedelta(days=19)


async def test_an_unpublished_agency_page_opens_but_every_action_is_refused(tenants):
    a, _b = tenants
    await _set_credits(a["agency"]["id"], 0, zero_days_ago=40)
    h = _headers(a["agency"])
    async with _client() as c:
        ctx = (await c.get("/api/public/context", params={"agy": a["agency"]["slug"]})).json()
        assert ctx["available"] is True and ctx["service_paused"] is True and a["agency"]["name"] in ctx["service_message"]

        # the page and read-only content still work
        assert (await c.get("/api/public/packages", headers=h)).status_code == 200
        assert (await c.get("/api/public/plans", headers=h)).status_code == 200
        thread = await c.post("/api/threads", json={"title": "x"}, headers=h)
        assert thread.status_code == 201
        assert (await c.get("/api/threads", headers=h)).status_code == 200

        refused = [
            await c.get("/api/public/flights/search", params=SEARCH, headers=h),
            await c.get("/api/public/hotels/search", params={"city": "London", "check_in": "2099-01-10", "check_out": "2099-01-12", "adults": 1}, headers=h),
            await c.get("/api/public/flights/fare-options", params={**SEARCH, "itinerary_key": "k"}, headers=h),
            await c.get("/api/public/flights/offers/off_1/extras", headers=h),
            await c.post("/api/public/flights/book", json={}, headers=h),
            await c.post("/api/public/hotels/book", json={}, headers=h),
            await c.post("/api/public/price-alerts", json={}, headers=h),
            await c.post("/api/public/plans/1/pdf", json={}, headers=h),
            await c.post(f"/api/threads/{thread.json()['id']}/turn", json={"message": "plan a trip to Rome"}, headers=h),
            await c.post(f"/api/threads/{thread.json()['id']}/turn/stream", json={"message": "plan a trip to Rome"}, headers=h),
            await c.post("/api/leads", json={"name": "N", "email": "n@example.test", "phone": "+971500000000", "trip_search_id": 1}, headers=h),
            await c.post("/api/recommendations", json={"destination": "Rome"}, headers=h),
        ]
        assert [r.status_code for r in refused] == [402] * len(refused), [(i, r.status_code) for i, r in enumerate(refused)]
        assert all(a["agency"]["name"] in r.json()["detail"] for r in refused)
    await repository_cleanup(thread.json()["id"])


async def repository_cleanup(thread_id):
    pool = repo.get_pool()
    await pool.execute("DELETE FROM activity_events WHERE thread_id = $1::uuid", thread_id)
    await pool.execute("DELETE FROM threads WHERE id = $1::uuid", thread_id)


async def test_during_the_30_day_grace_the_planner_stays_fully_online(tenants):
    a, _b = tenants
    await _set_credits(a["agency"]["id"], 0, zero_days_ago=5)
    h = _headers(a["agency"])
    async with _client() as c:
        ctx = (await c.get("/api/public/context", params={"agy": a["agency"]["slug"]})).json()
        assert ctx["service_paused"] is False
        assert (await c.get("/api/public/flights/fare-options", headers=h)).status_code == 422       # reached validation: not refused
        assert (await c.post("/api/recommendations", json={}, headers=h)).status_code != 402


async def test_topping_up_reopens_everything(tenants):
    a, _b = tenants
    await _set_credits(a["agency"]["id"], 0, zero_days_ago=40)
    assert service_paused(await repo.get_agency(a["agency"]["id"]))
    await repo.adjust_credits(a["agency"]["id"], 1, "top_up")                       # the real top-up path clears the clock
    assert (await repo.get_agency(a["agency"]["id"]))["credits_zero_since"] is None
    h = _headers(a["agency"])
    async with _client() as c:
        ctx = (await c.get("/api/public/context", params={"agy": a["agency"]["slug"]})).json()
        assert ctx["service_paused"] is False and ctx["service_message"] is None
        # past the gate the request reaches its own validation instead of being refused for credits
        assert (await c.get("/api/public/flights/fare-options", headers=h)).status_code == 422
        assert (await c.post("/api/recommendations", json={}, headers=h)).status_code != 402


async def test_the_main_website_is_never_paused_and_needs_no_credits(tenants):
    main = await seed_platform_agency()
    assert main["credits_balance"] == 0 and main["is_platform_owned"]
    async with _client() as c:
        ctx = (await c.get("/api/public/context")).json()
        assert ctx["service_paused"] is False
        assert (await c.get("/api/public/flights/fare-options", headers={"X-Visitor-Id": VISITOR})).status_code == 422   # reached validation, not 402
        assert (await c.post("/api/recommendations", json={}, headers={"X-Visitor-Id": VISITOR})).status_code != 402


async def test_whatsapp_for_an_unpublished_agency_keeps_messages_but_does_no_automated_work(tenants, monkeypatch):
    a, _b = tenants
    await _set_credits(a["agency"]["id"], 0, zero_days_ago=40)
    store, sent = {}, []

    real_get, real_set = wa.cache.get_json, wa.cache.set_json

    async def get_json(key): return store.get(key) if key.startswith("wa_paused_notice:") else await real_get(key)
    async def set_json(key, value, ttl_seconds=None):
        if key.startswith("wa_paused_notice:"):
            store[key] = value
        else:
            await real_set(key, value, ttl_seconds=ttl_seconds)
    async def send(_ch, _to, *, kind, text=None, **_k): sent.append(text)

    monkeypatch.setattr(wa.cache, "get_json", get_json)
    monkeypatch.setattr(wa.cache, "set_json", set_json)
    monkeypatch.setattr(wa, "_send_reply_via_channel", send)
    conv = {"id": a["conv"]["id"], "thread_id": a["thread"]["id"]}
    assert await wa._service_paused_reply(conv, {}, a["agency"]["id"], "9", "Can you plan Rome for me?") is True
    assert await wa._service_paused_reply(conv, {}, a["agency"]["id"], "9", "hello?") is True
    assert len(sent) == 1 and "travel agent will reply" in sent[0]                       # told once, not on every message
    msgs, _ = await repo.list_whatsapp_inbox_messages(a["thread"]["id"], limit=10)
    assert [m["content"] for m in msgs][-2:] == ["Can you plan Rome for me?", "hello?"]  # the agency can read both

    await _set_credits(a["agency"]["id"], 5)
    assert await wa._service_paused_reply(conv, {}, a["agency"]["id"], "9", "now?") is False   # topped up: normal service
