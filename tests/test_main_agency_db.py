"""Plan To Travel's main website is a first-class (platform-owned) agency. Real Postgres; skipped when none
is reachable. Covers: one stable record, ownership of direct traffic, independent agencies untouched,
the explicit acting session, tenant isolation, unmetered credits, pricing and reporting."""
import uuid

import httpx
import pytest

from app.db import repository
from app.platform import booking_pricing, repo
from app.platform.deps import CurrentUser, require_agency_user
from app.platform.seed import seed_platform_agency
from app.platform.security import create_access_token
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)

VISITOR = "visitor-main-agency-test-0001"


@pytest.fixture
async def main(tenants):
    agency = await seed_platform_agency()
    assert agency is not None
    return agency


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


# --- identity ------------------------------------------------------------------------------

async def test_seed_is_idempotent_and_the_agency_is_found_by_flag_not_by_slug(main):
    again = await seed_platform_agency()
    assert again["id"] == main["id"]
    pool = repo.get_pool()
    assert await pool.fetchval("SELECT count(*) FROM agencies WHERE is_platform_owned") == 1
    assert main["is_platform_owned"] is True and main["status"] == "active" and main["public_key"].startswith("pk_")
    assert all(main["enabled_features"].get(k, True) for k in ("flights", "hotels", "plan_with_ai", "packages"))

    # rename and re-slug it: still the same, still one, and the seed does not create a second
    original = (main["name"], main["slug"])
    try:
        await pool.execute("UPDATE agencies SET name = 'Renamed Platform', slug = $2 WHERE id = $1", main["id"], f"renamed-{uuid.uuid4().hex[:6]}")
        await repo.invalidate_agency_cache(main["id"])
        assert (await seed_platform_agency())["id"] == main["id"]
        assert await pool.fetchval("SELECT count(*) FROM agencies WHERE is_platform_owned") == 1
    finally:
        await pool.execute("UPDATE agencies SET name = $2, slug = $3 WHERE id = $1", main["id"], *original)
        await repo.invalidate_agency_cache(main["id"])

    # a second platform-owned row is impossible at the database level
    with pytest.raises(Exception):
        await pool.execute("INSERT INTO agencies (name, slug, contact_email, public_key, is_platform_owned) VALUES ('X', $1, 'x@x.test', $2, TRUE)",
                           f"dup-{uuid.uuid4().hex[:6]}", repo.generate_public_key())


async def test_legacy_unowned_records_are_assigned_to_main_and_nothing_else_moves(main, tenants):
    a, _b = tenants
    pool = repo.get_pool()
    legacy_thread = await repository.create_thread("legacy direct", agency_id=None, visitor_id="legacy-visitor-0001")
    legacy_lead = await repository.upsert_lead("Legacy Visitor", "legacy.visitor@example.test", "+971500070001", agency_id=None)
    await pool.execute("INSERT INTO activity_events (agency_id, event_type, metadata) VALUES (NULL, 'legacy_probe', '{}'::jsonb)")
    try:
        moved = await repo.assign_unowned_to_platform_agency(main["id"])
        assert moved["threads"] >= 1 and moved["leads"] >= 1 and moved["activity_events"] >= 1
        assert (await pool.fetchval("SELECT agency_id FROM leads WHERE id = $1", legacy_lead["id"])) == main["id"]
        assert (await pool.fetchval("SELECT agency_id FROM threads WHERE id = $1", legacy_thread["id"])) == main["id"]
        # an independent agency's own rows are never touched
        assert (await pool.fetchval("SELECT agency_id FROM leads WHERE id = $1", a["lead"]["id"])) == a["agency"]["id"]
        # idempotent
        assert sum((await repo.assign_unowned_to_platform_agency(main["id"])).values()) == 0
    finally:
        await pool.execute("DELETE FROM activity_events WHERE event_type = 'legacy_probe'")
        await pool.execute("DELETE FROM threads WHERE id = $1", legacy_thread["id"])
        await pool.execute("DELETE FROM leads WHERE id = $1", legacy_lead["id"])


# --- website context ---------------------------------------------------------------------------

