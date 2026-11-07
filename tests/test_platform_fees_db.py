"""Pricing model v5, end to end: the TRAVELLER pays the platform fee (non-refundable) and, on an agency booking, the agency's markup (set per
agency by the Super Admin). Direct main-site bookings carry the platform fee and no agency. Refunds keep the fee and return the markup in
proportion; failures and repeated webhooks adjust the ledger exactly once. Real Postgres; the payment provider is a fake."""
import uuid

import httpx
import pytest

from app.platform import booking_records, booking_refunds as br, commission_policy, earnings, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.security import create_access_token
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_booking_payments_safety_db import FakePaddle, _request, sent_emails  # noqa: F401  (fixtures re-used)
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
    await return_super_admin(user)


@pytest.fixture
async def txns():
    made: list[str] = []
    yield made
    for txn in made:
        await repo.get_pool().execute("DELETE FROM bookings WHERE payment_reference = $1", txn)


async def _book(a, txns, *, agency=None, product="flight", supplier=1000.0, currency="USD", pay=True):
    """A booking priced by the real quote path; paid by default (the lead is marked booked, as the payment flow does)."""
    txn = f"txn_fee_{uuid.uuid4().hex[:10]}"
    txns.append(txn)
    agency = agency or a["agency"]
    quote = await quote_for_agency(agency, product=product, provider_base=supplier, currency=currency)
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'new', source = 'web' WHERE id = $1", a["lead"]["id"], txn)
    await booking_records.record_checkout(lead=a["lead"], agency=agency, transaction_id=txn, product=product, quote=quote)
    if pay:
        await repo.get_pool().execute("UPDATE leads SET status = 'booked', booking_value_cents = $2, booking_currency = $3 WHERE id = $1",
                                      a["lead"]["id"], quote.breakdown.total_minor, currency)
    booking = await booking_records.sync_booking(txn)
    return txn, quote, booking


async def _rows(booking):
    return [dict(r) for r in await repo.get_pool().fetch("SELECT * FROM earnings_ledger WHERE booking_id = $1 ORDER BY id", booking["id"])]


def _amounts(rows, **match):
    return sum(int(r["amount_minor"]) for r in rows if all(r.get(k) == v for k, v in match.items()))


# ---------------------------------------------------------------- the traveller's price

async def test_an_agency_traveller_pays_supplier_plus_markup_plus_the_platform_fee(tenants, txns, super_admin):
    a, _ = tenants
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=300,
                                          reason="Agency markup 3%", model="agency_markup")
    txn, quote, booking = await _book(a, txns)
    for _ in range(3):
        await booking_records.sync_booking(txn)                                       # a repeated webhook / sync is a no-op
    assert (quote.agency_markup, quote.platform_fee, quote.customer_facing) == (30.0, 30.0, 1060.0)       # 1000 + 3% markup + 3% fee
    assert (booking["supplier_minor"], booking["agency_commission_minor"], booking["platform_commission_minor"], booking["total_minor"]) == (100_000, 3000, 3000, 106_000)
    assert booking["platform_fee_minor"] == 0                                          # nothing is owed by the agency any more
    rows = await _rows(booking)
    assert [(r["beneficiary"], r["kind"], int(r["amount_minor"])) for r in rows] == [
        ("platform", "traveller_platform_fee", 3000), ("agency", "agency_markup", 3000)]


async def test_the_default_agency_markup_is_zero_and_the_fee_is_3_percent(tenants, txns):
    a, _ = tenants
    txn, quote, booking = await _book(a, txns)
    assert (booking["agency_commission_minor"], booking["platform_commission_minor"], booking["total_minor"]) == (0, 3000, 103_000)
    assert [(r["beneficiary"], r["kind"]) for r in await _rows(booking)] == [("platform", "traveller_platform_fee")]


async def test_an_unpaid_or_failed_booking_earns_nothing(tenants, txns, super_admin):
    a, _ = tenants
    _, _, unpaid = await _book(a, txns, pay=False)
    assert await _rows(unpaid) == []
    txn, _, paid = await _book(a, txns)
    assert _amounts(await _rows(paid), entry_type="accrual") == 3000
    await repo.get_pool().execute("UPDATE bookings SET supplier_status = 'failed' WHERE id = $1", paid["id"])
    row = dict(await repo.get_pool().fetchrow("SELECT * FROM bookings WHERE id = $1", paid["id"]))
    await earnings.accrue(row)
    await earnings.accrue(row)                                                         # voiding twice still voids once
    rows = await _rows(paid)
    assert _amounts(rows) == 0 and _amounts(rows, entry_type="reversal") == -3000      # taken back with a new row, never deleted


async def test_a_historical_booking_keeps_its_original_fee_when_the_rate_changes(tenants, txns, super_admin):
    a, _ = tenants
    _, _, first = await _book(a, txns)
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=100, reason="New deal")
    _, _, second = await _book(a, txns)
    assert second["platform_commission_bps"] == 100 and second["platform_commission_minor"] == 1000      # a new booking uses the rate in force
    again = await booking_records.sync_booking(first["payment_reference"])
    assert again["platform_commission_bps"] == 300 and again["platform_commission_minor"] == 3000        # the old snapshot is untouched


