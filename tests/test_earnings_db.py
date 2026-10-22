"""Earnings: accruals, eligibility, reversals, settlements, the read-only agency view, the Super Admin finance views and
reconciliation. Real Postgres; the payment provider is a fake. A ledger figure is never treated as cash."""
import asyncio
import uuid

import httpx
import pytest

from app.platform import booking_records, booking_refunds as br, earnings, reconciliation, repo
from app.platform.security import create_access_token
from tests.test_booking_payments_safety_db import TXN, FakePaddle, _paid, _request, sent_emails  # noqa: F401  (fixtures re-used)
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
    await repo.get_pool().execute("DELETE FROM platform_receipts WHERE reference LIKE 'TEST-%'")
    await repo.get_pool().execute("DELETE FROM admin_audit_log WHERE admin_user_id = $1", user["id"])
    await repo.get_pool().execute("DELETE FROM users WHERE id = $1", user["id"])


def _admin(sa):
    return {"Authorization": f"Bearer {create_access_token(sa['id'], 'super_admin', None)}"}


async def _booking(a, *, order="booked", txn=TXN):
    await _paid(a, order=order, txn=txn)
    return await booking_records.sync_booking(txn)


def _by(rows, beneficiary, kind="accrual"):
    return sum(int(r["amount_minor"]) for r in rows if r["beneficiary"] == beneficiary and r["entry_type"] == kind)


# ============================== accrual and eligibility ==============================

async def test_a_paid_booking_accrues_each_beneficiarys_commission_exactly_once(tenants):
    a, _ = tenants
    b = await _booking(a)
    for _ in range(3):
        await booking_records.sync_booking(TXN)                                                       # every re-sync, still one accrual
    rows = await earnings.ledger_rows(booking_id=b["id"])
    assert _by(rows, "agency") == b["agency_commission_minor"] and _by(rows, "platform") == b["platform_commission_minor"]
    assert len(rows) == 2 and {r["entry_type"] for r in rows} == {"accrual"}


async def test_an_unpaid_booking_earns_nothing(tenants):
    a, _ = tenants
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'new' WHERE id = $1", a["lead"]["id"], TXN)
    from app.platform.booking_pricing import quote_for_agency

    quote = await quote_for_agency(a["agency"], product="flight", provider_base=500.0, currency="USD")
    b = await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=TXN, product="flight", quote=quote)
    assert b["payment_status"] == "awaiting_payment" and await earnings.ledger_rows(booking_id=b["id"]) == []


async def test_an_earning_is_pending_until_the_supplier_confirms_then_payable(tenants):
    a, _ = tenants
    ticket_failed = await _booking(a, order="failed", txn="txn_earn_failed_1")
    rows = await earnings.ledger_rows(booking_id=ticket_failed["id"])
    assert rows and {r["status"] for r in rows} == {"pending"}                                         # paid, but the airline side failed: not payable
    ticketed = await _booking(a, order="booked", txn="txn_earn_ok_1")
    rows = await earnings.ledger_rows(booking_id=ticketed["id"])
    assert {r["status"] for r in rows} == {"payable"}


async def test_an_open_refund_or_dispute_holds_the_earning(tenants, monkeypatch):
    from app.platform import finance_repo

    a, _ = tenants
    FakePaddle(monkeypatch)
    b = await _booking(a)
    assert {r["status"] for r in await earnings.ledger_rows(booking_id=b["id"])} == {"payable"}
    await _request(a)                                                                                  # a refund request is now open
    await booking_records.sync_booking(TXN)
    assert {r["status"] for r in await earnings.ledger_rows(booking_id=b["id"])} == {"pending"}
    await repo.get_pool().execute("UPDATE booking_refund_requests SET status = 'rejected' WHERE payment_reference = $1", TXN)
    await booking_records.sync_booking(TXN)
    assert {r["status"] for r in await earnings.ledger_rows(booking_id=b["id"])} == {"payable"}
    await finance_repo.open_case(agency_id=a["agency"]["id"], lead_id=a["lead"]["id"], order_id=None, transaction_id=TXN, kind="payment_dispute")
    assert {r["status"] for r in await earnings.ledger_rows(booking_id=b["id"])} == {"pending"}        # a card dispute holds it too


