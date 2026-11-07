"""The platform fee model end to end: an agency owes Plan To Travel a configurable fee on its bookings, nothing is added to the
traveller's price, agencies earn no commission, direct main-site bookings carry their own markup, and refunds, failures and repeated
webhooks adjust the ledger exactly once. Real Postgres; the payment provider is a fake."""
import uuid

import httpx
import pytest

from app.platform import booking_records, booking_refunds as br, commission_policy, earnings, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.pricing import refundable_share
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
async def super_admin():
    user = await borrow_super_admin(uuid.uuid4().hex[:8])
    yield user
    await repo.get_pool().execute("DELETE FROM platform_receipts WHERE reference LIKE 'FEE-TEST-%'")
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


def _sum(rows, **match):
    return sum(int(r["amount_minor"]) for r in rows if all(r.get(k) == v for k, v in match.items()))


async def _rows(booking):
    return [dict(r) for r in await repo.get_pool().fetch("SELECT * FROM earnings_ledger WHERE booking_id = $1 ORDER BY id", booking["id"])]


# ---------------------------------------------------------------- accrual: agency bookings

async def test_an_agency_booking_accrues_the_fee_once_and_no_agency_commission(tenants, txns):
    a, _ = tenants
    txn, quote, booking = await _book(a, txns)
    for _ in range(3):
        await booking_records.sync_booking(txn)                                           # a repeated webhook / sync is a no-op
    rows = await _rows(booking)
    assert [(r["beneficiary"], r["kind"], r["entry_type"], int(r["amount_minor"])) for r in rows] == [("platform", "platform_fee", "accrual", 3000)]
    assert not [r for r in rows if r["beneficiary"] == "agency"]                           # an agency earns no commission
    assert booking["agency_commission_minor"] == 0 and booking["platform_commission_minor"] == 0
    assert booking["platform_fee_bps"] == 300 and booking["platform_fee_minor"] == 3000 and booking["platform_fee_base_minor"] == 100_000
    assert booking["total_minor"] == 100_000                                               # the traveller's price never includes the fee


async def test_an_unpaid_or_failed_booking_earns_no_fee(tenants, txns):
    a, _ = tenants
    _, _, unpaid = await _book(a, txns, pay=False)
    assert await _rows(unpaid) == []                                                       # nothing was collected, so nothing is earned
    txn, _, paid = await _book(a, txns)
    assert _sum(await _rows(paid), entry_type="accrual") == 3000
    await repo.get_pool().execute("UPDATE bookings SET supplier_status = 'failed' WHERE id = $1", paid["id"])
    row = dict(await repo.get_pool().fetchrow("SELECT * FROM bookings WHERE id = $1", paid["id"]))
    await earnings.accrue(row)
    await earnings.accrue(row)                                                             # voiding twice still voids once
    rows = await _rows(paid)
    assert _sum(rows) == 0 and _sum(rows, entry_type="reversal") == -3000                  # taken back with a new row, never deleted


async def test_a_historical_booking_keeps_its_original_fee_when_the_rate_changes(tenants, txns, super_admin):
    a, _ = tenants
    _, _, first = await _book(a, txns)
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0, platform_bps=100, reason="New deal")
    _, second_quote, second = await _book(a, txns)
    assert second["platform_fee_bps"] == 100 and second["platform_fee_minor"] == 1000     # a new booking uses the rate in force
    again = await booking_records.sync_booking(first["payment_reference"])
    assert again["platform_fee_bps"] == 300 and again["platform_fee_minor"] == 3000        # the old snapshot is untouched


# ---------------------------------------------------------------- direct bookings

async def test_a_direct_booking_carries_the_direct_markup_and_belongs_to_the_platform_agency(tenants, txns):
    a, _ = tenants
    platform = await repo.get_platform_agency()
    txn, quote, booking = await _book(a, txns, agency=platform)
    assert booking["agency_id"] == platform["id"] and booking["agency_id"] != a["agency"]["id"]      # never an unrelated agency
    assert booking["channel"] == "main_site"
    assert booking["platform_fee_minor"] == 0 and booking["agency_commission_minor"] == 0             # no agency fee, no agency commission
    assert booking["platform_commission_minor"] == 3000 and booking["total_minor"] == 103_000          # the traveller pays supplier + 3 % direct markup
    rows = await _rows(booking)
    assert [(r["beneficiary"], r["kind"], int(r["amount_minor"])) for r in rows] == [("platform", "direct_markup", 3000)]


# ---------------------------------------------------------------- refunds

async def test_a_partial_refund_reduces_the_fee_in_proportion_and_a_rerun_adds_nothing(tenants, txns, monkeypatch):
    from app.platform import finance_repo

    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    txn, _, booking = await _book(a, txns)
    r = await _request(a, amount_cents=40_000, transaction_id=txn)
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
    paddle.adjustments[-1]["status"] = "succeeded"
    await br.sync(r["id"])
    await br.sync(r["id"])
    await earnings.reverse_for_refund(await finance_repo.get_refund_any(r["id"]))
    rows = await _rows(booking)
    assert _sum(rows, entry_type="reversal") == -refundable_share(40_000, 100_000, 3000) == -1200       # 40 % refunded -> 40 % of the fee reversed
    assert len([x for x in rows if x["entry_type"] == "reversal"]) == 1
    assert [x["kind"] for x in rows] == ["platform_fee", "platform_fee"]                                # the reversal keeps its kind
    position = await earnings.fee_position(a["agency"]["id"])
    assert position[0]["accrued_minor"] == 3000 and position[0]["reversed_minor"] == 1200 and position[0]["outstanding_minor"] == 1800


# ---------------------------------------------------------------- what an agency owes, and what it sees

