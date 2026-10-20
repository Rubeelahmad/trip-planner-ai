"""Chat scaling: cross-instance lock, ordering, concurrency cap and the
per-customer limit. A tiny fake Redis keeps these offline."""
import asyncio

import pytest

from app.config import settings
from app.platform import cache, ratelimit


class FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}
        self.ttl_ms: dict[str, int] = {}

    async def set(self, key, value, nx=False, px=None, ex=None):
        if nx and key in self.store:
            return None
        self.store[key] = value
        if px:
            self.ttl_ms[key] = px
        return True

    async def eval(self, script, numkeys, key, *args):
        if key in self.store and self.store[key] == args[0]:
            if "del" in script:
                del self.store[key]
            else:
                self.ttl_ms[key] = int(args[1])
            return 1
        return 0


@pytest.fixture
def fake_redis(monkeypatch):
    fake = FakeRedis()
    monkeypatch.setattr(cache, "_client", fake)
    monkeypatch.setattr(cache, "_connection_failed", False)
    monkeypatch.setattr(cache, "_local_locks", {})
    return fake


async def test_lock_serialises_two_instances_sharing_redis(fake_redis, monkeypatch):
    """Two 'instances' have separate in-process locks but one Redis."""
    order: list[str] = []

    async def worker(name: str, local_registry: dict):
        monkeypatch.setattr(cache, "_local_locks", local_registry)  # instance-specific local lock table
        async with cache.distributed_lock("wa:1:2", ttl=5, wait=5):
            order.append(f"{name}-in")
            await asyncio.sleep(0.15)
            order.append(f"{name}-out")

    # run sequentially-started tasks but each with its own local table
    t1 = asyncio.create_task(worker("a", {}))
    await asyncio.sleep(0.02)
    t2 = asyncio.create_task(worker("b", {}))
    await asyncio.gather(t1, t2)
    assert order == ["a-in", "a-out", "b-in", "b-out"]  # never interleaved
    assert fake_redis.store == {}                        # lock released


async def test_lock_is_only_released_by_its_owner(fake_redis):
    async with cache.distributed_lock("k", ttl=5, wait=1):
        fake_redis.store["lock:k"] = "someone-else"       # lost the lock (expired and re-taken)
    assert fake_redis.store["lock:k"] == "someone-else"   # our release must not delete theirs


async def test_lock_proceeds_after_wait_rather_than_dropping_the_message(fake_redis):
    fake_redis.store["lock:busy"] = "other-instance"
    ran = []
    async with cache.distributed_lock("busy", ttl=5, wait=0.2):
        ran.append(True)
    assert ran == [True]
    assert fake_redis.store["lock:busy"] == "other-instance"  # never stole it


async def test_lock_works_without_redis(monkeypatch):
    monkeypatch.setattr(cache, "_client", None)
    monkeypatch.setattr(cache, "_local_locks", {})
    order = []

    async def w(n):
        async with cache.distributed_lock("same", wait=1):
            order.append(f"{n}-in")
            await asyncio.sleep(0.05)
            order.append(f"{n}-out")

    await asyncio.gather(w(1), w(2))
    assert order in (["1-in", "1-out", "2-in", "2-out"], ["2-in", "2-out", "1-in", "1-out"])


async def test_different_conversations_do_not_block_each_other(fake_redis):
    started = []

    async def w(key):
        async with cache.distributed_lock(key, ttl=5, wait=1):
            started.append(key)
            await asyncio.sleep(0.1)

    t0 = asyncio.get_event_loop().time()
    await asyncio.gather(w("wa:1:AAA"), w("wa:1:BBB"), w("wa:1:CCC"))
    assert asyncio.get_event_loop().time() - t0 < 0.25   # ran in parallel, not 0.3s serially


async def test_customer_message_limit(monkeypatch):
    monkeypatch.setattr(ratelimit, "_local", ratelimit._LocalCounters())
    monkeypatch.setattr(cache, "_client", None)
    results = [await ratelimit.allow("wa_customer", "39:9715", 3, 60) for _ in range(5)]
    assert [r[0] for r in results] == [True, True, True, False, False]
    assert results[3][1] == 4                      # the first rejected message is the one that gets the notice
    other = await ratelimit.allow("wa_customer", "39:9716", 3, 60)
    assert other[0] is True                        # another customer is unaffected


def test_ai_concurrency_cap_is_configured():
    from app.agents import runner

    assert settings.max_concurrent_ai_turns >= 1
    sem = runner._ai_slots()
    assert sem._value == settings.max_concurrent_ai_turns or sem._value <= settings.max_concurrent_ai_turns