async def test_a_hotel_earning_waits_for_the_stay_to_finish(tenants):
    a, _ = tenants
    from datetime import date, timedelta

    from app.platform.booking_pricing import quote_for_agency

    results = {}
    for label, check_out in (("future", date.today() + timedelta(days=30)), ("past", date.today() - timedelta(days=1))):
        txn = f"txn_hotel_{label}_1"
        await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'booked', booking_value_cents = 51500, booking_currency = 'USD', source = 'hotel_booking' WHERE id = $1", a["lead"]["id"], txn)
        quote = await quote_for_agency(a["agency"], product="hotel", provider_base=500.0, currency="USD")
        b = await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=txn, product="hotel", quote=quote,
                                                  details={"hotel_name": "Inn", "check_in": "2026-01-01", "check_out": check_out.isoformat()})
        await repo.get_pool().execute("UPDATE bookings SET supplier_status = 'confirmed' WHERE id = $1", b["id"])
        await booking_records.sync_booking(txn)
        await repo.get_pool().execute("UPDATE bookings SET supplier_status = 'confirmed' WHERE id = $1", b["id"])
        results[label] = {r["status"] for r in await earnings.ledger_rows(booking_id=b["id"])}
    assert results["future"] == {"pending"} and results["past"] == {"payable"}


# ============================== reversals ==============================