# ---------------------------------------------------------------- direct bookings

async def test_a_direct_booking_carries_the_platform_fee_and_no_agency(tenants, txns):
    a, _ = tenants
    platform = await repo.get_platform_agency()
    txn, quote, booking = await _book(a, txns, agency=platform)
    assert booking["agency_id"] == platform["id"] and booking["agency_id"] != a["agency"]["id"]      # never an unrelated agency
    assert booking["channel"] == "main_site"
    assert booking["agency_commission_minor"] == 0 and booking["platform_commission_minor"] == 3000 and booking["total_minor"] == 103_000
    assert [(r["beneficiary"], r["kind"], int(r["amount_minor"])) for r in await _rows(booking)] == [("platform", "traveller_platform_fee", 3000)]


# ---------------------------------------------------------------- refunds: the fee is kept, the markup returns in proportion

async def test_a_refund_keeps_the_platform_fee_and_returns_the_markup_in_proportion_once(tenants, txns, super_admin, monkeypatch):
    from app.platform import finance_repo

    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=200,
                                          reason="Agency markup 2%", model="agency_markup")
    txn, _, booking = await _book(a, txns)                          # 1000 supplier + 20 markup + 30 fee = 1050
    assert booking["total_minor"] == 105_000
    r = await _request(a, amount_cents=40_000, transaction_id=txn)
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
    paddle.adjustments[-1]["status"] = "succeeded"
    await br.sync(r["id"])
    await br.sync(r["id"])
    await earnings.reverse_for_refund(await finance_repo.get_refund_any(r["id"]))        # a re-run adds nothing
    rows = await _rows(booking)
    assert _amounts(rows, kind="traveller_platform_fee", entry_type="reversal") == 0     # Plan To Travel keeps its fee
    assert _amounts(rows, kind="traveller_platform_fee") == 3000
    reversal = _amounts(rows, kind="agency_markup", entry_type="reversal")
    assert reversal == -round(2000 * 40_000 / (105_000 - 3000))                          # markup x refund / what could be refunded = 784
    assert len([x for x in rows if x["entry_type"] == "reversal"]) == 1


# ---------------------------------------------------------------- what the agency earns, and what Super Admin sees

async def test_the_agency_markup_is_the_agencys_earning_and_the_platform_fee_is_platform_revenue(tenants, txns, super_admin):
    a, _ = tenants
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=300,
                                          reason="Agency markup 3%", model="agency_markup")
    await _book(a, txns)
    summary = await earnings.summary(agency_id=a["agency"]["id"], beneficiary="agency")
    assert summary and summary[0]["accrued_minor"] == 3000                                # the agency's own earning, never platform revenue
    async with _client() as c:
        base = (await c.get("/api/admin/finance/platform-fees", headers=_admin(super_admin))).json()
    await _book(a, txns)
    async with _client() as c:
        now = (await c.get("/api/admin/finance/platform-fees", headers=_admin(super_admin))).json()

    def net(report):
        return sum(r["net_minor"] for r in report["by_kind_and_product"] if r["kind"] == "traveller_platform_fee" and r["product"] == "flight" and r["currency"] == "USD")

    assert net(now) - net(base) == 3000                                                   # only the platform fee is revenue
    assert not [r for r in now["by_kind_and_product"] if r["kind"] == "agency_markup"]


async def test_agencies_cannot_set_a_markup_or_read_the_platform_revenue(tenants):
    a, _ = tenants
    async with _client() as c:
        body = {"agency_id": a["agency"]["id"], "product": "all", "platform_bps": 500, "reason": "I want more", "model": "agency_markup"}
        assert (await c.post("/api/admin/commission-policies", headers=_auth(a), json=body)).status_code == 403
        assert (await c.get("/api/admin/finance/platform-fees", headers=_auth(a))).status_code == 403
    assert (await commission_policy.resolve(a["agency"]["id"], "flight", model="agency_markup"))["platform_bps"] == 0


async def test_super_admin_sets_the_markup_and_it_is_audited(tenants, super_admin):
    a, _ = tenants
    ag = a["agency"]["id"]
    async with _client() as c:
        made = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": ag, "product": "flight", "platform_bps": 250, "reason": "Negotiated markup", "model": "agency_markup"})
        assert made.status_code == 201 and made.json()["model"] == "agency_markup"
        platform = await repo.get_platform_agency()
        refused = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": platform["id"], "product": "all", "platform_bps": 100, "reason": "no agency here", "model": "agency_markup"})
        assert refused.status_code == 422                                                 # Plan To Travel's own site has no agency markup
    assert (await commission_policy.resolve(ag, "flight", model="agency_markup"))["platform_bps"] == 250
    assert (await commission_policy.resolve(ag, "hotel", model="agency_markup"))["platform_bps"] == 0
    audit = await repo.get_pool().fetchrow("SELECT details FROM admin_audit_log WHERE agency_id = $1 AND action = 'commission_policy.create' ORDER BY id DESC LIMIT 1", ag)
    assert audit is not None and "agency_markup" in str(audit["details"])
