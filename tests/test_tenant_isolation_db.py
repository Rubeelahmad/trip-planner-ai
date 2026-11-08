"""Tenant isolation against the REAL database.

Two agencies, each with a lead, a WhatsApp conversation and a trip. Agency B
must not be able to read or change anything of agency A's — through the
repository layer, through the agency dashboard API, or through a trip
reference typed into WhatsApp. Skipped automatically when no Postgres is
reachable (CI without a database); every row it creates is removed afterwards.
"""
import uuid

import httpx
import pytest
import pytest_asyncio

from app.config import settings
from app.platform.deps import CurrentUser, require_agency_user

asyncpg = pytest.importorskip("asyncpg")


async def _db_reachable() -> bool:
    try:
        conn = await asyncpg.connect(settings.resolved_database_url, timeout=3)
        await conn.close()
        return True
    except Exception:  # noqa: BLE001
        return False


@pytest_asyncio.fixture
async def tenants():
    if not await _db_reachable():
        pytest.skip("no reachable Postgres for the DB-backed isolation tests")
    from app.db import repository
    from app.db.pool import close_pool, init_pool
    from app.platform import repo

    pool = await init_pool()
    tag = uuid.uuid4().hex[:8]
    made: dict = {"agencies": [], "threads": []}

    async def make_tenant(label: str) -> dict:
        agency, user = await repo.create_agency_with_owner(
            name=f"Isolation {label} {tag}", contact_email=f"{label}.{tag}@isolation.test", contact_phone=None, website=None,
            owner_email=f"owner-{label}-{tag}@isolation.test", owner_password_hash="x", owner_full_name=f"Owner {label}",
            status="active",
        )
        made["agencies"].append(agency["id"])
        # Many tests assume the default agency markup of 0 %. A developer's database may have a global markup set by the Super Admin; pin an
        # explicit 0 % for this test agency so those tests do not depend on it (a fresh database has none, so nothing is added there).
        if await pool.fetchval("SELECT 1 FROM commission_policies WHERE agency_id IS NULL AND model = 'agency_markup' AND status = 'active' "
                               "AND effective_to IS NULL AND platform_bps > 0 LIMIT 1"):
            await pool.execute(
                "INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, reason, created_by_email, model) "
                "VALUES ($1, 'all', 0, 0, 'supplier_total', 'test isolation from a global markup', 'tests', 'agency_markup')", agency["id"])
        thread = await repository.create_thread(f"WhatsApp — {label}", agency_id=agency["id"], visitor_id=f"wa-{label}{tag}")
        made["threads"].append(thread["id"])
        lead = await repository.upsert_lead(f"Customer {label}", f"cust-{label}-{tag}@isolation.test", f"+9715000{tag[:5]}{label}",
                                            agency_id=agency["id"], source="whatsapp")
        conv = await repo.create_whatsapp_conversation(agency["id"], f"97150{tag[:6]}{label}", thread["id"], lead["id"], f"Customer {label}")
        search_id = await repository.create_trip_search(thread["id"], f"trip for {label}",
                                                        {"destination": f"City{label}", "start_date": "2026-11-01", "end_date": "2026-11-05"})
        await repository.update_trip_search(search_id, status="completed")
        ref = (await repository.get_trip_search(search_id))["public_ref"]
        return {"agency": agency, "user": user, "thread": thread, "lead": lead, "conv": conv, "search_id": search_id, "ref": ref}

    a, b = await make_tenant("A"), await make_tenant("B")
    try:
        yield a, b
    finally:
        for tid in made["threads"]:
            await pool.execute("DELETE FROM trip_searches WHERE thread_id = $1", tid)
            await pool.execute("DELETE FROM messages WHERE thread_id = $1", tid)
        await pool.execute("DELETE FROM whatsapp_conversations WHERE agency_id = ANY($1::bigint[])", made["agencies"])
        await pool.execute("DELETE FROM leads WHERE agency_id = ANY($1::bigint[])", made["agencies"])
        await pool.execute("DELETE FROM threads WHERE agency_id = ANY($1::bigint[])", made["agencies"])
        await pool.execute("DELETE FROM users WHERE agency_id = ANY($1::bigint[])", made["agencies"])
        await pool.execute("DELETE FROM agencies WHERE id = ANY($1::bigint[])", made["agencies"])
        await close_pool()


# --- repository layer ------------------------------------------------------------------