async def test_a_completed_refund_reverses_both_commissions_in_proportion_once(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    b = await _booking(a)
    r = await _request(a, amount_cents=18_518)                                                         # about half of 370.36
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
    assert await earnings.ledger_rows(booking_id=b["id"]) and _by(await earnings.ledger_rows(booking_id=b["id"]), "agency", "reversal") == 0   # approval is not completion
    paddle.adjustments[0]["status"] = "succeeded"
    await br.sync(r["id"])
    await br.sync(r["id"])
    await earnings.reverse_for_refund(await _refund(r["id"]))                                          # a re-run adds nothing
    rows = await earnings.ledger_rows(booking_id=b["id"])
    from app.platform.pricing import refundable_share

    assert _by(rows, "agency", "reversal") == -refundable_share(18_518, 37_036, b["agency_commission_minor"])        # half-up, like every other amount
    assert _by(rows, "platform", "reversal") == -refundable_share(18_518, 37_036, b["platform_commission_minor"])
    assert len([x for x in rows if x["entry_type"] == "reversal"]) == 2                                # one per beneficiary, once


async def _refund(refund_id):
    from app.platform import finance_repo

    return await finance_repo.get_refund_any(refund_id)


async def test_reversals_never_exceed_what_was_accrued(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    b = await _booking(a)
    for amount in (30_000, 7_036):                                                                     # together the whole payment
        r = await _request(a, amount_cents=amount)
        await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
        paddle.adjustments[-1]["status"] = "succeeded"
        await br.sync(r["id"])
    rows = await earnings.ledger_rows(booking_id=b["id"])
    assert _by(rows, "agency", "accrual") + _by(rows, "agency", "reversal") == 0 and _by(rows, "platform", "accrual") + _by(rows, "platform", "reversal") == 0


# ============================== settlements ==============================

async def test_a_settlement_pays_only_what_is_payable_and_only_a_super_admin_marks_it_paid(tenants, super_admin):
    a, b = tenants
    booking = await _booking(a, txn="txn_settle_1")
    await _booking(a, order="failed", txn="txn_settle_pending_1")                                      # not payable: ticketing failed
    expected = booking["agency_commission_minor"]
    async with _client() as c:
        assert (await c.post("/api/admin/finance/settlements", json={"agency_id": a["agency"]["id"], "currency": "USD"}, headers=_auth(a))).status_code == 403
        made = await c.post("/api/admin/finance/settlements", json={"agency_id": a["agency"]["id"], "currency": "USD"}, headers=_admin(super_admin))
        assert made.status_code == 201 and made.json()["total_minor"] == expected and made.json()["status"] == "draft"
        sid = made.json()["id"]
        again = await c.post("/api/admin/finance/settlements", json={"agency_id": a["agency"]["id"], "currency": "USD"}, headers=_admin(super_admin))
        assert again.status_code == 409                                                                # nothing more is payable: no double settlement
        summary = (await c.get("/api/agency/earnings", headers=_auth(a))).json()["summary"][0]
        assert summary["in_settlement_minor"] == expected and summary["paid_minor"] == 0               # a draft is not paid
        assert (await c.post(f"/api/admin/finance/settlements/{sid}/paid", json={"reference": "TEST-1"}, headers=_auth(a))).status_code == 403   # the agency cannot mark itself paid
        assert (await c.post(f"/api/admin/finance/settlements/{sid}/paid", json={"reference": "x"}, headers=_admin(super_admin))).status_code == 422
        paid = await c.post(f"/api/admin/finance/settlements/{sid}/paid", json={"reference": "TEST-BANK-9"}, headers=_admin(super_admin))
        assert paid.status_code == 200 and paid.json()["status"] == "paid" and paid.json()["reference"] == "TEST-BANK-9"
        assert (await c.post(f"/api/admin/finance/settlements/{sid}/paid", json={"reference": "TEST-BANK-9"}, headers=_admin(super_admin))).status_code == 409
        summary = (await c.get("/api/agency/earnings", headers=_auth(a))).json()["summary"][0]
        assert summary["paid_minor"] == expected and summary["in_settlement_minor"] == 0
        assert (await c.post(f"/api/admin/finance/settlements/{sid}/cancel", headers=_admin(super_admin))).status_code == 409     # a paid settlement cannot be undone
    audit = await repo.get_pool().fetch("SELECT action FROM admin_audit_log WHERE admin_user_id = $1 AND action LIKE 'settlement.%' ORDER BY id", super_admin["id"])
    assert [r["action"] for r in audit] == ["settlement.create", "settlement.paid"]


async def test_a_draft_settlement_can_be_cancelled_and_a_refund_after_payout_reduces_the_next_one(tenants, super_admin, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    b = await _booking(a, txn=TXN)
    s1 = await earnings.create_settlement(a["agency"]["id"], "USD", actor_id=super_admin["id"])
    await earnings.cancel_settlement(s1["id"])
    assert {r["status"] for r in await earnings.ledger_rows(booking_id=b["id"], beneficiary="agency")} == {"payable"}      # released again
    s2 = await earnings.create_settlement(a["agency"]["id"], "USD", actor_id=super_admin["id"])
    await earnings.mark_settlement_paid(s2["id"], reference="TEST-PAID-1", actor_id=super_admin["id"])
    r = await _request(a)
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
    paddle.adjustments[0]["status"] = "succeeded"
    await br.sync(r["id"])
    rows = await earnings.ledger_rows(booking_id=b["id"], beneficiary="agency")
    reversal = next(x for x in rows if x["entry_type"] == "reversal")
    assert reversal["status"] == "payable" and int(reversal["amount_minor"]) == -b["agency_commission_minor"]       # a clawback of money already paid
    summary = (await earnings.summary(agency_id=a["agency"]["id"]))[0]
    assert summary["balance_minor"] == -b["agency_commission_minor"] and summary["payable_minor"] == -b["agency_commission_minor"]   # earned 0 after the reversal, paid once: it owes it back


async def test_the_platforms_own_agency_has_nothing_to_settle(tenants, super_admin):
    platform_id = await repo.get_platform_agency_id()
    if platform_id is None:
        pytest.skip("no platform-owned agency seeded")
    with pytest.raises(earnings.EarningsError):
        await earnings.create_settlement(platform_id, "USD", actor_id=super_admin["id"])


# ============================== who can see and change what ==============================

async def test_an_agency_sees_only_its_own_earnings_and_cannot_write_to_the_ledger(tenants):
    a, b = tenants
    await _booking(a, txn="txn_scope_a_1")
    await _booking(b, txn="txn_scope_b_1")
    async with _client() as c:
        mine = (await c.get("/api/agency/earnings", headers=_auth(a))).json()
        assert mine["read_only"] is True and mine["commission"]["editable"] is False
        entries = (await c.get("/api/agency/earnings/entries", headers=_auth(a))).json()
        assert entries["total"] == 1 and entries["items"][0]["beneficiary"] == "agency" and "agency_id" not in entries["items"][0]
        assert all(i["public_ref"] for i in entries["items"])                                           # every earning traces to a booking
        theirs = (await c.get("/api/agency/earnings/entries", headers=_auth(b))).json()
        assert {i["booking_id"] for i in entries["items"]}.isdisjoint({i["booking_id"] for i in theirs["items"]})
        statement = await c.get("/api/agency/earnings/statement.csv", headers=_auth(a))
        assert statement.status_code == 200 and "booking_reference" in statement.text and "txn_scope_b" not in statement.text
        for method, url in (("POST", "/api/agency/earnings"), ("PUT", "/api/agency/earnings"), ("DELETE", "/api/agency/earnings/entries"),
                            ("POST", "/api/agency/earnings/settlements"), ("POST", "/api/agency/earnings/entries")):
            assert (await c.request(method, url, json={"amount_minor": 99999}, headers=_auth(a))).status_code in (404, 405)
        for url in ("/api/admin/finance/overview", "/api/admin/finance/entries", "/api/admin/finance/reconciliation", "/api/admin/finance/settlements"):
            assert (await c.get(url, headers=_auth(a))).status_code == 403                              # the Super Admin finance views are not for agencies


async def test_the_super_admin_sees_everything_with_the_expected_received_gap(tenants, super_admin):
    a, b = tenants
    await _booking(a, txn="txn_fin_a_1")
    await _booking(b, txn="txn_fin_b_1")
    async with _client() as c:
        headers = _admin(super_admin)
        table = (await c.get("/api/admin/bookings-table", params={"q": "txn_fin_"}, headers=headers)).json()
        assert table["total"] == 2
        row = table["items"][0]
        assert {"agency_earned_minor", "platform_earned_minor", "settlement_status", "supplier", "net_revenue_minor", "outstanding_minor"} <= set(row)
        assert row["settlement_status"] == "unsettled" and row["supplier"] == "duffel"
        assert (await c.get("/api/admin/bookings-table", params={"q": "txn_fin_", "settlement_status": "settled"}, headers=headers)).json()["total"] == 0
        assert (await c.get("/api/admin/bookings-table", params={"q": "txn_fin_", "supplier": "duffel_stays"}, headers=headers)).json()["total"] == 0
        before = (await c.get("/api/admin/finance/overview", headers=headers)).json()["platform_earnings"]
        usd = next(p for p in before if p["currency"] == "USD")
        receipt = await c.post("/api/admin/finance/receipts", json={"currency": "USD", "amount_minor": 500, "reference": "TEST-RCPT-1"}, headers=headers)
        assert receipt.status_code == 201
        after = (await c.get("/api/admin/finance/overview", headers=headers)).json()["platform_earnings"]
        usd_after = next(p for p in after if p["currency"] == "USD")
        assert usd_after["received_minor"] == usd["received_minor"] + 500
        assert usd_after["expected_not_received_minor"] == usd["expected_not_received_minor"] - 500      # expected and received are different numbers
        assert (await c.post("/api/admin/finance/receipts", json={"currency": "USD", "amount_minor": 500, "reference": "TEST-RCPT-2"}, headers=_auth(a))).status_code == 403


async def test_hotel_supplier_commission_is_tracked_apart_and_audited(tenants, super_admin):
    a, _ = tenants
    b = await _booking(a, txn="txn_supc_1")
    async with _client() as c:
        headers = _admin(super_admin)
        assert (await c.put(f"/api/admin/finance/bookings/{b['id']}/supplier-commission", json={"kind": "estimated", "amount_minor": 1200}, headers=_auth(a))).status_code == 403
        assert (await c.put(f"/api/admin/finance/bookings/{b['id']}/supplier-commission", json={"kind": "estimated", "amount_minor": 1200}, headers=headers)).status_code == 200
        assert (await c.put(f"/api/admin/finance/bookings/{b['id']}/supplier-commission", json={"kind": "actual", "amount_minor": 900}, headers=headers)).status_code == 200
        detail = (await c.get(f"/api/admin/bookings-table/{b['id']}", headers=headers)).json()["booking"]
        assert detail["supplier_commission_estimated_minor"] == 1200 and detail["supplier_commission_actual_minor"] == 900
        agency_view = (await c.get(f"/api/agency/bookings-table/{b['id']}", headers=_auth(a))).json()["booking"]
        assert "supplier_commission_actual_minor" not in agency_view                                    # the platform's supplier terms are not the agency's business
    earnings_rows = await earnings.ledger_rows(booking_id=b["id"])
    assert _by(earnings_rows, "platform") == b["platform_commission_minor"]                              # supplier commission is never added to our markup ledger


# ============================== reconciliation ==============================

async def test_reconciliation_finds_discrepancies_and_never_changes_a_record(tenants):
    a, _ = tenants
    b = await _booking(a, txn="txn_recon_1")
    clean = await reconciliation.run()
    assert "txn_recon_1" not in {f["reference"] for f in clean["findings"]} and b["public_ref"] not in {f["reference"] for f in clean["findings"]}
    await repo.get_pool().execute("UPDATE bookings SET refunded_minor = 999 WHERE id = $1", b["id"])               # the booking disagrees with its refunds
    await repo.get_pool().execute("UPDATE bookings SET agency_commission_minor = agency_commission_minor + 5 WHERE id = $1", b["id"])   # and with its accrual
    found = await reconciliation.run()
    mine = [f for f in found["findings"] if f["reference"] == b["public_ref"]]
    assert {"refunded_differs_from_refunds", "accrual_differs_from_snapshot"} <= {f["check"] for f in mine} and all(f["severity"] == "high" for f in mine)
    after = await repo.get_pool().fetchrow("SELECT refunded_minor FROM bookings WHERE id = $1", b["id"])
    assert after["refunded_minor"] == 999                                                                          # it reports; it never "fixes" a financial record


async def test_a_missing_reversal_and_a_stuck_refund_are_reported(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    b = await _booking(a, txn=TXN)
    r = await _request(a)
    await repo.get_pool().execute("UPDATE booking_refund_requests SET status = 'succeeded', approved_cents = 100 WHERE id = $1", r["id"])    # completed, but no reversal exists
    found = await reconciliation.run()
    assert "reversal_missing" in {f["check"] for f in found["findings"] if f["reference"] == r["public_ref"]}
    await repo.get_pool().execute("UPDATE booking_refund_requests SET status = 'processing', updated_at = now() - interval '3 days' WHERE id = $1", r["id"])
    found = await reconciliation.run()
    assert "refund_stuck_processing" in {f["check"] for f in found["findings"] if f["reference"] == r["public_ref"]}


# ============================== concurrency ==============================

async def test_concurrent_settlement_requests_create_one_settlement(tenants, super_admin):
    a, _ = tenants
    await _booking(a, txn="txn_conc_1")
    results = await asyncio.gather(*[earnings.create_settlement(a["agency"]["id"], "USD", actor_id=super_admin["id"]) for _ in range(4)], return_exceptions=True)
    assert len([r for r in results if isinstance(r, dict)]) == 1 and len([r for r in results if isinstance(r, earnings.EarningsError)]) == 3


async def test_concurrent_refund_requests_for_one_payment_open_one_request(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    await _booking(a)
    results = await asyncio.gather(*[_request(a) for _ in range(5)], return_exceptions=True)
    assert len([r for r in results if isinstance(r, dict)]) == 1 and len([r for r in results if isinstance(r, br.RefundError)]) == 4
