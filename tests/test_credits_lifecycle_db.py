"""Credits as a lifecycle: what costs credits, the zero-credit clock, the emails, missed activity and the
plan-level fee and seat limits. Real Postgres; skipped when none is reachable."""
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.config import Settings, settings
from app.db import repository
from app.platform import booking_payments, credit_lifecycle, notifications, repo
from app.platform.booking_pricing import quote_booking
from app.platform.deps import CurrentUser, require_agency_user
from app.platform.seed import seed_platform_agency
from tests.test_tenant_isolation_db import _client_as, tenants  # noqa: F401  (fixture re-used)

pytestmark = pytest.mark.asyncio


async def _credits(agency_id: int) -> int:
    return await repo.get_pool().fetchval("SELECT credits_balance FROM agencies WHERE id = $1", agency_id)


async def _set(agency_id: int, credits: int, zero_days_ago: float | None = None):
    since = None if zero_days_ago is None else datetime.now(timezone.utc) - timedelta(days=zero_days_ago)
    await repo.get_pool().execute("UPDATE agencies SET credits_balance = $2, credits_zero_since = $3 WHERE id = $1", agency_id, credits, since)
    await repo.invalidate_agency_cache(agency_id)


@pytest.fixture
def emails(monkeypatch):
    """Capture every lifecycle email instead of sending it."""
    sent = []

    async def capture(agency, subject, text, html):
        sent.append((agency["id"], subject))
        return True

    monkeypatch.setattr(notifications, "_send_agency_email", capture)
    monkeypatch.setattr(type(settings), "smtp_enabled", property(lambda self: True))
    return sent


# --- what costs credits -------------------------------------------------------------------------

async def test_a_new_lead_costs_credits_once_and_never_for_the_platform_itself(tenants):
    a, _b = tenants
    main = await seed_platform_agency()
    await _set(a["agency"]["id"], 5)
    lead = await repository.upsert_lead("Bill Me", "bill.me@example.test", "+971500071001", agency_id=a["agency"]["id"], source="package_enquiry")
    try:
        assert lead["is_new"]
        await repo.bill_new_lead(a["agency"]["id"], lead)
        await repo.bill_new_lead(a["agency"]["id"], lead)                                     # same lead again: not charged twice
        assert await _credits(a["agency"]["id"]) == 5 - settings.credit_cost_lead
        again = await repository.upsert_lead("Bill Me", "bill.me@example.test", "+971500071001", agency_id=a["agency"]["id"], source="package_enquiry")
        await repo.bill_new_lead(a["agency"]["id"], again)                                    # a returning lead is not new
        assert await _credits(a["agency"]["id"]) == 5 - settings.credit_cost_lead
        before = await _credits(main["id"])
        mine = await repository.upsert_lead("Main Lead", "main.lead@example.test", "+971500071002", agency_id=main["id"], source="plan_download")
        await repo.bill_new_lead(main["id"], mine)
        assert await _credits(main["id"]) == before
    finally:
        await repo.get_pool().execute("DELETE FROM leads WHERE email IN ('bill.me@example.test', 'main.lead@example.test')")


