"""The platform fee policy: only a Super Admin sets it, agencies can only read it, it is effective-dated and audited, and a booking
keeps the rate it was quoted at. (The module and file keep the old name; agency commission is retired.) Real Postgres; nothing is charged."""
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.platform import commission_policy, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.security import create_access_token
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_tenant_isolation_db import tenants  # noqa: F401


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _auth(t, role="agency_admin"):
    return {"Authorization": f"Bearer {create_access_token(t['user']['id'], role, t['agency']['id'])}"}


@pytest.fixture
async def super_admin():
    user = await borrow_super_admin(uuid.uuid4().hex[:8])
    yield user
    await return_super_admin(user)


def _admin(sa):
    return {"Authorization": f"Bearer {create_access_token(sa['id'], 'super_admin', None)}"}


async def test_new_agencies_inherit_the_default_3_percent_fee_for_flights_and_hotels(tenants):
    a, b = tenants
    for tenant in (a, b):
        for product in ("flight", "hotel"):
            p = await commission_policy.resolve(tenant["agency"]["id"], product)
            assert (p["agency_bps"], p["platform_bps"], p["commission_base"], p["model"]) == (0, 300, "supplier_total", "platform_fee")


async def test_an_agency_traveller_pays_the_fee_and_the_default_agency_markup_is_zero(tenants):
    a, _ = tenants
    quote = await quote_for_agency(a["agency"], product="flight", provider_base=1000.0, currency="USD")
    # With no markup policy in force this is 0 %; a database where the Super Admin has set a global markup (a developer's does) expects that rate.
    global_bps = (await commission_policy.resolve(a["agency"]["id"], "flight", model="agency_markup"))["platform_bps"]
    expected_markup = round(1000.0 * global_bps / 10_000, 2)
    assert (quote.agency_markup, quote.platform_fee, quote.customer_facing) == (expected_markup, 30.0, 1030.0 + expected_markup)   # 1000 + markup + 3% platform fee
    assert quote.platform_fee_bps == 300 and quote.fee_owed == 0.0                                   # nothing is owed by the agency any more
    assert quote.policy_id is not None


async def test_an_agency_can_read_its_fee_but_there_is_no_way_to_change_it(tenants):
    a, _ = tenants
    async with _client() as c:
        view = (await c.get("/api/agency/commissions", headers=_auth(a))).json()
        assert view["editable"] is False and view["current"]["flight"]["platform_fee_bps"] == 300
        assert "reason" not in str(view["history"])                                              # internal notes stay internal
        for method in ("put", "post", "patch", "delete"):
            r = await c.request(method.upper(), "/api/agency/commissions", json={"platform_bps": 0}, headers=_auth(a))
            assert r.status_code in (404, 405)                                                   # the endpoint does not exist for an agency
            r = await c.request(method.upper(), "/api/agency/platform-fees", json={"platform_bps": 0}, headers=_auth(a))
            assert r.status_code in (404, 405)
        r = await c.patch("/api/agency/settings", json={"platform_fee_bps": 0, "platform_bps": 0, "booking_markup_bps": 0}, headers=_auth(a))
        assert r.status_code in (200, 422)
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["platform_bps"] == 300


async def test_only_a_super_admin_can_create_or_end_a_fee_policy(tenants, super_admin):
    a, _ = tenants
    body = {"agency_id": a["agency"]["id"], "product": "all", "platform_bps": 0, "reason": "try to cut it"}
    async with _client() as c:
        assert (await c.post("/api/admin/commission-policies", json=body)).status_code in (401, 403)                      # anonymous
        assert (await c.post("/api/admin/commission-policies", json=body, headers=_auth(a))).status_code == 403            # agency admin
        assert (await c.post("/api/admin/commission-policies", json=body, headers=_auth(a, "agency_agent"))).status_code == 403
        assert (await c.get("/api/admin/commission-policies", headers=_auth(a))).status_code == 403
        assert (await c.get("/api/admin/platform-fees/defaults", headers=_auth(a))).status_code == 403
        assert (await c.get(f"/api/admin/platform-fees/agencies/{a['agency']['id']}", headers=_auth(a))).status_code == 403
        assert (await c.post("/api/admin/commission-policies/1/end", json={}, headers=_auth(a))).status_code == 403
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["platform_bps"] == 300