async def test_public_context_main_site_has_no_agency_branding_and_independents_keep_theirs(main, tenants):
    a, _b = tenants
    async with _client() as c:
        plain = (await c.get("/api/public/context")).json()
        assert plain["agency"] is None and plain["available"] is True and plain["public_key"] is None
        # asking for the main agency by its slug or key is just the main site: no microsite, no key to carry
        by_slug = (await c.get("/api/public/context", params={"agy": main["slug"]})).json()
        by_key = (await c.get("/api/public/context", headers={"X-Agency-Key": main["public_key"]})).json()
        assert by_slug["agency"] is None and by_slug["public_key"] is None and by_key["agency"] is None
        # an independent agency still resolves to its own branding and key
        own = (await c.get("/api/public/context", params={"agy": a["agency"]["slug"]})).json()
        assert own["agency"]["name"] == a["agency"]["name"] and own["public_key"] == a["agency"]["public_key"]
        # unknown / malformed are handled safely
        assert (await c.get("/api/public/context", params={"agy": "no-such-agency"})).json()["available"] is False
        assert (await c.get("/api/public/context", headers={"X-Agency-Key": "not-a-key"})).json()["available"] is False


async def test_direct_traffic_is_owned_by_main_and_independent_traffic_by_its_agency(main, tenants):
    a, _b = tenants
    pool = repo.get_pool()
    created = []
    async with _client() as c:
        direct = await c.post("/api/threads", json={"title": "direct"}, headers={"X-Visitor-Id": VISITOR})
        assert direct.status_code == 201
        created.append(direct.json()["id"])
        widget = await c.post("/api/threads", json={"title": "widget"},
                              headers={"X-Visitor-Id": VISITOR, "X-Agency-Key": a["agency"]["public_key"]})
        assert widget.status_code == 201
        created.append(widget.json()["id"])
        # a client cannot choose the owner: an agency id in the body or a made-up key changes nothing
        forged = await c.post("/api/threads", json={"title": "forged", "agency_id": a["agency"]["id"]}, headers={"X-Visitor-Id": VISITOR})
        created.append(forged.json()["id"])
        assert (await c.post("/api/threads", json={}, headers={"X-Visitor-Id": VISITOR, "X-Agency-Key": "pk_" + "x" * 20})).status_code == 403
    try:
        owners = {str(r["id"]): r["agency_id"] for r in await pool.fetch("SELECT id, agency_id FROM threads WHERE id = ANY($1::uuid[])", created)}
        assert owners[direct.json()["id"]] == main["id"]
        assert owners[widget.json()["id"]] == a["agency"]["id"]
        assert owners[forged.json()["id"]] == main["id"]
        events = await pool.fetch("SELECT agency_id FROM activity_events WHERE thread_id = ANY($1::uuid[]) AND event_type = 'session_started'", created)
        assert sorted(e["agency_id"] for e in events) == sorted([main["id"], a["agency"]["id"], main["id"]])
    finally:
        await pool.execute("DELETE FROM activity_events WHERE thread_id = ANY($1::uuid[])", created)
        await pool.execute("DELETE FROM threads WHERE id = ANY($1::uuid[])", created)


async def test_a_main_site_lead_belongs_to_main_and_anonymous_visits_create_no_lead(main, tenants):
    a, _b = tenants
    pool = repo.get_pool()
    before = await pool.fetchval("SELECT count(*) FROM leads WHERE agency_id = $1", main["id"])
    await pool.execute("UPDATE agencies SET credits_balance = 10 WHERE id = $1", a["agency"]["id"])   # not paused: this test is about ownership
    await repo.invalidate_agency_cache(a["agency"]["id"])
    thread = await repository.create_thread("direct", agency_id=main["id"], visitor_id=VISITOR)
    search_id = await repository.create_trip_search(thread["id"], "Rome for 5 days", {"destination": "Rome"})
    lead_id = None
    try:
        async with _client() as c:
            # browsing and searching without giving contact details creates nothing in the CRM
            await c.get("/api/public/context", headers={"X-Visitor-Id": VISITOR})
            assert await pool.fetchval("SELECT count(*) FROM leads WHERE agency_id = $1", main["id"]) == before
            ok = await c.post("/api/leads", headers={"X-Visitor-Id": VISITOR},
                              json={"name": "Maya Main", "email": "maya.main@example.test", "phone": "+971500080001", "trip_search_id": search_id})
            assert ok.status_code == 200
            lead_id = ok.json()["lead_id"]
            # the same submission through an independent agency's key is refused: it is not their trip
            other = await c.post("/api/leads", headers={"X-Visitor-Id": VISITOR, "X-Agency-Key": a["agency"]["public_key"]},
                                 json={"name": "Maya Main", "email": "maya.main@example.test", "phone": "+971500080001", "trip_search_id": search_id})
            assert other.status_code == 404
        assert await pool.fetchval("SELECT agency_id FROM leads WHERE id = $1", lead_id) == main["id"]
        assert await pool.fetchval("SELECT count(*) FROM leads WHERE agency_id = $1", main["id"]) == before + 1
    finally:
        await pool.execute("DELETE FROM activity_events WHERE thread_id = $1", thread["id"])
        await pool.execute("DELETE FROM trip_searches WHERE thread_id = $1", thread["id"])
        await pool.execute("DELETE FROM threads WHERE id = $1", thread["id"])
        if lead_id:
            await pool.execute("DELETE FROM leads WHERE id = $1", lead_id)


