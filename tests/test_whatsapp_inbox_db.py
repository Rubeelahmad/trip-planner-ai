"""Durable WhatsApp inbox and webhook concurrency, against the REAL database
(auto-skipped when Postgres isn't reachable). Every row created is removed."""
import asyncio
import time
import uuid
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio

from app.config import settings

asyncpg = pytest.importorskip("asyncpg")


@pytest_asyncio.fixture
async def db():
    try:
        conn = await asyncpg.connect(settings.resolved_database_url, timeout=3)
        await conn.close()
    except Exception:  # noqa: BLE001
        pytest.skip("no reachable Postgres")
    from app.db.pool import close_pool, init_pool

    pool = await init_pool()
    prefix = f"wamid.TEST{uuid.uuid4().hex[:8]}"
    try:
        yield pool, prefix
    finally:
        await pool.execute("DELETE FROM whatsapp_inbox WHERE message_id LIKE $1", prefix + "%")
        await close_pool()


# --- the inbox itself ------------------------------------------------------------------

async def test_duplicate_delivery_is_rejected(db):
    from app.platform import repo

    _pool, p = db
    assert await repo.enqueue_whatsapp_inbox(f"{p}-1", {"text": "hi"}) is True
    assert await repo.enqueue_whatsapp_inbox(f"{p}-1", {"text": "hi"}) is False


async def test_a_finished_message_is_never_processed_again(db):
    from app.platform import repo

    _pool, p = db
    await repo.enqueue_whatsapp_inbox(f"{p}-2", {"text": "hi"})
    assert await repo.begin_whatsapp_inbox(f"{p}-2") is True
    await repo.finish_whatsapp_inbox(f"{p}-2")
    assert await repo.begin_whatsapp_inbox(f"{p}-2") is False     # a late replay sees 'done' and stops


async def test_failures_retry_up_to_three_attempts_then_stop(db):
    from app.platform import repo

    pool, p = db
    await repo.enqueue_whatsapp_inbox(f"{p}-3", {"text": "hi"})
    for attempt in (1, 2, 3):
        assert await repo.begin_whatsapp_inbox(f"{p}-3") is True
        await repo.finish_whatsapp_inbox(f"{p}-3", error="boom")
        status = await pool.fetchval("SELECT status FROM whatsapp_inbox WHERE message_id = $1", f"{p}-3")
        assert status == ("pending" if attempt < 3 else "failed")
    assert await repo.begin_whatsapp_inbox(f"{p}-3") is False


async def test_recovery_replays_only_what_is_stale_and_expires_the_ancient(db):
    from app.platform import repo

    pool, p = db
    for suffix, status, age in (("fresh", "pending", timedelta(seconds=5)), ("old-pending", "pending", timedelta(minutes=5)),
                                ("dead-worker", "processing", timedelta(minutes=10)), ("busy-worker", "processing", timedelta(seconds=20)),
                                ("ancient", "pending", timedelta(hours=2))):
        await repo.enqueue_whatsapp_inbox(f"{p}-{suffix}", {"text": suffix})
        await pool.execute(
            "UPDATE whatsapp_inbox SET status = $2, created_at = now() - $3::interval, updated_at = now() - $3::interval WHERE message_id = $1",
            f"{p}-{suffix}", status, age,
        )
    claimed = {m["message_id"] for m in await repo.claim_stale_whatsapp_inbox(stale_seconds=300)}
    mine = {c for c in claimed if c.startswith(p)}
    assert mine == {f"{p}-old-pending", f"{p}-dead-worker"}
    assert await pool.fetchval("SELECT status FROM whatsapp_inbox WHERE message_id = $1", f"{p}-ancient") == "failed"
    assert await pool.fetchval("SELECT status FROM whatsapp_inbox WHERE message_id = $1", f"{p}-fresh") == "pending"


async def test_two_instances_never_claim_the_same_message(db):
    from app.platform import repo

    pool, p = db
    for i in range(10):
        await repo.enqueue_whatsapp_inbox(f"{p}-race{i}", {"text": str(i)})
        await pool.execute("UPDATE whatsapp_inbox SET created_at = now() - interval '5 minutes' WHERE message_id = $1", f"{p}-race{i}")
    a, b = await asyncio.gather(repo.claim_stale_whatsapp_inbox(limit=100), repo.claim_stale_whatsapp_inbox(limit=100))
    ids_a = {m["message_id"] for m in a if m["message_id"].startswith(p)}
    ids_b = {m["message_id"] for m in b if m["message_id"].startswith(p)}
    assert ids_a.isdisjoint(ids_b) and len(ids_a | ids_b) == 10


# --- webhook under concurrency ---------------------------------------------------------------