async def test_company_a_1_percent_company_b_3_percent_company_c_splits_flight_and_hotel(tenants, super_admin):
    a, b = tenants
    ag_a, ag_b = a["agency"]["id"], b["agency"]["id"]
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=ag_a, product="all", agency_bps=0, platform_bps=100, reason="Company A 1%")
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=ag_b, product="flight", agency_bps=0, platform_bps=200, reason="Company C flights 2%")
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=ag_b, product="hotel", agency_bps=0, platform_bps=400, reason="Company C hotels 4%")
    qa = await quote_for_agency(a["agency"], product="flight", provider_base=1000.0, currency="EUR")
    assert qa.platform_fee == 10.0                                                                   # 1% of 1000
    qa_hotel = await quote_for_agency(a["agency"], product="hotel", provider_base=2000.0, currency="EUR")
    assert qa_hotel.platform_fee == 20.0                                                             # 1% of 2000
    qb_flight = await quote_for_agency(b["agency"], product="flight", provider_base=1000.0, currency="EUR")
    qb_hotel = await quote_for_agency(b["agency"], product="hotel", provider_base=1000.0, currency="EUR")
    assert (qb_flight.platform_fee, qb_hotel.platform_fee) == (20.0, 40.0)                           # different rates per product


async def test_changing_the_global_default_does_not_touch_an_agencys_custom_rate(tenants, super_admin):
    a, b = tenants
    ag_a = a["agency"]["id"]
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=ag_a, product="all", agency_bps=0, platform_bps=150, reason="Negotiated")
    glob = await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=None, product="all", agency_bps=0, platform_bps=250, reason="New default")
    try:
        assert (await commission_policy.resolve(ag_a, "flight"))["platform_bps"] == 150               # the custom rate survives
        assert (await commission_policy.resolve(b["agency"]["id"], "flight"))["platform_bps"] == 250  # everyone else follows the default
    finally:
        await repo.get_pool().execute("UPDATE commission_policies SET status = 'cancelled' WHERE id = $1", glob["id"])


async def test_a_policy_change_is_effective_dated_audited_and_history_is_the_table(tenants, super_admin):
    a, b = tenants
    ag = a["agency"]["id"]
    future = datetime.now(timezone.utc) + timedelta(days=7)
    async with _client() as c:
        made = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": ag, "product": "flight", "platform_bps": 180, "reason": "Contract renewal"})
        assert made.status_code == 201 and made.json()["platform_bps"] == 180 and made.json()["agency_bps"] == 0
        scheduled = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": ag, "product": "flight", "platform_bps": 120, "reason": "Next quarter", "effective_from": future.isoformat()})
        assert scheduled.status_code == 201
        listed = (await c.get("/api/admin/commission-policies", params={"agency_id": ag, "model": "platform_fee"}, headers=_admin(super_admin))).json()["policies"]
        states = {p["id"]: p["state"] for p in listed}
        assert states[made.json()["id"]] == "in_force" and states[scheduled.json()["id"]] == "scheduled"
        assert (await c.get("/api/agency/commissions", headers=_auth(a))).json()["current"]["flight"]["platform_fee_bps"] == 180   # the agency sees it, read-only
        assert (await c.get("/api/agency/commissions", headers=_auth(b))).json()["current"]["flight"]["platform_fee_bps"] == 300   # another agency is unaffected
        config = (await c.get(f"/api/admin/platform-fees/agencies/{ag}", headers=_admin(super_admin))).json()
        assert config["current"]["flight"]["rate_bps"] == 180 and config["current"]["flight"]["uses_default"] is False
        assert config["current"]["hotel"]["uses_default"] is True and config["current"]["flight"]["set_by"]
    assert (await commission_policy.resolve(ag, "flight"))["platform_bps"] == 180                       # the scheduled one is not in force yet
    assert (await commission_policy.resolve(ag, "flight", at=future + timedelta(days=1)))["platform_bps"] == 120
    assert (await commission_policy.resolve(ag, "hotel"))["platform_bps"] == 300                         # the flight policy does not touch hotels
    audits = await repo.get_pool().fetch("SELECT action, details FROM admin_audit_log WHERE agency_id = $1 AND action LIKE 'commission_policy.%' ORDER BY id", ag)
    assert [r["action"] for r in audits] == ["commission_policy.create", "commission_policy.create"]


