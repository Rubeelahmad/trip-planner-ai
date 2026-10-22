"""A hung Redis must cost one timeout, not one per cache call (it used to make every dashboard page take 6-10 s)."""
import pytest
from redis.exceptions import TimeoutError as RedisTimeout

from app.platform import cache


class _HungRedis:
    def __init__(self):
        self.calls = 0

    async def get(self, key):
        self.calls += 1
        raise RedisTimeout("Timeout reading from localhost:6379")

    async def set(self, *a, **k):
        self.calls += 1
        raise RedisTimeout("Timeout reading from localhost:6379")


async def test_one_failure_pauses_redis_for_every_later_call(monkeypatch):
    fake = _HungRedis()
    monkeypatch.setattr(cache, "_client", fake)
    monkeypatch.setattr(cache, "_connection_failed", False)
    monkeypatch.setattr(cache, "_down_until", 0.0)

    assert await cache.get_json("a") is None
    assert fake.calls == 1
    for _ in range(20):                      # all of these must skip Redis entirely
        assert await cache.get_json("b") is None
        await cache.set_json("c", {"x": 1})
    assert fake.calls == 1


async def test_redis_is_retried_after_the_pause(monkeypatch):
    fake = _HungRedis()
    monkeypatch.setattr(cache, "_client", fake)
    monkeypatch.setattr(cache, "_connection_failed", False)
    monkeypatch.setattr(cache, "_down_until", 0.0)
    await cache.get_json("a")
    monkeypatch.setattr(cache, "_down_until", 0.0)   # the 30 s pause is over
    await cache.get_json("a")
    assert fake.calls == 2
