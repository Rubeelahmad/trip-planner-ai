"""Load test for the WhatsApp webhook path: many customers, each sending
several messages in quick succession, plus duplicate deliveries.

    python scripts/load_test_whatsapp.py [customers=200] [messages_each=5] [work_ms=50]

It drives the REAL webhook (signature path, de-duplication, durable inbox,
per-customer limit, per-conversation lock) against the configured Postgres
with the AI turn replaced by a fixed delay (work_ms), so it measures this
system's own overhead and correctness, not your model provider's speed. It
checks that every message was handled exactly once and in order per customer,
and reports how fast the webhook answered Meta versus how long the work took.
All rows it creates are removed. Run it against a development database."""
import asyncio
import selectors
import statistics
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import httpx  # noqa: E402

from app.config import settings  # noqa: E402


def payload(message_id: str, wa_id: str, text: str) -> dict:
    return {"entry": [{"changes": [{"field": "messages", "value": {
        "metadata": {"phone_number_id": "PNID-LOAD"},
        "contacts": [{"wa_id": wa_id, "profile": {"name": "Load"}}],
        "messages": [{"from": wa_id, "id": message_id, "type": "text", "text": {"body": text}}],
    }}]}]}


async def main() -> int:
    customers = int(sys.argv[1]) if len(sys.argv) > 1 else 200
    per = int(sys.argv[2]) if len(sys.argv) > 2 else 5
    work = (int(sys.argv[3]) if len(sys.argv) > 3 else 50) / 1000

    from app.db.pool import close_pool, init_pool
    from app.main import app
    from app.platform import cache, ratelimit
    from app.platform.routers import whatsapp as wa

    pool = await init_pool()
    await cache.init_cache()
    tag = uuid.uuid4().hex[:8]
    seen: list[tuple[str, int]] = []

    async def channel(_pnid):
        return {"agency_id": 39, "phone_number_id": "PNID-LOAD", "access_token_encrypted": "x", "app_secret_encrypted": None}

    async def handle(msg):
        await asyncio.sleep(work)
        seen.append((msg["wa_id"], int(msg["text"])))

    async def noop(*_a, **_k):
        return None

    wa.repo.get_whatsapp_channel_by_phone_number_id = channel
    wa._handle_message = handle
    wa._acknowledge = noop
    wa._notify_slow_down = noop
    settings.customer_msgs_per_minute = per + 5          # this test is about throughput, not the flood cap
    settings.rate_limit_enabled = False
    ratelimit._local = ratelimit._LocalCounters()

    accept_times: list[float] = []

    async def customer(c: int, client: httpx.AsyncClient):
        wa_id = f"9715{c:07d}"
        for n in range(per):
            mid = f"wamid.LOAD{tag}-{c}-{n}"
            for _ in range(2 if n % 3 == 0 else 1):          # every third message is delivered twice
                t = time.perf_counter()
                r = await client.post("/api/whatsapp/webhook", json=payload(mid, wa_id, str(n)))
                accept_times.append(time.perf_counter() - t)
                assert r.status_code == 200, r.text

    started = time.perf_counter()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as client:
        await asyncio.gather(*(customer(c, client) for c in range(customers)))
    accepted_after = time.perf_counter() - started
    deadline = time.monotonic() + 120
    while wa._background_tasks and time.monotonic() < deadline:
        await asyncio.sleep(0.05)
    total = time.perf_counter() - started

    expected = customers * per
    in_order = all([n for w, n in seen if w == f"9715{c:07d}"] == list(range(per)) for c in range(customers))
    done = await pool.fetchval("SELECT count(*) FROM whatsapp_inbox WHERE message_id LIKE $1 AND status = 'done'", f"wamid.LOAD{tag}%")
    await pool.execute("DELETE FROM whatsapp_inbox WHERE message_id LIKE $1", f"wamid.LOAD{tag}%")
    await cache.close_cache()
    await close_pool()

    accept_times.sort()
    p = lambda q: accept_times[min(int(len(accept_times) * q), len(accept_times) - 1)] * 1000
    print(f"customers={customers} messages_each={per} work={work * 1000:.0f}ms redis={'yes' if settings.redis_enabled else 'no'}")
    print(f"webhook: {len(accept_times)} requests accepted in {accepted_after:.2f}s  "
          f"(median {statistics.median(accept_times) * 1000:.1f} ms, p95 {p(0.95):.1f} ms, p99 {p(0.99):.1f} ms)")
    print(f"processing finished after {total:.2f}s total  ({expected / total:.0f} messages/s)")
    print(f"handled {len(seen)}/{expected}   duplicates={len(seen) - len(set(seen))}   in_order_per_customer={in_order}   inbox_done={done}/{expected}")
    ok = len(seen) == expected and len(set(seen)) == expected and in_order and done == expected
    print("RESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main(), loop_factory=lambda: asyncio.SelectorEventLoop(selectors.SelectSelector())))