def _payload(message_id: str, wa_id: str, text: str) -> dict:
    return {"entry": [{"changes": [{"field": "messages", "value": {
        "metadata": {"phone_number_id": "PNID-TEST"},
        "contacts": [{"wa_id": wa_id, "profile": {"name": "Load"}}],
        "messages": [{"from": wa_id, "id": message_id, "type": "text", "text": {"body": text}}],
    }}]}]}


@pytest.fixture
def webhook_env(monkeypatch, db):
    from app.platform import ratelimit
    from app.platform.routers import whatsapp as wa

    seen: list[tuple[str, str]] = []

    async def channel(_pnid):
        return {"agency_id": 39, "phone_number_id": "PNID-TEST", "access_token_encrypted": "x", "app_secret_encrypted": None}

    async def handle(msg):
        await asyncio.sleep(0.03)            # a little work, so ordering bugs would show
        seen.append((msg["wa_id"], msg["text"]))

    async def noop(*_a, **_k):
        return None

    monkeypatch.setattr(wa.repo, "get_whatsapp_channel_by_phone_number_id", channel)
    monkeypatch.setattr(wa, "_handle_message", handle)
    monkeypatch.setattr(wa, "_acknowledge", noop)
    monkeypatch.setattr(wa, "_notify_slow_down", noop)
    monkeypatch.setattr(ratelimit, "_local", ratelimit._LocalCounters())
    monkeypatch.setattr(settings, "environment", "development")
    monkeypatch.setattr(settings, "whatsapp_webhook_verify_token", "test-verify-token")      # blank disables the webhook (404): do not rely on a developer .env
    from app.main import app

    return app, wa, seen


async def _post(client, message_id, wa_id, text):
    r = await client.post("/api/whatsapp/webhook", json=_payload(message_id, wa_id, text))
    assert r.status_code == 200
    return r


async def _settle(wa, seconds=6.0):
    deadline = time.monotonic() + seconds
    while wa._background_tasks and time.monotonic() < deadline:
        await asyncio.sleep(0.05)


async def test_many_customers_rapid_messages_stay_ordered_complete_and_unduplicated(webhook_env, db):
    app, wa, seen = webhook_env
    pool, p = db
    customers, per_customer = 40, 4

    async def customer(c: int, client):
        wa_id = f"9715{c:07d}"
        for n in range(per_customer):
            mid = f"{p}-c{c}-m{n}"
            await _post(client, mid, wa_id, f"{c}:{n}")
            if n % 2 == 0:
                await _post(client, mid, wa_id, f"{c}:{n}")      # Meta redelivers some messages

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
        start = time.monotonic()
        await asyncio.gather(*(customer(c, client) for c in range(customers)))
        accepted_in = time.monotonic() - start
        await _settle(wa)
    # every message exactly once, and in each customer's own order
    assert len(seen) == customers * per_customer
    for c in range(customers):
        mine = [t for w, t in seen if w == f"9715{c:07d}"]
        assert mine == [f"{c}:{n}" for n in range(per_customer)], f"customer {c} out of order or incomplete: {mine}"
    # the webhook answered long before the (slow) processing finished
    assert accepted_in < customers * per_customer * 0.03, accepted_in
    statuses = await pool.fetch("SELECT status, count(*) AS n FROM whatsapp_inbox WHERE message_id LIKE $1 GROUP BY status", p + "%")
    assert {r["status"]: r["n"] for r in statuses} == {"done": customers * per_customer}


async def test_a_flood_from_one_customer_is_capped(webhook_env, db):
    app, wa, seen = webhook_env
    _pool, p = db
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
        for n in range(settings.customer_msgs_per_minute + 15):
            await _post(client, f"{p}-flood{n}", "971500099999", f"spam {n}")
        await _settle(wa)
    assert len(seen) == settings.customer_msgs_per_minute


async def test_a_message_saved_but_unprocessed_is_replayed_after_a_crash(webhook_env, db):
    """Simulates the server dying after the message was saved but before it
    was handled: the recovery loop picks it up and the handler runs once."""
    from app.platform import repo

    app, wa, seen = webhook_env
    pool, p = db
    msg = {"phone_number_id": "PNID-TEST", "wa_id": "971500055555", "contact_name": "Crash", "message_id": f"{p}-crash",
           "kind": "text", "text": "did you get this?"}
    await repo.enqueue_whatsapp_inbox(msg["message_id"], msg)
    await pool.execute("UPDATE whatsapp_inbox SET created_at = now() - interval '5 minutes', updated_at = now() - interval '5 minutes' WHERE message_id = $1", msg["message_id"])
    task = asyncio.create_task(wa.whatsapp_inbox_recovery_loop(interval_seconds=0.1))
    try:
        await asyncio.sleep(0.8)
        await _settle(wa)
    finally:
        task.cancel()
    assert [t for w, t in seen if w == "971500055555"] == ["did you get this?"]
    assert await pool.fetchval("SELECT status FROM whatsapp_inbox WHERE message_id = $1", msg["message_id"]) == "done"