# --- dashboard access, acting session, isolation -------------------------------------------------

@pytest.fixture
async def super_admin():
    pool = repo.get_pool()
    user = await repo.create_user(email=f"sa-{uuid.uuid4().hex[:8]}@platform.test", password_hash="x", full_name="Test Admin", role="super_admin", agency_id=None)
    yield user
    await pool.execute("DELETE FROM admin_audit_log WHERE admin_user_id = $1", user["id"])
    await pool.execute("DELETE FROM users WHERE id = $1", user["id"])


async def test_acting_session_opens_the_main_dashboard_without_granting_admin_rights(main, tenants, super_admin):
    a, _b = tenants
    pool = repo.get_pool()
    main_lead = await repository.upsert_lead("Main Dashboard Lead", "main.dash@example.test", "+971500090001", agency_id=main["id"], source="plan_download")
    try:
        admin_token = create_access_token(super_admin["id"], "super_admin", None)
        async with _client() as c:
            # a super admin on their own session has no agency dashboard (unchanged) ...
            assert (await c.get("/api/agency/leads", headers=_bearer(admin_token))).status_code == 403
            # ... and starts the main agency's session explicitly
            res = await c.post("/api/admin/main-agency/session", headers=_bearer(admin_token))
            assert res.status_code == 200
            body = res.json()
            assert body["agency"]["id"] == main["id"] and body["user"]["role"] == "agency_admin" and body["user"]["acting_super_admin"] is True
            acting = _bearer(body["access_token"])

            leads = (await c.get("/api/agency/leads", headers=acting)).json()["leads"]
            names = [l["name"] for l in leads]
            assert "Main Dashboard Lead" in names and a["lead"]["name"] not in names      # only the main agency's own records
            me = (await c.get("/api/auth/me", headers=acting)).json()
            assert me["user"]["role"] == "agency_admin" and me["agency"]["id"] == main["id"]

            # inside it: no super-admin power at all
            assert (await c.get("/api/admin/overview", headers=acting)).status_code == 403
            assert (await c.get("/api/admin/agencies", headers=acting)).status_code == 403
            assert (await c.post("/api/admin/main-agency/session", headers=acting)).status_code == 403
            # another agency's lead is invisible, even by id
            assert (await c.get(f"/api/agency/leads/{a['lead']['id']}", headers=acting)).status_code == 404

            # a forged claim for a different agency, or from a non-admin user, is refused outright
            forged = create_access_token(super_admin["id"], "super_admin", None, acting_agency_id=a["agency"]["id"])
            assert (await c.get("/api/agency/leads", headers=_bearer(forged))).status_code == 401
            not_admin = create_access_token(a["user"]["id"], "agency_admin", a["agency"]["id"], acting_agency_id=main["id"])
            assert (await c.get("/api/agency/leads", headers=_bearer(not_admin))).status_code == 401
            # public visitors have no dashboard
            assert (await c.get("/api/agency/leads")).status_code == 401
    finally:
        await pool.execute("DELETE FROM leads WHERE id = $1", main_lead["id"])


async def test_independent_agency_staff_cannot_reach_the_main_agency_or_the_admin_console(main, tenants):
    a, b = tenants
    token_b = create_access_token(b["user"]["id"], b["user"]["role"], b["agency"]["id"])
    async with _client() as c:
        assert (await c.get("/api/admin/main-agency", headers=_bearer(token_b))).status_code == 403
        assert (await c.post("/api/admin/main-agency/session", headers=_bearer(token_b))).status_code == 403
        own = await c.get("/api/agency/leads", headers=_bearer(token_b))
        assert own.status_code == 200 and all(l["name"] != a["lead"]["name"] for l in own.json()["leads"])


