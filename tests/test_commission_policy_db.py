"""The centralised commission policy: only a Super Admin sets it, agencies can only read it, it is effective-dated and audited, and a
booking keeps the rates it was quoted at. Real Postgres; nothing is charged."""
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.platform import commission_policy, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.security import create_access_token
from tests.test_tenant_isolation_db import tenants  # noqa: F401


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _auth(t, role="agency_admin"):
    return {"Authorization": f"Bearer {create_access_token(t['user']['id'], role, t['agency']['id'])}"}


@pytest.fixture
async def super_admin():
    user = await repo.create_user(email=f"sa-{uuid.uuid4().hex[:8]}@platform.test", password_hash="x", full_name="Test Admin", role="super_admin", agency_id=None)
    yield user
    await repo.get_pool().execute("DELETE FROM admin_audit_log WHERE admin_user_id = $1", user["id"])
    await repo.get_pool().execute("DELETE FROM users WHERE id = $1", user["id"])


def _admin(sa):
    return {"Authorization": f"Bearer {create_access_token(sa['id'], 'super_admin', None)}"}


async def test_the_default_policy_is_1_8_agency_plus_1_2_platform_for_everyone(tenants):
    a, b = tenants
    for tenant in (a, b):
        for product in ("flight", "hotel"):
            p = await commission_policy.resolve(tenant["agency"]["id"], product)
            assert (p["agency_bps"], p["platform_bps"], p["commission_base"]) == (180, 120, "supplier_total")
    quote = await quote_for_agency(a["agency"], product="flight", provider_base=1000.0, currency="USD")
    assert (quote.agency_markup, quote.platform_fee, quote.customer_facing) == (18.0, 12.0, 1030.0)
    assert quote.policy_id is not None


async def test_an_agency_can_read_its_rates_but_there_is_no_way_to_change_them(tenants):
    a, _ = tenants
    async with _client() as c:
        view = (await c.get("/api/agency/commissions", headers=_auth(a))).json()
        assert view["editable"] is False and view["current"]["flight"]["combined_bps"] == 300
        assert "reason" not in str(view["history"])                                              # internal notes stay internal
        for method in ("put", "post", "patch", "delete"):
            r = await c.request(method.upper(), "/api/agency/commissions", json={"agency_bps": 0, "agency_commission_bps": 0}, headers=_auth(a))
            assert r.status_code in (404, 405)                                                   # the endpoint does not exist for an agency
        # and the settings endpoint ignores any rate smuggled into it
        r = await c.patch("/api/agency/settings", json={"agency_commission_bps": 0, "platform_commission_bps": 0, "booking_markup_bps": 0}, headers=_auth(a))
        assert r.status_code in (200, 422)
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["agency_bps"] == 180


async def test_only_a_super_admin_can_create_or_end_a_policy(tenants, super_admin):
    a, _ = tenants
    body = {"agency_id": a["agency"]["id"], "product": "all", "agency_bps": 0, "platform_bps": 0, "reason": "try to cut it"}
    async with _client() as c:
        assert (await c.post("/api/admin/commission-policies", json=body)).status_code in (401, 403)                      # anonymous
        assert (await c.post("/api/admin/commission-policies", json=body, headers=_auth(a))).status_code == 403            # agency admin
        assert (await c.post("/api/admin/commission-policies", json=body, headers=_auth(a, "agency_agent"))).status_code == 403
        assert (await c.get("/api/admin/commission-policies", headers=_auth(a))).status_code == 403
        assert (await c.post("/api/admin/commission-policies/1/end", json={}, headers=_auth(a))).status_code == 403
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["agency_bps"] == 180