async def test_repository_never_returns_another_agencys_lead_or_conversation(tenants):
    from app.platform import repo

    a, b = tenants
    assert await repo.get_agency_lead(b["agency"]["id"], a["lead"]["id"]) is None
    assert await repo.get_whatsapp_conversation_by_lead(b["agency"]["id"], a["lead"]["id"]) is None
    assert await repo.get_whatsapp_conversation(b["agency"]["id"], a["conv"]["wa_id"]) is None
    assert (await repo.get_agency_lead(a["agency"]["id"], a["lead"]["id"]))["id"] == a["lead"]["id"]  # control: A still sees its own


async def test_another_agency_cannot_take_over_or_hand_back_a_conversation(tenants):
    from app.platform import repo

    a, b = tenants
    assert await repo.set_whatsapp_conversation_takeover(b["agency"]["id"], a["lead"]["id"], True) is None
    after = await repo.get_whatsapp_conversation_by_lead(a["agency"]["id"], a["lead"]["id"])
    assert after["human_takeover"] is False


# --- dashboard API ------------------------------------------------------------------------

def _client_as(user: dict):
    from app.main import app

    fake = CurrentUser(id=user["id"], email=user["email"], full_name=user["full_name"], role="agency_admin", agency_id=user["agency_id"])
    app.dependency_overrides[require_agency_user] = lambda: fake
    return app, httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_dashboard_api_returns_404_for_another_agencys_lead(tenants):
    a, b = tenants
    app, client = _client_as(b["user"])
    try:
        async with client:
            lead_id = a["lead"]["id"]
            assert (await client.get(f"/api/agency/leads/{lead_id}/whatsapp")).status_code == 404
            assert (await client.post(f"/api/agency/leads/{lead_id}/whatsapp/resume-ai")).status_code == 404
            assert (await client.post(f"/api/agency/leads/{lead_id}/whatsapp/reply", json={"text": "hi"})).status_code in (404, 422)
            assert (await client.get(f"/api/agency/leads/{lead_id}")).status_code == 404
            own = await client.get(f"/api/agency/leads/{b['lead']['id']}/whatsapp")
            assert own.status_code == 200 and own.json()["wa_id"] == b["conv"]["wa_id"]  # control
    finally:
        app.dependency_overrides.pop(require_agency_user, None)


async def test_handoff_summary_is_only_visible_to_its_own_agency(tenants):
    from app.platform import repo

    a, b = tenants
    await repo.set_whatsapp_conversation_takeover(a["agency"]["id"], a["lead"]["id"], True)
    await repo.set_whatsapp_conversation_handoff(a["conv"]["id"], {"why": "secret-reason-for-A", "customer": {}, "trip": {}}, "customer_requested")
    app, client = _client_as(b["user"])
    try:
        async with client:
            r = await client.get(f"/api/agency/leads/{a['lead']['id']}/whatsapp")
            assert r.status_code == 404 and "secret-reason-for-A" not in r.text
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
    app, client = _client_as(a["user"])
    try:
        async with client:
            mine = await client.get(f"/api/agency/leads/{a['lead']['id']}/whatsapp")
            assert mine.status_code == 200 and mine.json()["handoff_summary"]["why"] == "secret-reason-for-A"
    finally:
        app.dependency_overrides.pop(require_agency_user, None)


# --- trip references typed into WhatsApp ------------------------------------------------------

async def test_a_trip_reference_only_opens_on_its_own_conversation(tenants, monkeypatch):
    from app.platform.routers import whatsapp as wa

    a, b = tenants
    sent: list[str] = []

    async def capture(channel, wa_id, *, kind, text=None, payload=None):
        sent.append(text or kind)

    async def noop(*_a, **_k):
        return None

    monkeypatch.setattr(wa, "_send_reply_via_channel", capture)
    monkeypatch.setattr(wa.repo, "set_whatsapp_conversation_awaiting_reference", noop)
    # B types A's reference on B's own chat.
    await wa._resolve_edit_reference(b["conv"], {}, b["agency"]["id"], b["conv"]["wa_id"], f"my trip is {a['ref']}")
    assert sent and "couldn't find that trip" in sent[-1] and f"City{'A'}" not in sent[-1]
    # Control: B types B's own reference.
    sent.clear()

    async def no_restore(*_a, **_k):
        return False

    monkeypatch.setattr(wa, "_make_trip_active", no_restore)
    await wa._resolve_edit_reference(b["conv"], {}, b["agency"]["id"], b["conv"]["wa_id"], b["ref"])
    assert sent and "Found it" in sent[-1] and "CityB" in sent[-1]


async def test_my_trips_list_only_contains_the_conversations_own_trips(tenants):
    from app.db import repository

    a, b = tenants
    mine = await repository.list_thread_trip_searches(b["thread"]["id"])
    assert [t["public_ref"] for t in mine] == [b["ref"]]
    assert a["ref"] not in [t["public_ref"] for t in mine]