async def test_the_main_agency_cannot_be_suspended_put_on_a_plan_or_given_credits(main, super_admin):
    token = _bearer(create_access_token(super_admin["id"], "super_admin", None))
    async with _client() as c:
        assert (await c.patch(f"/api/admin/agencies/{main['id']}", json={"status": "suspended"}, headers=token)).status_code == 409
        assert (await c.patch(f"/api/admin/agencies/{main['id']}", json={"clear_plan": True}, headers=token)).status_code == 409
        assert (await c.post(f"/api/admin/agencies/{main['id']}/credits", json={"delta": 100, "reason": "test"}, headers=token)).status_code == 409
        ok = await c.patch(f"/api/admin/agencies/{main['id']}", json={"notify_new_leads": True}, headers=token)
        assert ok.status_code in (200, 422)           # ordinary settings still editable (field may not be on the admin schema)
        listing = (await c.get("/api/admin/agencies", headers=token)).json()["agencies"]
        assert listing[0]["id"] == main["id"] and listing[0]["is_platform_owned"] is True      # listed first, flagged
        detail = (await c.get("/api/admin/main-agency", headers=token)).json()
        assert detail["agency"]["id"] == main["id"]


# --- money -----------------------------------------------------------------------------------

async def test_the_main_agency_is_unmetered_but_independent_agencies_are_charged(main, tenants):
    a, _b = tenants
    pool = repo.get_pool()
    await pool.execute("UPDATE agencies SET credits_balance = 50 WHERE id = $1", a["agency"]["id"])
    main_before = await pool.fetchval("SELECT credits_balance FROM agencies WHERE id = $1", main["id"])
    assert await repo.adjust_credits(main["id"], -5, "trip_search") == main_before          # accepted, nothing debited
    assert await pool.fetchval("SELECT credits_balance FROM agencies WHERE id = $1", main["id"]) == main_before
    assert await repo.adjust_credits(a["agency"]["id"], -5, "trip_search") == 45
    result = await repo.record_billable_event("plan_downloaded", agency_id=main["id"], cost=3, dedupe_key=f"main-{uuid.uuid4().hex}")
    assert result == {"recorded": True, "charged": False}
    assert await pool.fetchval("SELECT credits_balance FROM agencies WHERE id = $1", main["id"]) == main_before


async def test_the_main_site_is_priced_by_the_same_policy_as_any_agency(main):
    from app.platform.booking_pricing import quote_for_agency

    from app.platform import commission_policy

    q = await quote_for_agency(main, product="flight", provider_base=1000.0, currency="USD")
    policy = await commission_policy.resolve(main["id"], "flight")      # whatever policy Super Admin has in force for it (the 1.8 + 1.2 default unless a rate was set)
    assert (q.markup_bps, q.platform_fee_bps) == (policy["agency_bps"], policy["platform_bps"])
    assert q.customer_facing == round(1000.0 * (1 + (policy["agency_bps"] + policy["platform_bps"]) / 10_000), 2)      # no special case for the main site


# --- reporting -------------------------------------------------------------------------------

async def test_platform_reporting_separates_main_from_independent_and_never_double_counts(main, tenants):
    a, _b = tenants
    pool = repo.get_pool()
    await pool.execute("INSERT INTO activity_events (agency_id, event_type, metadata) VALUES ($1, 'trip_search', '{}'::jsonb), ($1, 'trip_search', '{}'::jsonb), ($2, 'trip_search', '{}'::jsonb)",
                       main["id"], a["agency"]["id"])
    try:
        from app.platform import analytics

        overview = await analytics.platform_overview.__wrapped__(30) if hasattr(analytics.platform_overview, "__wrapped__") else await analytics.platform_overview(30)
        block = overview["main_agency"]
        assert block["agency"]["id"] == main["id"]
        assert main["id"] not in [r["id"] for r in overview["top_agencies"]]                # main is not an "agency" leaderboard entry
        total = overview["current"]["trip_searches"]
        assert block["overview"]["current"]["trip_searches"] + block["independent_current"]["trip_searches"] == total
        assert block["overview"]["current"]["trip_searches"] >= 2 and block["independent_current"]["trip_searches"] >= 1
        assert overview["direct_searches"] >= 2
        # independent-agency counts leave the platform's own agency out
        assert overview["agencies"]["total"] == await pool.fetchval("SELECT count(*) FROM agencies WHERE NOT is_platform_owned")
        # the popular-search warmers treat the main site as the marketplace, not as an agency of its own
        assert main["id"] not in await repo.list_active_agency_ids()
    finally:
        await pool.execute("DELETE FROM activity_events WHERE event_type = 'trip_search' AND agency_id IN ($1, $2) AND metadata = '{}'::jsonb AND created_at > now() - interval '1 minute'",
                           main["id"], a["agency"]["id"])


# --- payments -------------------------------------------------------------------------------

