"""The Super Admin's notification bell: every request that needs the platform team is recorded, pushed live, kept until dismissed, counted
accurately, and only the Super Admin can see or dismiss it. Real Postgres."""
import uuid

import httpx
import pytest

from app.config import settings
from app.platform import admin_alerts, notifications, repo, ws_manager
from app.platform.security import create_access_token
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_tenant_isolation_db import tenants  # noqa: F401


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _auth(t, role="agency_admin"):
    return {"Authorization": f"Bearer {create_access_token(t['user']['id'], role, t['agency']['id'])}"}


def _admin(sa):
    return {"Authorization": f"Bearer {create_access_token(sa['id'], 'super_admin', None)}"}


@pytest.fixture
async def super_admin(tenants):   # the tenants fixture also initialises the database pool
    user = await borrow_super_admin(uuid.uuid4().hex[:8])
    yield user
    await repo.get_pool().execute("DELETE FROM admin_notifications WHERE ref_key LIKE 'test:%' OR kind LIKE 'test_%'")
    await return_super_admin(user)


@pytest.fixture
def pushed(monkeypatch):
    events = []

    async def fake_broadcast(agency_id, event):
        events.append((agency_id, event))

    monkeypatch.setattr(ws_manager.manager, "broadcast", fake_broadcast)
    return events


async def _baseline() -> int:
    return await admin_alerts.count_active()


async def test_an_alert_is_saved_pushed_live_and_counted(super_admin, pushed):
    before = await _baseline()
    ref = f"test:{uuid.uuid4().hex}"
    item = await admin_alerts.raise_alert(kind="test_kind", title="Something needs you", body="Details", link="/admin/agencies/1", ref_key=ref)
    assert item and item["title"] == "Something needs you"
    assert await _baseline() == before + 1
    channel, event = pushed[-1]
    assert channel == admin_alerts.PLATFORM_CHANNEL == 0 and event["type"] == "admin_notification"
    assert event["notification"]["id"] == item["id"] and event["count"] == before + 1


async def test_the_same_event_twice_is_one_alert(super_admin, pushed):
    ref = f"test:{uuid.uuid4().hex}"
    first = await admin_alerts.raise_alert(kind="test_kind", title="Once", ref_key=ref)
    second = await admin_alerts.raise_alert(kind="test_kind", title="Once", ref_key=ref)
    assert first is not None and second is None


async def test_an_alert_stays_until_dismissed_and_the_count_follows(super_admin, pushed):
    a = await admin_alerts.raise_alert(kind="test_kind", title="A", ref_key=f"test:{uuid.uuid4().hex}")
    b = await admin_alerts.raise_alert(kind="test_kind", title="B", ref_key=f"test:{uuid.uuid4().hex}")
    async with _client() as c:
        listed = (await c.get("/api/admin/notifications", headers=_admin(super_admin))).json()
        ids = [i["id"] for i in listed["items"]]
        assert a["id"] in ids and b["id"] in ids and ids.index(b["id"]) < ids.index(a["id"])          # newest first
        again = (await c.get("/api/admin/notifications", headers=_admin(super_admin))).json()
        assert again["count"] == listed["count"]                                                      # reading does not clear anything
        done = await c.post(f"/api/admin/notifications/{a['id']}/dismiss", headers=_admin(super_admin))
        assert done.status_code == 200 and done.json()["count"] == listed["count"] - 1
        assert (await c.post(f"/api/admin/notifications/{a['id']}/dismiss", headers=_admin(super_admin))).status_code == 404   # already gone
        after = (await c.get("/api/admin/notifications", headers=_admin(super_admin))).json()
        assert a["id"] not in [i["id"] for i in after["items"]] and b["id"] in [i["id"] for i in after["items"]]
    assert pushed[-1][1]["type"] == "admin_notification_count"                                        # other open tabs are told the new number


async def test_dismiss_all_clears_the_bell(super_admin, pushed):
    # The test database is the developer's own: remember what was waiting and put it back, so running the tests never wipes real alerts.
    waiting = [i["id"] for i in (await admin_alerts.list_active(500))[0]]
    try:
        await admin_alerts.raise_alert(kind="test_kind", title="X", ref_key=f"test:{uuid.uuid4().hex}")
        async with _client() as c:
            r = await c.post("/api/admin/notifications/dismiss-all", headers=_admin(super_admin))
            assert r.status_code == 200 and r.json()["count"] == 0
            assert (await c.get("/api/admin/notifications", headers=_admin(super_admin))).json() == {"items": [], "count": 0}
    finally:
        if waiting:
            await repo.get_pool().execute("UPDATE admin_notifications SET dismissed_at = NULL, dismissed_by = NULL WHERE id = ANY($1::bigint[])", waiting)


async def test_only_the_super_admin_can_read_or_dismiss(tenants, super_admin):
    a, _ = tenants
    item = await admin_alerts.raise_alert(kind="test_kind", title="Secret", ref_key=f"test:{uuid.uuid4().hex}")
    async with _client() as c:
        assert (await c.get("/api/admin/notifications")).status_code in (401, 403)
        assert (await c.get("/api/admin/notifications", headers=_auth(a))).status_code == 403
        assert (await c.get("/api/admin/notifications", headers=_auth(a, "agency_agent"))).status_code == 403
        assert (await c.post(f"/api/admin/notifications/{item['id']}/dismiss", headers=_auth(a))).status_code == 403
        assert (await c.post("/api/admin/notifications/dismiss-all", headers=_auth(a))).status_code == 403
    still = await repo.get_pool().fetchval("SELECT dismissed_at FROM admin_notifications WHERE id = $1", item["id"])
    assert still is None