async def test_a_booking_costs_credits_once_and_takes_only_what_is_left(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    await _set(ag, 3)                                                                         # less than credit_cost_booking
    await booking_payments._charge_booking_credits(ag, "flight-order:9001")
    await booking_payments._charge_booking_credits(ag, "flight-order:9001")                    # replay: once per booking
    assert await _credits(ag) == 0                                                            # drained, never negative
    row = await repo.get_agency(ag)
    assert row["credits_zero_since"] is not None                                              # the 30-day clock started at zero
    events = await repo.get_pool().fetch("SELECT metadata FROM activity_events WHERE event_type = 'booking_completed' AND agency_id = $1", ag)
    assert len(events) == 1 and events[0]["metadata"]["credits_charged"] == 3


async def test_the_zero_clock_starts_on_reaching_zero_and_a_top_up_clears_it(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    await _set(ag, 2)
    assert (await repo.get_agency(ag))["credits_zero_since"] is None
    await repo.adjust_credits(ag, -2, "trip_search")
    first = (await repo.get_agency(ag))["credits_zero_since"]
    assert first is not None
    await repo.charge_up_to(ag, 1, "trip_search")                                             # more usage at zero does not restart it
    assert str((await repo.get_agency(ag))["credits_zero_since"]) == str(first)
    await repo.adjust_credits(ag, 10, "invoice_paid")
    assert (await repo.get_agency(ag))["credits_zero_since"] is None


async def test_charge_up_to_follows_the_grace_rules(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    main = await seed_platform_agency()
    await _set(ag, 3)
    assert await repo.charge_up_to(ag, 1, "trip_search") == 1 and await _credits(ag) == 2
    await _set(ag, 0, zero_days_ago=3)
    assert await repo.charge_up_to(ag, 1, "trip_search") == 0                                 # in grace: allowed, nothing to take
    await _set(ag, 0, zero_days_ago=40)
    assert await repo.charge_up_to(ag, 1, "trip_search") is None                              # unpublished: refuse the work
    assert await repo.charge_up_to(main["id"], 1, "trip_search") == 0                         # the main site is always allowed, free


async def test_the_plan_sets_the_platform_fee_and_the_main_site_pays_none():
    base = dict(provider_base=1000.0, currency="USD", agency_markup_bps=500)
    assert quote_booking(**base).platform_fee == round(1000 * settings.booking_platform_fee_bps / 10_000, 2)
    assert quote_booking(**base, platform_fee_bps_override=150).platform_fee == 15.0
    assert quote_booking(**base, platform_fee_bps_override=0).platform_fee == 0
    assert quote_booking(**base, platform_owned=True, platform_fee_bps_override=150).platform_fee == 0


# --- the emails -------------------------------------------------------------------------------

async def test_zero_credit_emails_go_out_once_each_as_the_deadline_approaches(tenants, emails):
    a, _b = tenants
    ag = a["agency"]["id"]
    subjects = lambda: [s for i, s in emails if i == ag]
    start = datetime.now(timezone.utc)

    await _set(ag, 0, zero_days_ago=0.1)                                                      # credits just reached zero
    await credit_lifecycle.run_credit_lifecycle_sweep()
    await credit_lifecycle.run_credit_lifecycle_sweep()                                       # the hourly sweep again: nothing new
    assert len(subjects()) == 1 and "used up" in subjects()[0]

    # the same clock, later in time: only the nearest reminder is sent, once
    await credit_lifecycle._zero_credit_notices(start + timedelta(days=17))                  # 13 days left
    await credit_lifecycle._zero_credit_notices(start + timedelta(days=17))
    assert len(subjects()) == 2 and "unpublished soon" in subjects()[-1]
    await credit_lifecycle._zero_credit_notices(start + timedelta(days=24))                  # 6 days left
    assert len(subjects()) == 3
    await credit_lifecycle._zero_credit_notices(start + timedelta(days=24.5))                # still the 7-day step: nothing new
    assert len(subjects()) == 3
    await credit_lifecycle._zero_credit_notices(start + timedelta(days=29.3))                # under a day left
    assert len(subjects()) == 4

    await _set(ag, 0, zero_days_ago=31)                                                       # the grace is over
    await credit_lifecycle.run_credit_lifecycle_sweep()
    await credit_lifecycle.run_credit_lifecycle_sweep()
    assert "unpublished" in subjects()[-1] and sum("is now unpublished" in s for s in subjects()) == 1


async def test_an_email_that_fails_to_send_is_retried_by_the_next_sweep(tenants, monkeypatch):
    a, _b = tenants
    ag = a["agency"]["id"]
    attempts = []

    async def flaky(agency, subject, text, html):
        attempts.append(agency["id"])
        return len(attempts) > 1                                                              # the first attempt fails

    monkeypatch.setattr(notifications, "_send_agency_email", flaky)
    monkeypatch.setattr(type(settings), "smtp_enabled", property(lambda self: True))
    await _set(ag, 0, zero_days_ago=0.2)
    await credit_lifecycle.run_credit_lifecycle_sweep()
    await credit_lifecycle.run_credit_lifecycle_sweep()
    assert attempts.count(ag) == 2                                                            # tried again, then done
    await credit_lifecycle.run_credit_lifecycle_sweep()
    assert attempts.count(ag) == 2                                                            # and not a third time


async def test_agencies_at_zero_before_this_feature_get_a_fresh_30_days_not_an_instant_unpublish(tenants, emails):
    a, _b = tenants
    ag = a["agency"]["id"]
    await repo.get_pool().execute("UPDATE agencies SET credits_balance = 0, credits_zero_since = NULL WHERE id = $1", ag)
    await repo.invalidate_agency_cache(ag)
    assert (await repo.get_agency(ag))["credits_zero_since"] is None
    from app.platform.deps import service_state
    assert service_state(await repo.get_agency(ag)) == "grace"                                # no clock: never unpublished by surprise
    await credit_lifecycle.run_credit_lifecycle_sweep()
    row = await repo.get_agency(ag)
    assert row["credits_zero_since"] is not None and service_state(row) == "grace"


async def test_low_credit_warning_once_per_top_up_cycle(tenants, emails):
    a, _b = tenants
    ag = a["agency"]["id"]
    await _set(ag, settings.low_credit_threshold - 5)
    await credit_lifecycle.run_credit_lifecycle_sweep()
    await credit_lifecycle.run_credit_lifecycle_sweep()
    assert [s for i, s in emails if i == ag and "credits left" in s] and len([s for i, s in emails if i == ag and "credits left" in s]) == 1
    await _set(ag, 500)                                                                       # healthy: no warning
    n = len(emails)
    await credit_lifecycle.run_credit_lifecycle_sweep()
    assert len(emails) == n


async def test_renewal_invoice_is_created_and_emailed_before_the_period_ends(tenants, emails):
    a, _b = tenants
    ag = a["agency"]["id"]
    pool = repo.get_pool()
    plan = await repo.create_plan(code=f"renew-{uuid.uuid4().hex[:6]}", name="Renew Test", billing_type="monthly", price_cents=4900, included_credits=300)
    await pool.execute("UPDATE agencies SET plan_id = $2, current_period_end = now() + interval '3 days' WHERE id = $1", ag, plan["id"])
    await repo.invalidate_agency_cache(ag)
    try:
        await credit_lifecycle.run_credit_lifecycle_sweep()
        await credit_lifecycle.run_credit_lifecycle_sweep()
        invoices = [i for i in await repo.list_invoices(agency_id=ag, status="pending") if i["plan_id"] == plan["id"]]
        assert len(invoices) == 1 and invoices[0]["amount_cents"] == 4900 and invoices[0]["credits"] == 300
        assert [s for i, s in emails if i == ag].count("Your plan renewal is ready to pay") == 1
    finally:
        await pool.execute("DELETE FROM invoices WHERE plan_id = $1", plan["id"])
        await pool.execute("UPDATE agencies SET plan_id = NULL, current_period_end = NULL WHERE id = $1", ag)
        await pool.execute("DELETE FROM agency_notice_log WHERE agency_id = $1", ag)
        await pool.execute("DELETE FROM plans WHERE id = $1", plan["id"])


# --- an offline planner: what it turns away, who is told, where customers go ------------------------

async def test_missed_activity_is_summarised_in_one_email_per_six_hours_and_stays_in_its_agency(tenants, emails):
    a, b = tenants
    ag = a["agency"]["id"]
    for kind in ("search", "search", "booking", "message"):
        await repo.record_missed_activity(ag, kind)
    await repo.record_missed_activity(b["agency"]["id"], "plan")
    tried = lambda: [s for i, s in emails if i == ag and "tried to use" in s]
    assert len(tried()) == 1                                                                  # the first one went straight out; the rest wait
    await credit_lifecycle.run_credit_lifecycle_sweep()
    assert len(tried()) == 1                                                                  # same six-hour window
    unreported = await repo.get_pool().fetch("SELECT kind FROM agency_missed_activity WHERE agency_id = $1 AND notified_at IS NULL", ag)
    assert sorted(r["kind"] for r in unreported) == ["booking", "message", "search"]          # reported later, in the next window
    # another agency's attempts are never mixed into this one's email
    assert await repo.get_pool().fetchval("SELECT count(*) FROM agency_missed_activity WHERE agency_id = $1", b["agency"]["id"]) == 1


async def test_continue_on_main_notes_the_attempt_only_for_an_unpublished_agency(tenants, emails):
    a, _b = tenants
    ag = a["agency"]["id"]
    from app.main import app

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        h = {"X-Visitor-Id": "visitor-continue-main-0001", "X-Agency-Key": a["agency"]["public_key"]}
        await _set(ag, 50)
        live = await c.post("/api/public/continue-on-main", json={"intent": "booking"}, headers=h)
        assert live.status_code == 200 and live.json()["url"].endswith("/")
        assert await repo.get_pool().fetchval("SELECT count(*) FROM agency_missed_activity WHERE agency_id = $1", ag) == 0
        await _set(ag, 0, zero_days_ago=40)
        off = await c.post("/api/public/continue-on-main", json={"intent": "booking"}, headers=h)
        assert off.status_code == 200
        kinds = [r["kind"] for r in await repo.get_pool().fetch("SELECT kind FROM agency_missed_activity WHERE agency_id = $1", ag)]
        assert kinds == ["booking"]


# --- agency-side AI and seats ---------------------------------------------------------------------

async def test_the_agencys_own_ai_work_stops_only_after_the_grace(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    app, client = _client_as(a["user"])
    try:
        async with client:
            await _set(ag, 0, zero_days_ago=40)
            for path, body in (("/api/agency/trip-plans/ai-generate", {"destination": "Rome"}),
                               ("/api/agency/trip-plans/ai-generate-from-text", {"request": "5 days in Rome"}),
                               ("/api/agency/trip-plans/ai-itinerary", {"destination": "Rome"}),
                               (f"/api/agency/leads/{a['lead']['id']}/proposals", None)):
                res = await client.post(path, json=body) if body is not None else await client.post(path)
                assert res.status_code == 402, (path, res.status_code, res.text[:120])
    finally:
        app.dependency_overrides.pop(require_agency_user, None)


async def test_the_plans_seat_limit_is_enforced_when_adding_team_members(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    pool = repo.get_pool()
    plan = await repo.create_plan(code=f"seats-{uuid.uuid4().hex[:6]}", name="One Seat", billing_type="monthly", price_cents=100, included_credits=1, max_team_seats=1, platform_fee_bps=150)
    await pool.execute("UPDATE agencies SET plan_id = $2 WHERE id = $1", ag, plan["id"])
    await repo.invalidate_agency_cache(ag)
    app, client = _client_as(a["user"])
    try:
        async with client:
            body = {"email": f"extra.{uuid.uuid4().hex[:6]}@seats.test", "password": "a-long-password-1", "full_name": "Extra", "role": "agency_agent"}
            res = await client.post("/api/agency/team", json=body)
            assert res.status_code == 409 and "1 team member" in res.json()["detail"]
            assert (await repo.get_agency(ag))["plan_platform_fee_bps"] == 150                # the plan's fee reaches the agency row
            await pool.execute("UPDATE plans SET max_team_seats = NULL WHERE id = $1", plan["id"])
            await repo.invalidate_agency_cache(ag)
            assert (await client.post("/api/agency/team", json=body)).status_code == 201       # unlimited again
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
        await pool.execute("DELETE FROM users WHERE email LIKE '%@seats.test'")
        await pool.execute("UPDATE agencies SET plan_id = NULL WHERE id = $1", ag)
        await pool.execute("DELETE FROM plans WHERE id = $1", plan["id"])
        await repo.invalidate_agency_cache(ag)