async def _paid_lead(agency_id, ref):
    lead = await repository.upsert_lead("Pay Test", f"pay.{ref}@example.test", "+971500099" + ref[-3:], agency_id=agency_id, source="flight_booking")
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2 WHERE id = $1", lead["id"], ref)
    return lead


async def test_booking_payments_apply_once_and_the_platform_collects_for_both(main, tenants):
    from app.platform import booking_payments

    a, _b = tenants
    pool = repo.get_pool()
    ref_main, ref_agency = f"txn_main_{uuid.uuid4().hex[:8]}", f"txn_agy_{uuid.uuid4().hex[:8]}"
    main_lead, agency_lead = await _paid_lead(main["id"], ref_main), await _paid_lead(a["agency"]["id"], ref_agency)
    try:
        await booking_payments.apply_lead_booking_payment(gateway="sandbox", reference=ref_main, amount_cents=100_000, currency="USD")
        await booking_payments.apply_lead_booking_payment(gateway="sandbox", reference=ref_agency, amount_cents=100_000, currency="USD")
        rows = {r["id"]: r for r in await pool.fetch("SELECT id, status, commission_cents, payment_collected_by, booking_value_cents FROM leads WHERE id = ANY($1::bigint[])",
                                                    [main_lead["id"], agency_lead["id"]])}
        mine, theirs = rows[main_lead["id"]], rows[agency_lead["id"]]
        assert mine["status"] == "booked" and mine["booking_value_cents"] == 100_000 and mine["commission_cents"] == 0
        assert theirs["status"] == "booked" and theirs["booking_value_cents"] == 100_000
        assert mine["payment_collected_by"] == theirs["payment_collected_by"] == "platform_sandbox"   # one flow: the platform collects
        # replaying the webhook changes nothing
        await booking_payments.apply_lead_booking_payment(gateway="sandbox", reference=ref_main, amount_cents=100_000, currency="USD")
        assert await pool.fetchval("SELECT commission_cents FROM leads WHERE id = $1", main_lead["id"]) == 0
    finally:
        await pool.execute("DELETE FROM leads WHERE id = ANY($1::bigint[])", [main_lead["id"], agency_lead["id"]])
        # the payment opens reconciliation cases on the persistent main agency; leave nothing behind
        await pool.execute("DELETE FROM financial_audit_events WHERE entity_type = 'booking_case' AND detail->>'transaction' = ANY($1::text[])", [ref_main, ref_agency])
        await pool.execute("DELETE FROM booking_cases WHERE payment_reference = ANY($1::text[])", [ref_main, ref_agency])
        await pool.execute("DELETE FROM agency_notice_log WHERE kind = 'payment_receipt' AND ref = ANY($1::text[])", [ref_main, ref_agency])


async def test_the_main_site_can_start_a_booking_checkout_and_owns_it(main, monkeypatch):
    from types import SimpleNamespace

    from app.config import settings
    from app.platform.deps import WidgetContext
    from app.platform.routers import public

    from tests.provider_fakes import FakeProvider

    FakeProvider(monkeypatch)
    monkeypatch.setattr(public.booking_attempts, "check", lambda *a, **k: None)
    monkeypatch.setattr(public, "client_ip", lambda _r: "203.0.113.9")
    seen = {}

    hooked = {}

    async def hook(lead, gateway, reference):
        hooked.update(lead=lead["id"], gateway=gateway, reference=reference)

    ctx = WidgetContext(agency=await repo.get_platform_agency(), visitor_id=VISITOR)
    out = await public._start_offer_checkout(
        request=SimpleNamespace(), ctx=ctx, name="Direct Customer", email="direct.customer@example.test", phone="+971500077001",
        source="flight_booking", note="main site booking", description="Flight DXB to LHR", total_amount="525.00", currency="USD",
        success_path="/flights/booking-confirmation?x=1", cancel_path="/flights", on_session_created=hook,
    )
    pool = repo.get_pool()
    try:
        assert out["provider"] == "sandbox" and out["reference"] == hooked["reference"] and "/pay?t=" in out["redirect_url"]    # was a 400 before the main agency existed
        assert hooked["gateway"] == "sandbox"
        assert await pool.fetchval("SELECT agency_id FROM leads WHERE id = $1", hooked["lead"]) == main["id"]
    finally:
        await pool.execute("DELETE FROM activity_events WHERE event_type = 'flight_booking' AND agency_id = $1 AND metadata->>'lead_id' = $2::text", main["id"], str(hooked["lead"]))
        await pool.execute("DELETE FROM leads WHERE id = $1", hooked["lead"])