async def test_an_agency_whatsapp_request_alerts_the_admin_even_without_email(tenants, super_admin, pushed, monkeypatch):
    a, _ = tenants
    monkeypatch.setattr(settings, "smtp_host", "")                       # no mail configured: the bell must still ring
    await repo.get_pool().execute("DELETE FROM whatsapp_setup_requests WHERE agency_id = $1", a["agency"]["id"])
    req = await repo.create_whatsapp_setup_request(a["agency"]["id"], "Please connect +971 50 000 0000")
    before = await _baseline()
    await notifications.notify_whatsapp_setup_requested(req)
    await notifications.notify_whatsapp_setup_requested(req)             # a repeat is the same alert
    assert await _baseline() == before + 1
    items, _ = await admin_alerts.list_active()
    mine = next(i for i in items if i["kind"] == "whatsapp_request" and i["agency_id"] == a["agency"]["id"])
    assert "Please connect" in mine["body"] and mine["link"] == f"/admin/agencies/{a['agency']['id']}#whatsapp"
    await repo.get_pool().execute("DELETE FROM admin_notifications WHERE id = $1", mine["id"])
    await repo.get_pool().execute("DELETE FROM whatsapp_setup_requests WHERE agency_id = $1", a["agency"]["id"])


async def test_signup_demo_and_contact_requests_each_raise_one_alert(tenants, super_admin, pushed, monkeypatch):
    a, _ = tenants
    monkeypatch.setattr(settings, "smtp_host", "")
    uid = uuid.uuid4().int % 10**9
    before = await _baseline()
    await notifications.notify_agency_signup({"id": a["agency"]["id"], "name": "Newco", "contact_email": "owner@newco.test"})
    await notifications.notify_demo_request({"id": uid, "name": "Sara", "email": "s@x.test", "agency_name": "Sara Travel", "phone": "1", "preferred_at": None})
    await notifications.notify_contact_message({"id": uid, "name": "Omar", "email": "o@x.test", "message": "Hello there, we want a demo"})
    assert await _baseline() == before + 3
    items, _ = await admin_alerts.list_active()
    kinds = {i["kind"] for i in items}
    assert {"agency_signup", "demo_request", "contact_message"} <= kinds
    await repo.get_pool().execute("DELETE FROM admin_notifications WHERE ref_key IN ($1, $2, $3)", f"agency_signup:{a['agency']['id']}", f"demo:{uid}", f"contact:{uid}")


async def test_only_actionable_booking_events_ring_the_bell(super_admin, pushed):
    booking = {"public_ref": f"PTT-T{uuid.uuid4().hex[:6]}", "customer": {"name": "Sam"}, "currency": "USD", "total_minor": 12345, "agency_id": None}
    before = await _baseline()
    await admin_alerts.booking_needs_attention(booking, "paid")                       # good news: e-mail only
    await admin_alerts.booking_needs_attention(booking, "supplier_confirmed")
    assert await _baseline() == before
    await admin_alerts.booking_needs_attention(booking, "supplier_manual_review")
    await admin_alerts.booking_needs_attention(booking, "supplier_failed")
    assert await _baseline() == before + 2
    await repo.get_pool().execute("DELETE FROM admin_notifications WHERE ref_key LIKE $1", f"booking:{booking['public_ref']}:%")


async def test_the_catch_up_adds_pending_requests_once_and_never_revives_a_dismissed_one(tenants, super_admin, pushed):
    a, _ = tenants
    await repo.get_pool().execute("DELETE FROM whatsapp_setup_requests WHERE agency_id = $1", a["agency"]["id"])
    req = await repo.create_whatsapp_setup_request(a["agency"]["id"], "from before the bell existed")
    key = f"whatsapp_request:{req['id']}"
    await repo.get_pool().execute("DELETE FROM admin_notifications WHERE ref_key = $1", key)
    await admin_alerts.backfill_pending()
    items, _ = await admin_alerts.list_active()
    mine = [i for i in items if i["kind"] == "whatsapp_request" and i["agency_id"] == a["agency"]["id"]]
    assert len(mine) == 1
    await admin_alerts.backfill_pending()                                           # running it again adds nothing
    items, _ = await admin_alerts.list_active()
    assert len([i for i in items if i["kind"] == "whatsapp_request" and i["agency_id"] == a["agency"]["id"]]) == 1
    await admin_alerts.dismiss(mine[0]["id"], super_admin["id"])
    await admin_alerts.backfill_pending()                                           # a dismissed alert stays dismissed
    items, _ = await admin_alerts.list_active()
    assert not [i for i in items if i["kind"] == "whatsapp_request" and i["agency_id"] == a["agency"]["id"]]
    await repo.get_pool().execute("DELETE FROM admin_notifications WHERE ref_key = $1", key)
    await repo.get_pool().execute("DELETE FROM whatsapp_setup_requests WHERE agency_id = $1", a["agency"]["id"])