async def test_a_policy_change_is_effective_dated_audited_and_history_is_the_table(tenants, super_admin):
    a, b = tenants
    ag = a["agency"]["id"]
    future = datetime.now(timezone.utc) + timedelta(days=7)
    async with _client() as c:
        made = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": ag, "product": "flight", "agency_bps": 100, "platform_bps": 80, "reason": "Contract renewal"})
        assert made.status_code == 201 and made.json()["agency_bps"] == 100
        scheduled = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": ag, "product": "flight", "agency_bps": 50, "platform_bps": 50, "reason": "Next quarter", "effective_from": future.isoformat()})
        assert scheduled.status_code == 201
        listed = (await c.get("/api/admin/commission-policies", params={"agency_id": ag}, headers=_admin(super_admin))).json()["policies"]
        states = {p["id"]: p["state"] for p in listed}
        assert states[made.json()["id"]] == "in_force" and states[scheduled.json()["id"]] == "scheduled"
        assert (await c.get("/api/agency/commissions", headers=_auth(a))).json()["current"]["flight"]["agency_bps"] == 100       # the agency sees it, read-only
        assert (await c.get("/api/agency/commissions", headers=_auth(b))).json()["current"]["flight"]["agency_bps"] == 180       # another agency is unaffected
    assert (await commission_policy.resolve(ag, "flight"))["agency_bps"] == 100                       # the scheduled one is not in force yet
    assert (await commission_policy.resolve(ag, "flight", at=future + timedelta(days=1)))["agency_bps"] == 50
    assert (await commission_policy.resolve(ag, "hotel"))["agency_bps"] == 180                         # the flight policy does not touch hotels
    audits = await repo.get_pool().fetch("SELECT action, details FROM admin_audit_log WHERE agency_id = $1 AND action LIKE 'commission_policy.%' ORDER BY id", ag)
    assert [r["action"] for r in audits] == ["commission_policy.create", "commission_policy.create"]


async def test_policy_input_is_validated_on_the_server(tenants, super_admin):
    a, _ = tenants
    ag = a["agency"]["id"]
    async with _client() as c:
        post = lambda **kw: c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={"agency_id": ag, "product": "all", "agency_bps": 100, "platform_bps": 100, "reason": "x y z", **kw})
        assert (await post(agency_bps=-1)).status_code == 422
        assert (await post(agency_bps=5001)).status_code == 422                                           # the model's own cap
        assert (await post(agency_bps=1500)).status_code == 422                                           # above the engine's configured cap
        assert (await post(reason="")).status_code == 422                                                 # a reason is required
        assert (await post(commission_base="everything")).status_code == 422
        assert (await post(effective_from=(datetime.now(timezone.utc) - timedelta(days=2)).isoformat())).status_code == 422   # never retroactive
        assert (await post(effective_to=(datetime.now(timezone.utc) + timedelta(days=1)).isoformat(), effective_from=(datetime.now(timezone.utc) + timedelta(days=2)).isoformat())).status_code == 422
        assert (await post(agency_id=999999999)).status_code == 404
        assert (await post(agency_id=None, is_exemption=True)).status_code == 422                          # an exemption is for one agency


async def test_an_exemption_and_the_commission_base_are_respected_by_new_quotes(tenants, super_admin):
    a, b = tenants
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=60,
                                          is_exemption=True, reason="Launch partner")
    qa = await quote_for_agency(a["agency"], product="flight", provider_base=1000.0, currency="USD")
    qb = await quote_for_agency(b["agency"], product="flight", provider_base=1000.0, currency="USD")
    assert (qa.markup_bps, qa.platform_fee_bps) == (0, 60) and (qb.markup_bps, qb.platform_fee_bps) == (180, 120)
    await commission_policy.create_policy(actor_id=None, actor_email="x", agency_id=b["agency"]["id"], product="flight", agency_bps=180, platform_bps=120,
                                          commission_base="supplier_base_excl_tax", reason="Commission the base fare only")
    q = await quote_for_agency(b["agency"], product="flight", provider_base=1000.0, currency="USD", supplier_tax=200.0)
    assert q.breakdown.commission_base_minor == 80_000 and q.breakdown.agency_commission_minor + q.breakdown.platform_commission_minor == 2400
    hotel = await quote_for_agency(b["agency"], product="hotel", provider_base=1000.0, currency="USD", supplier_tax=200.0)
    assert hotel.breakdown.commission_base_minor == 100_000                                                # the flight policy does not cover hotels


async def test_a_policy_can_be_ended_but_the_last_global_policy_cannot(tenants, super_admin):
    a, _ = tenants
    p = await commission_policy.create_policy(actor_id=None, actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=10, platform_bps=10, reason="temporary")
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["agency_bps"] == 10
    await commission_policy.end_policy(p["id"], actor_id=None, reason="done")
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["agency_bps"] == 180        # falls back to the global policy
    glob = await repo.get_pool().fetchval("SELECT id FROM commission_policies WHERE agency_id IS NULL AND status = 'active' AND effective_to IS NULL ORDER BY id LIMIT 1")
    others = await repo.get_pool().fetchval("SELECT count(*) FROM commission_policies WHERE agency_id IS NULL AND status = 'active' AND id <> $1 AND effective_to IS NULL", glob)
    if others == 0:
        with pytest.raises(commission_policy.PolicyError):
            await commission_policy.end_policy(glob, actor_id=None, reason="oops")
