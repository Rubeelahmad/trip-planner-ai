"""An agency's own signed-in staff booking for a customer they have already charged pay the supplier price + the platform fee only, with no agency
markup; a traveller booking on the same site pays the markup. The server decides who is staff from the dashboard token: nobody else gets the
discount. Real Postgres."""
import uuid

import pytest

from app.platform import booking_records, commission_policy, deps, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.security import create_access_token, create_customer_token
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_tenant_isolation_db import tenants  # noqa: F401


@pytest.fixture
async def super_admin(tenants):
    user = await borrow_super_admin(uuid.uuid4().hex[:8])
    yield user
    await return_super_admin(user)


async def _ctx(agency, authorization=None):
    """The context a public booking request gets (the agency's site, optionally with a dashboard token)."""
    return await deps.get_widget_context(x_agency_key=agency["public_key"], x_visitor_id="v" + uuid.uuid4().hex[:8], authorization=authorization)


def _bearer(user, agency_id, role="agency_admin"):
    return f"Bearer {create_access_token(user['id'], role, agency_id)}"


async def _with_markup(a, super_admin, bps=300):
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0,
                                          platform_bps=bps, reason="markup", model="agency_markup")
    a["agency"] = await repo.get_agency(a["agency"]["id"])


async def test_a_traveller_pays_the_markup_and_the_agencys_own_staff_do_not(tenants, super_admin):
    a, _ = tenants
    await _with_markup(a, super_admin)
    traveller = await _ctx(a["agency"])
    staff = await _ctx(a["agency"], _bearer(a["user"], a["agency"]["id"]))
    qt = await quote_for_agency(traveller.agency, product="flight", provider_base=1000.0, currency="USD")
    qs = await quote_for_agency(staff.agency, product="flight", provider_base=1000.0, currency="USD")
    assert (qt.agency_markup, qt.platform_fee, qt.customer_facing) == (30.0, 30.0, 1060.0)        # supplier + 3 % markup + 3 % platform fee
    assert (qs.agency_markup, qs.platform_fee, qs.customer_facing) == (0.0, 30.0, 1030.0)         # supplier + platform fee only
    assert traveller.agency.get(deps.STAFF_BOOKING_KEY) is None and staff.agency.get(deps.STAFF_BOOKING_KEY) == a["user"]["id"]


async def test_an_agent_counts_as_staff_too_but_nobody_else_does(tenants, super_admin):
    a, b = tenants
    await _with_markup(a, super_admin)

    async def staff_flag(authorization):
        return (await _ctx(a["agency"], authorization)).agency.get(deps.STAFF_BOOKING_KEY)

    assert await staff_flag(_bearer(a["user"], a["agency"]["id"], role="agency_agent")) == a["user"]["id"]
    assert await staff_flag(_bearer(b["user"], b["agency"]["id"])) is None                        # another agency's staff on this agency's site
    assert await staff_flag(_bearer(super_admin, None, role="super_admin")) is None               # the Super Admin is not this agency's staff
    assert await staff_flag(f"Bearer {create_customer_token('guest@x.test')}") is None            # a customer pass
    assert await staff_flag("Bearer not-a-token") is None                                         # junk is ignored, never an error
    assert await staff_flag(None) is None
    await repo.get_pool().execute("UPDATE users SET is_active = false WHERE id = $1", a["user"]["id"])
    assert await staff_flag(_bearer(a["user"], a["agency"]["id"])) is None                        # a deactivated user


async def test_the_main_site_never_has_an_agency_to_waive(tenants):
    a, _ = tenants
    platform = await repo.get_platform_agency()
    ctx = await deps.get_widget_context(x_agency_key=None, x_visitor_id="v1", authorization=_bearer(a["user"], a["agency"]["id"]))
    assert ctx.agency["id"] == platform["id"] and ctx.agency.get(deps.STAFF_BOOKING_KEY) is None


async def test_a_staff_booking_is_recorded_as_such_with_no_markup_in_the_ledger(tenants, super_admin):
    a, _ = tenants
    await _with_markup(a, super_admin)
    staff = await _ctx(a["agency"], _bearer(a["user"], a["agency"]["id"]))
    txn = f"txn_staff_{uuid.uuid4().hex[:10]}"
    quote = await quote_for_agency(staff.agency, product="flight", provider_base=1000.0, currency="USD")
    pool = repo.get_pool()
    try:
        await pool.execute("UPDATE leads SET payment_reference = $2, status = 'new', source = 'web' WHERE id = $1", a["lead"]["id"], txn)
        await booking_records.record_checkout(lead=a["lead"], agency=staff.agency, transaction_id=txn, product="flight", quote=quote)
        await pool.execute("UPDATE leads SET status = 'booked', booking_value_cents = $2, booking_currency = 'USD' WHERE id = $1", a["lead"]["id"], quote.breakdown.total_minor)
        booking = await booking_records.sync_booking(txn)
        assert booking["booked_by"] == "agency_staff" and booking["booked_by_user_id"] == a["user"]["id"]
        assert (booking["agency_commission_minor"], booking["platform_commission_minor"], booking["total_minor"]) == (0, 3000, 103_000)
        kinds = [r["kind"] for r in await pool.fetch("SELECT kind FROM earnings_ledger WHERE booking_id = $1", booking["id"])]
        assert kinds == ["traveller_platform_fee"]                                                  # the platform fee only: no agency earning
        # the same booking placed by a traveller is a customer booking with the markup
        txn2 = f"txn_cust_{uuid.uuid4().hex[:10]}"
        q2 = await quote_for_agency((await _ctx(a["agency"])).agency, product="flight", provider_base=1000.0, currency="USD")
        await pool.execute("UPDATE leads SET payment_reference = $2, status = 'new' WHERE id = $1", a["lead"]["id"], txn2)
        await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=txn2, product="flight", quote=q2)
        other = await pool.fetchrow("SELECT booked_by, booked_by_user_id, agency_commission_minor FROM bookings WHERE payment_reference = $1", txn2)
        assert other["booked_by"] == "customer" and other["booked_by_user_id"] is None and other["agency_commission_minor"] == 3000
    finally:
        await pool.execute("DELETE FROM bookings WHERE payment_reference LIKE 'txn_staff_%' OR payment_reference LIKE 'txn_cust_%'")