async def test_policy_input_is_validated_on_the_server(tenants, super_admin):
    a, _ = tenants
    ag = a["agency"]["id"]
    async with _client() as c:
        post = lambda **kw: c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={"agency_id": ag, "product": "all", "platform_bps": 100, "reason": "x y z", **kw})
        assert (await post(platform_bps=-1)).status_code == 422                                           # negative rates are refused
        assert (await post(platform_bps=5001)).status_code == 422                                         # the model's own cap
        assert (await post(platform_bps=1500)).status_code == 422                                         # above the engine's configured cap
        assert (await post(agency_bps=100)).status_code == 422                                            # an agency can no longer be given a commission
        assert (await post(reason="")).status_code == 422                                                 # a reason is required
        assert (await post(commission_base="everything")).status_code == 422
        assert (await post(effective_from=(datetime.now(timezone.utc) - timedelta(days=2)).isoformat())).status_code == 422   # never retroactive
        assert (await post(effective_to=(datetime.now(timezone.utc) + timedelta(days=1)).isoformat(), effective_from=(datetime.now(timezone.utc) + timedelta(days=2)).isoformat())).status_code == 422
        assert (await post(agency_id=999999999)).status_code == 404
        assert (await post(agency_id=None, is_exemption=True)).status_code == 422                          # an exemption is for one agency
        assert (await post(model="direct_markup")).status_code == 422                                      # the direct markup is not an agency setting


async def test_an_exemption_and_the_fee_base_are_respected_by_new_quotes(tenants, super_admin):
    a, b = tenants
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=60,
                                          is_exemption=True, reason="Launch partner")
    qa = await quote_for_agency(a["agency"], product="flight", provider_base=1000.0, currency="USD")
    qb = await quote_for_agency(b["agency"], product="flight", provider_base=1000.0, currency="USD")
    assert (qa.platform_fee_bps, qb.platform_fee_bps) == (60, 300)
    await commission_policy.create_policy(actor_id=None, actor_email="x", agency_id=b["agency"]["id"], product="flight", agency_bps=0, platform_bps=300,
                                          commission_base="supplier_base_excl_tax", reason="Fee on the base fare only")
    q = await quote_for_agency(b["agency"], product="flight", provider_base=1000.0, currency="USD", supplier_tax=200.0)
    assert q.breakdown.commission_base_minor == 80_000 and q.breakdown.platform_commission_minor == 2400
    hotel = await quote_for_agency(b["agency"], product="hotel", provider_base=1000.0, currency="USD", supplier_tax=200.0)
    assert hotel.breakdown.commission_base_minor == 100_000                                                # the flight policy does not cover hotels


async def test_direct_bookings_use_their_own_markup_and_never_an_agency_fee(tenants, super_admin):
    a, _ = tenants
    platform = await repo.get_platform_agency()
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=50, reason="A is cheap")
    direct = await quote_for_agency(platform, product="flight", provider_base=1000.0, currency="USD")
    assert (direct.fee_owed, direct.platform_fee, direct.customer_facing) == (0.0, 30.0, 1030.0)    # the traveller pays the 3% direct markup; no agency fee exists
    assert direct.markup_bps == 0                                                                    # and no agency commission


async def test_a_policy_can_be_ended_but_the_last_global_policy_cannot(tenants, super_admin):
    a, _ = tenants
    p = await commission_policy.create_policy(actor_id=None, actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=10, reason="temporary")
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["platform_bps"] == 10
    await commission_policy.end_policy(p["id"], actor_id=None, reason="done")
    assert (await commission_policy.resolve(a["agency"]["id"], "flight"))["platform_bps"] == 300       # falls back to the global policy
    glob = await repo.get_pool().fetchval("SELECT id FROM commission_policies WHERE model = 'platform_fee' AND agency_id IS NULL AND status = 'active' AND effective_to IS NULL ORDER BY id LIMIT 1")
    others = await repo.get_pool().fetchval("SELECT count(*) FROM commission_policies WHERE model = 'platform_fee' AND agency_id IS NULL AND status = 'active' AND id <> $1 AND effective_to IS NULL", glob)
    if others == 0:
        with pytest.raises(commission_policy.PolicyError):
            await commission_policy.end_policy(glob, actor_id=None, reason="oops")
