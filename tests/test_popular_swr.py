"""The Popular Searches request path must never wait on the slow live-price
build (~20 Duffel/Stays searches, measured at 12-14s): it serves a fresh
cache hit, else the last known good bundle, else the bare cards — and
refreshes in the background. Fully offline: cache and builders are stubbed."""
import asyncio
import time

import pytest

from app.platform.routers import public as pub

SLOW_BUILD_SECONDS = 2.0


@pytest.fixture(autouse=True)
def stubbed(monkeypatch):
    store: dict = {}

    async def get_json(key):
        return store.get(key)

    async def set_json(key, value, ttl_seconds=None):
        store[key] = value

    async def acquire_lock(key, ttl):
        return True

    async def release_lock(key):
        return None

    async def rollups(agency_id):
        return (
            [{"origin": "DXB", "destination": "LHR", "searches": 9, "trending": True, "price_change_pct": None}],
            [{"city": "Paris", "searches": 5, "trending": False, "price_change_pct": None}],
            [{"origin": "DXB", "destination": "LHR", "searches": 2, "trending": False, "price_change_pct": None}],
        )

    builds = {"count": 0}

    async def slow_build(agency_id):
        builds["count"] += 1
        await asyncio.sleep(SLOW_BUILD_SECONDS)
        return {
            "flights": [{"origin": "DXB", "destination": "LHR", "cheapest": {"price": "100"}}],
            "hotels": [], "trips": [],
        }

    monkeypatch.setattr(pub.cache, "get_json", get_json)
    monkeypatch.setattr(pub.cache, "set_json", set_json)
    monkeypatch.setattr(pub.cache, "acquire_lock", acquire_lock)
    monkeypatch.setattr(pub.cache, "release_lock", release_lock)
    monkeypatch.setattr(pub, "_popular_rollups", rollups)
    monkeypatch.setattr(pub, "_build_popular_previews", slow_build)
    pub._popular_memory.clear()
    pub._popular_refreshing.clear()
    yield {"store": store, "builds": builds}
    pub._popular_memory.clear()
    pub._popular_refreshing.clear()


async def _drain():
    await asyncio.gather(*list(pub._popular_refresh_tasks), return_exceptions=True)


async def test_nothing_built_serves_cards_instantly_and_builds_in_background(stubbed):
    started = time.perf_counter()
    bundle, fresh = await pub._popular_bundle_for_request(None)
    elapsed = time.perf_counter() - started

    assert elapsed < SLOW_BUILD_SECONDS / 4  # never waited on the live fan-out
    assert fresh is False
    assert bundle["pending"] is True
    assert bundle["flights"][0]["origin"] == "DXB" and bundle["flights"][0]["cheapest"] is None

    await _drain()
    assert stubbed["builds"]["count"] == 1
    again, fresh_again = await pub._popular_bundle_for_request(None)
    assert fresh_again is True and again["pending"] is False
    assert again["flights"][0]["cheapest"] == {"price": "100"}


async def test_stale_bundle_is_served_immediately_while_refreshing(stubbed):
    _, stale_key = pub._popular_keys(None)
    stubbed["store"][stale_key] = {"flights": [{"origin": "AAA", "destination": "BBB", "cheapest": None}], "hotels": [], "trips": []}

    started = time.perf_counter()
    bundle, fresh = await pub._popular_bundle_for_request(None)
    assert time.perf_counter() - started < SLOW_BUILD_SECONDS / 4
    assert fresh is False and bundle["stale"] is True
    assert bundle["flights"][0]["origin"] == "AAA"

    await _drain()
    assert stubbed["builds"]["count"] == 1


async def test_concurrent_requests_trigger_only_one_background_build(stubbed):
    await asyncio.gather(*(pub._popular_bundle_for_request(None) for _ in range(25)))
    await _drain()
    assert stubbed["builds"]["count"] == 1


async def test_fresh_bundle_triggers_no_refresh(stubbed):
    await pub._store_popular_bundle(None, {"flights": [{"origin": "X", "destination": "Y", "cheapest": {"price": "1"}}], "hotels": [], "trips": []})
    bundle, fresh = await pub._popular_bundle_for_request(None)
    assert fresh is True
    await _drain()
    assert stubbed["builds"]["count"] == 0