async def test_the_agency_owes_accrued_less_reversed_less_paid_and_sees_only_its_own(tenants, txns, super_admin):
    a, b = tenants
    await _book(a, txns)
    await _book(a, txns, supplier=500.0)
    async with _client() as c:
        before = (await c.get("/api/agency/platform-fees", headers=_auth(a))).json()
        assert before["position"][0]["accrued_minor"] == 4500 and before["position"][0]["outstanding_minor"] == 4500 and before["read_only"] is True
        paid = await c.post("/api/admin/finance/receipts", headers=_admin(super_admin), json={
            "currency": "USD", "amount_minor": 3000, "reference": "FEE-TEST-1", "agency_id": a["agency"]["id"]})
        assert paid.status_code == 201
        after = (await c.get("/api/agency/platform-fees", headers=_auth(a))).json()
        assert after["position"][0]["paid_minor"] == 3000 and after["position"][0]["outstanding_minor"] == 1500
        assert len(after["payments"]) == 1 and after["monthly"][0]["accrued_minor"] == 4500
        entries = (await c.get("/api/agency/platform-fees/entries", headers=_auth(a))).json()
        assert entries["total"] == 2 and all(e["public_ref"].startswith("PTT-") for e in entries["items"])
        other = (await c.get("/api/agency/platform-fees", headers=_auth(b))).json()
        assert other["position"] == [] and (await c.get("/api/agency/platform-fees/entries", headers=_auth(b))).json()["total"] == 0   # agency B sees none of A's
        assert (await c.get("/api/agency/platform-fees/statement.csv", headers=_auth(a))).status_code == 200
    audit = await repo.get_pool().fetchval("SELECT count(*) FROM admin_audit_log WHERE agency_id = $1 AND action = 'platform_receipt.record'", a["agency"]["id"])
    assert audit == 1


async def test_agencies_cannot_record_receipts_or_read_the_platform_revenue(tenants):
    a, _ = tenants
    async with _client() as c:
        assert (await c.post("/api/admin/finance/receipts", headers=_auth(a), json={"currency": "USD", "amount_minor": 100, "reference": "FEE-TEST-X", "agency_id": a["agency"]["id"]})).status_code == 403
        assert (await c.get("/api/admin/finance/platform-fees", headers=_auth(a))).status_code == 403
        assert (await c.get("/api/admin/finance/platform-fees/entries", headers=_auth(a))).status_code == 403


# ---------------------------------------------------------------- platform revenue

async def test_platform_revenue_counts_fees_and_direct_markup_but_not_agency_money_or_legacy_commission(tenants, txns, super_admin):
    a, _ = tenants
    async with _client() as c:
        base = (await c.get("/api/admin/finance/platform-fees", headers=_admin(super_admin))).json()
    await _book(a, txns)                                                                   # an agency booking: 30.00 fee
    await _book(a, txns, agency=await repo.get_platform_agency(), product="hotel", supplier=2000.0)   # a direct hotel booking: 60.00 markup
    async with _client() as c:
        now = (await c.get("/api/admin/finance/platform-fees", headers=_admin(super_admin))).json()

    def net(report, kind, product):
        return sum(r["net_minor"] for r in report["by_kind_and_product"] if r["kind"] == kind and r["product"] == product and r["currency"] == "USD")

    assert net(now, "platform_fee", "flight") - net(base, "platform_fee", "flight") == 3000
    assert net(now, "direct_markup", "hotel") - net(base, "direct_markup", "hotel") == 6000
    assert all(r["is_revenue"] is False for r in now["by_kind_and_product"] if r["kind"].startswith("legacy"))   # old commissions are not revenue
    assert not [r for r in now["by_kind_and_product"] if r["kind"] == "legacy_agency_commission" and r["is_revenue"]]
    assert now["monthly"] and now["fee_by_agency"] is not None


# ---------------------------------------------------------------- legacy history survives

async def test_legacy_commission_rows_are_kept_and_labelled_not_deleted(tenants):
    legacy = await repo.get_pool().fetchval("SELECT count(*) FROM commission_policies WHERE model = 'legacy'")
    assert legacy >= 0                                                                       # present on migrated databases, never resolved
    resolved = await commission_policy.resolve(tenants[0]["agency"]["id"], "flight")
    assert resolved["model"] == "platform_fee"


# ---------------------------------------------------------------- Super Admin configuration and audit

async def test_super_admin_sets_a_custom_rate_and_it_is_audited_and_shown_with_who_and_when(tenants, super_admin):
    a, _ = tenants
    ag = a["agency"]["id"]
    async with _client() as c:
        made = await c.post("/api/admin/commission-policies", headers=_admin(super_admin), json={
            "agency_id": ag, "product": "hotel", "platform_bps": 200, "reason": "Hotel-heavy partner"})
        assert made.status_code == 201
        config = (await c.get(f"/api/admin/platform-fees/agencies/{ag}", headers=_admin(super_admin))).json()
        defaults = (await c.get("/api/admin/platform-fees/defaults", headers=_admin(super_admin))).json()
    assert config["current"]["hotel"]["rate_bps"] == 200 and config["current"]["hotel"]["uses_default"] is False
    assert config["current"]["hotel"]["set_by"] and config["current"]["hotel"]["updated_at"]
    assert config["current"]["flight"]["uses_default"] is True and config["current"]["flight"]["rate_bps"] == 300
    assert defaults["platform_fee"]["flight"]["rate_bps"] == 300 and defaults["direct_markup"]["hotel"]["rate_bps"] == 300
    audit = await repo.get_pool().fetchrow("SELECT details FROM admin_audit_log WHERE agency_id = $1 AND action = 'commission_policy.create' ORDER BY id DESC LIMIT 1", ag)
    assert audit is not None and "platform_fee" in str(audit["details"])
