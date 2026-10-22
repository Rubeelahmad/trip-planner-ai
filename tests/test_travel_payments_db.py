"""Travel payments through the provider adapter: the sandbox provider end to end, duplicate and delayed events, amount guards, channel
attribution, and the rule that Paddle never touches travel. Real Postgres; no network, no real money."""
import asyncio
import re
import uuid
from pathlib import Path

import httpx
import pytest

from app.config import settings
from app.platform import (
    booking_payments, booking_records, booking_refunds as br, finance_repo, payment_links, payment_reconcile, payments, repo, travel_payments,
)
from app.platform.security import create_access_token
from app.platform.travel_payments import ProviderError, sandbox, service as tp_service
from tests.test_booking_payments_safety_db import TXN, _unpaid, sent_emails  # noqa: F401  (fixtures re-used)
from tests.test_tenant_isolation_db import tenants  # noqa: F401


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.fixture
def sandbox_on(monkeypatch):
    monkeypatch.setattr(settings, "travel_payment_provider", "sandbox")
    monkeypatch.setattr(settings, "public_web_base_url", "https://site.example.com")


# ============================== the sandbox provider, end to end ==============================

async def test_a_sandbox_payment_books_invoices_accrues_and_refunds_through_the_adapter(tenants, sandbox_on):
    a, _ = tenants
    admin = a["user"]["id"]
    provider, reference, link = await payments.create_booking_payment(a["lead"], a["agency"], amount_cents=50_000, currency="USD", description="Hotel Inn")
    assert provider == "sandbox" and link.startswith("https://site.example.com/pay?t=") and reference.startswith("sbx_pay_")
    token = re.search(r"t=([^&]+)", link).group(1)
    await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=reference, product="hotel", channel="whatsapp",
                                          total_cents=50_000, currency="USD", provider=provider, details={"hotel_name": "Inn", "check_out": "2020-01-02"})

    opened = await payment_links.resolve(token=token)
    assert opened["state"] == "ready" and opened["sandbox"] is True and opened["provider"] == "sandbox" and opened["amount_cents"] == 50_000
    async with _client() as c:
        assert (await c.post("/api/public/sandbox/pay", json={"t": "not-a-real-token-at-all"})).status_code == 404
        paid = await c.post("/api/public/sandbox/pay", json={"t": token})
    assert paid.status_code == 200 and paid.json()["state"] == "paid"
    lead = await repo.get_pool().fetchrow("SELECT status, payment_collected_by, booking_value_cents FROM leads WHERE id = $1", a["lead"]["id"])
    assert (lead["status"], lead["payment_collected_by"], lead["booking_value_cents"]) == ("booked", "platform_sandbox", 50_000)
    booking = await booking_records.sync_booking(reference)
    assert booking["payment_status"] == "succeeded" and booking["payment_provider"] == "sandbox" and booking["channel"] == "whatsapp"
    assert await repo.get_pool().fetchval("SELECT count(*) FROM booking_invoices WHERE booking_id = $1", booking["id"]) == 1
    assert await repo.get_pool().fetchval("SELECT count(*) FROM earnings_ledger WHERE booking_id = $1", booking["id"]) == 0      # an unitemised link carries no commission to accrue

    # refund through the real (sandbox) provider: requested -> approved -> provider refund -> succeeded, credit note, booking updated
    r = await br.request_refund(transaction_id=reference, email=a["lead"]["email"], reason="Plans changed")
    done = await br.decide(refund_id=r["id"], admin_id=admin, action="approve", note="ok", confirm=True, supplier_cancellation_done=True)
    assert done["status"] in ("processing", "succeeded") and done["provider_refund_id"].startswith("sbx_ref_")
    final = await br.sync(r["id"])
    assert final["status"] == "succeeded"
    after = await booking_records.sync_booking(reference)
    assert after["refund_status"] == "refunded" and after["refunded_minor"] == 50_000
    assert await repo.get_pool().fetchval("SELECT count(*) FROM booking_invoices WHERE booking_id = $1 AND kind = 'credit_note'", booking["id"]) == 1
    await repo.get_pool().execute("DELETE FROM sandbox_refunds WHERE reference = $1", reference)
    await repo.get_pool().execute("DELETE FROM sandbox_payments WHERE reference = $1", reference)


async def test_a_refund_on_a_legacy_paddle_payment_fails_at_once_and_can_be_marked_refunded_manually(tenants, sandbox_on, monkeypatch):
    a, _ = tenants
    admin = a["user"]["id"]
    provider, reference, link = await payments.create_booking_payment(a["lead"], a["agency"], amount_cents=40_000, currency="USD", description="Flight")
    await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=reference, product="flight", channel="whatsapp",
                                          total_cents=40_000, currency="USD", provider=provider, details={})
    await repo.get_pool().execute("UPDATE leads SET status = 'booked', payment_collected_by = 'platform_paddle', booking_value_cents = 40000 WHERE id = $1", a["lead"]["id"])
    await repo.get_pool().execute("UPDATE bookings SET payment_provider = NULL, payment_status = 'succeeded', paid_minor = 40000 WHERE payment_reference = $1", reference)
    monkeypatch.setattr(settings, "travel_payment_provider", "none")             # travel has moved off Paddle

    r = await br.request_refund(transaction_id=reference, email=a["lead"]["email"], reason="Cancelled")
    done = await br.decide(refund_id=r["id"], admin_id=admin, action="approve", note="ok", confirm=True, supplier_cancellation_done=True)
    assert done["status"] == "failed" and done["attempts"] == 0 and "Paddle" in done["failure_reason"] and "manually" in done["failure_reason"]
    with pytest.raises(br.RefundError) as retry:                                  # retrying can never succeed, so it says so instead of looping
        await br.decide(refund_id=r["id"], admin_id=admin, action="retry", note=None)
    assert retry.value.status_code == 409 and "Paddle" in retry.value.message
    with pytest.raises(br.RefundError) as bad:
        await br.decide(refund_id=r["id"], admin_id=admin, action="mark_refunded", note=None, external_reference=" ")
    assert bad.value.status_code == 422

    marked = await br.decide(refund_id=r["id"], admin_id=admin, action="mark_refunded", note="Refunded in the Paddle dashboard", external_reference="adj_manual_1")
    assert marked["status"] == "succeeded" and marked["provider_refund_id"] == "adj_manual_1" and marked["provider_status"] == "manual"
    booking = await booking_records.sync_booking(reference)
    assert booking["refund_status"] == "refunded" and booking["refunded_minor"] == 40_000
    with pytest.raises(br.RefundError) as again:
        await br.decide(refund_id=r["id"], admin_id=admin, action="mark_refunded", note=None, external_reference="adj_manual_2")
    assert again.value.status_code == 409                                         # a completed refund cannot be recorded twice


async def test_the_sandbox_checkout_only_exists_while_the_sandbox_is_the_configured_provider(tenants, monkeypatch):
    a, _ = tenants
    monkeypatch.setattr(settings, "travel_payment_provider", "sandbox")
    provider = travel_payments.get_provider()
    session = await provider.create_checkout(lead=a["lead"], agency=a["agency"], amount_minor=1000, currency="USD", description="x", success_url=None, cancel_url=None)
    token = await payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=session.reference, amount_cents=1000, currency="USD", provider="sandbox")
    monkeypatch.setattr(settings, "travel_payment_provider", "none")
    async with _client() as c:
        assert (await c.post("/api/public/sandbox/pay", json={"t": token})).status_code == 404       # off: the endpoint does not exist
    monkeypatch.setattr(settings, "travel_payment_provider", "sandbox")
    monkeypatch.setattr(settings, "environment", "production")
    async with _client() as c:
        assert (await c.post("/api/public/sandbox/pay", json={"t": token})).status_code == 404       # never in production
    await repo.get_pool().execute("DELETE FROM sandbox_payments WHERE reference = $1", session.reference)


async def test_the_sandbox_refund_is_idempotent_and_bounded(tenants, sandbox_on):
    a, _ = tenants
    p = sandbox.SandboxProvider()
    session = await p.create_checkout(lead=a["lead"], agency=a["agency"], amount_minor=10_000, currency="USD", description="x", success_url=None, cancel_url=None)
    with pytest.raises(ProviderError) as unpaid:
        await p.create_refund(session.reference, 100, 10_000, tag="t1", idempotency_key="k-unpaid")
    assert unpaid.value.status_code == 400                                                             # nothing was collected, nothing to refund
    await sandbox.complete_payment(session.reference)
    one = await p.create_refund(session.reference, 4_000, 10_000, tag="t1", idempotency_key="k-1")
    again = await p.create_refund(session.reference, 4_000, 10_000, tag="t1", idempotency_key="k-1")  # a retried request
    assert one == again and len(await p.list_refunds(session.reference)) == 1
    with pytest.raises(ProviderError):
        await p.create_refund(session.reference, 6_001, 10_000, tag="t2", idempotency_key="k-2")       # more than what is left
    await p.create_refund(session.reference, 6_000, 10_000, tag="t3", idempotency_key="k-3")
    assert (await p.get_refund(one)).status == "succeeded" and (await p.get_payment(session.reference)).status == "paid"
    await repo.get_pool().execute("DELETE FROM sandbox_refunds WHERE reference = $1", session.reference)
    await repo.get_pool().execute("DELETE FROM sandbox_payments WHERE reference = $1", session.reference)


async def test_no_online_travel_checkout_without_a_provider(tenants, monkeypatch):
    a, _ = tenants
    monkeypatch.setattr(settings, "travel_payment_provider", "none")
    with pytest.raises(travel_payments.TravelPaymentsUnavailable):
        await tp_service.start_checkout(a["lead"], a["agency"], amount_minor=100, currency="USD", description="x")
    assert travel_payments.provider_name() is None


# ============================== amounts, duplicates, delayed callbacks ==============================

async def _pending_order(a, txn=TXN):
    await _unpaid(a, txn=txn)
    await repo.get_pool().execute(
        "INSERT INTO flight_order_requests (agency_id, lead_id, offer_id, passenger_ids, total_amount, currency, passengers, status, payment_gateway, payment_reference, "
        "customer_facing_amount, agency_markup_amount, platform_fee_amount, markup_bps, platform_fee_bps) VALUES ($1, $2, 'off_x', '[]'::jsonb, '352.72', 'USD', '[]'::jsonb, "
        "'pending', 'sandbox', $3, '370.36', '10.58', '7.06', 180, 120)", a["agency"]["id"], a["lead"]["id"], txn)


def _fake_order(monkeypatch):
    from app.tools import flights as flights_tool

    calls = []

    async def create_order(*args, **kw):
        calls.append(args)
        await asyncio.sleep(0.02)
        return {"id": "ord_1", "booking_reference": "ABC123"}

    monkeypatch.setattr(flights_tool, "create_order", create_order)
    return calls


async def test_duplicate_payment_events_book_the_airline_once(tenants, monkeypatch):
    a, _ = tenants
    calls = _fake_order(monkeypatch)
    await _pending_order(a)
    await asyncio.gather(*[booking_payments.apply_lead_booking_payment(gateway="sandbox", reference=TXN, amount_cents=37_036, currency="USD") for _ in range(4)])
    await booking_payments.apply_lead_booking_payment(gateway="sandbox", reference=TXN, amount_cents=37_036, currency="USD")      # and a late replay
    assert len(calls) == 1                                                                              # one airline order however many events
    assert await repo.get_pool().fetchval("SELECT status FROM flight_order_requests WHERE payment_reference = $1", TXN) == "booked"


async def test_a_payment_that_does_not_cover_the_quote_or_is_in_the_wrong_currency_is_never_ticketed(tenants, monkeypatch):
    a, _ = tenants
    calls = _fake_order(monkeypatch)
    await _pending_order(a, txn="txn_short_1")
    await booking_payments.apply_lead_booking_payment(gateway="sandbox", reference="txn_short_1", amount_cents=10_000, currency="USD")        # short by far
    assert calls == [] and await repo.get_pool().fetchval("SELECT status FROM flight_order_requests WHERE payment_reference = 'txn_short_1'") == "failed"
    await repo.get_pool().execute("DELETE FROM flight_order_requests WHERE payment_reference = 'txn_short_1'")
    await _pending_order(a, txn="txn_eur_1")
    await booking_payments.apply_lead_booking_payment(gateway="sandbox", reference="txn_eur_1", amount_cents=37_036, currency="EUR")          # the wrong currency
    assert calls == [] and await repo.get_pool().fetchval("SELECT status FROM flight_order_requests WHERE payment_reference = 'txn_eur_1'") == "failed"


async def test_a_payment_collected_with_no_callback_is_applied_by_the_reconciler(tenants, sandbox_on):
    a, _ = tenants
    session = await sandbox.SandboxProvider().create_checkout(lead=a["lead"], agency=a["agency"], amount_minor=20_000, currency="USD", description="x", success_url=None, cancel_url=None)
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'new', source = 'hotel_booking', updated_at = now() - interval '1 hour' WHERE id = $1",
                                  a["lead"]["id"], session.reference)
    await sandbox.complete_payment(session.reference)                                                  # the customer paid; no webhook ever arrived
    assert (await repo.get_pool().fetchval("SELECT status FROM leads WHERE id = $1", a["lead"]["id"])) == "new"
    stats = await payment_reconcile.reconcile_once()
    assert stats["payments_checked"] >= 1
    lead = await repo.get_pool().fetchrow("SELECT status, booking_value_cents FROM leads WHERE id = $1", a["lead"]["id"])
    assert (lead["status"], lead["booking_value_cents"]) == ("booked", 20_000)
    await payment_reconcile.reconcile_once()                                                           # safe to rerun
    assert (await repo.get_pool().fetchval("SELECT count(*) FROM bookings WHERE payment_reference = $1", session.reference)) == 1
    await repo.get_pool().execute("DELETE FROM sandbox_payments WHERE reference = $1", session.reference)


# ============================== attribution ==============================

async def test_a_whatsapp_payment_link_is_bound_to_its_agency_lead_and_amount(tenants, sandbox_on):
    a, b = tenants
    provider, reference, link = await payments.create_booking_payment(a["lead"], a["agency"], amount_cents=12_345, currency="USD", description="Trip")
    token = re.search(r"t=([^&]+)", link).group(1)
    await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=reference, product="combined", channel="whatsapp", total_cents=12_345, currency="USD", provider=provider)
    row = await repo.get_pool().fetchrow("SELECT agency_id, lead_id, amount_cents, currency FROM payment_links WHERE token_hash = $1", finance_repo.hash_token(token))
    assert (row["agency_id"], row["lead_id"], row["amount_cents"], row["currency"]) == (a["agency"]["id"], a["lead"]["id"], 12_345, "USD")
    booking = await repo.get_pool().fetchrow("SELECT agency_id, channel, total_minor FROM bookings WHERE payment_reference = $1", reference)
    assert (booking["agency_id"], booking["channel"], booking["total_minor"]) == (a["agency"]["id"], "whatsapp", 12_345)
    assert (await payment_links.resolve(token=token, agency_key=b["agency"]["public_key"]))["state"] == "invalid"        # another agency's key cannot use it
    other = await payments.create_booking_payment(b["lead"], b["agency"], amount_cents=999, currency="USD", description="Other")
    assert (await repo.get_pool().fetchval("SELECT count(*) FROM bookings WHERE payment_reference = ANY($1::text[])", [reference, other[1]])) == 1   # no booking invented for B
    await repo.get_pool().execute("DELETE FROM sandbox_payments WHERE reference = ANY($1::text[])", [reference, other[1]])


async def test_the_main_website_booking_belongs_to_the_platform_agency_without_a_slug(tenants, sandbox_on):
    from app.db import repository

    main = await repo.get_platform_agency()
    if main is None:
        pytest.skip("no platform-owned agency seeded")
    lead = await repository.upsert_lead("Direct Customer", f"direct.{uuid.uuid4().hex[:6]}@example.test", "+971500066001", agency_id=main["id"], source="flight_booking")
    ref = f"sbx_pay_main_{uuid.uuid4().hex[:6]}"
    try:
        booking = await booking_records.record_checkout(lead=lead, agency=main, transaction_id=ref, product="flight", total_cents=5_000, currency="USD", provider="sandbox")
        assert booking["agency_id"] == main["id"] and booking["channel"] == "main_site"
    finally:
        await repo.get_pool().execute("DELETE FROM bookings WHERE payment_reference = $1", ref)
        await repo.get_pool().execute("DELETE FROM leads WHERE id = $1", lead["id"])


# ============================== Paddle is for software billing only ==============================

_TRAVEL_MODULES = ["booking_payments", "booking_records", "booking_refunds", "payment_links", "payment_reconcile", "payments", "invoices", "finance_repo",
                   "earnings", "reconciliation", "commission_policy", "travel_payments/__init__", "travel_payments/base", "travel_payments/service",
                   "travel_payments/sandbox", "travel_payments/stripe_provider", "routers/bookings", "routers/finance", "routers/earnings", "routers/commissions"]


def test_no_travel_module_imports_or_calls_paddle():
    root = Path(__file__).resolve().parent.parent / "app" / "platform"
    for name in _TRAVEL_MODULES:
        source = (root / f"{name}.py").read_text(encoding="utf-8")
        assert "paddle_gateway" not in source and "import paddle" not in source.lower(), name
    public = (root / "routers" / "public.py").read_text(encoding="utf-8")
    assert "paddle_gateway" not in public                                                              # the public booking endpoints never reach Paddle


def test_paddle_is_still_available_for_agency_software_billing():
    from app.platform import paddle_gateway

    for name in ("create_transaction", "sync_invoice_status", "verify_webhook_signature", "refund_transaction", "get_adjustment_details"):
        assert callable(getattr(paddle_gateway, name))                                                 # plans and credit packs keep working


async def test_a_paddle_webhook_still_pays_an_agency_subscription_invoice(monkeypatch):
    import json

    from app.platform import paddle_gateway
    from app.platform.routers import paddle_webhook as wh

    seen = {}

    async def fake_paid(invoice_id, **kw):
        seen["invoice"] = invoice_id
        return None

    monkeypatch.setattr(repo, "mark_invoice_paid_via_paddle", fake_paid)
    await wh._handle({"event_id": "evt_x", "event_type": "transaction.completed",
                      "data": {"id": "txn_saas_1", "custom_data": {"invoice_id": "42"}, "details": {"totals": {"total": "5000"}}}})
    assert seen["invoice"] == 42
    assert not hasattr(paddle_gateway, "create_lead_booking_transaction")


# ============================== the arrangement and the live gate ==============================

async def test_live_checkout_is_disabled_by_default_and_the_blockers_are_stated(tenants, monkeypatch):
    from app.platform import arrangement

    monkeypatch.setattr(settings, "travel_payment_provider", "none")                                    # the default, whatever a developer's .env says

    statement = arrangement.statement()
    assert statement["current_configuration"]["travel_payment_provider"] == "none"
    assert statement["current_configuration"]["live_checkout_enabled"] is False and statement["current_configuration"]["paddle_for_travel"] is False
    by_id = {o["id"]: o for o in statement["options"]}
    assert by_id["duffel_payments"]["status"] == "closed_to_new_customers" and by_id["duffel_balance"]["needs_prefunded_balance"] is True
    assert by_id["duffel_cards"]["supports_our_markup"] is False                                       # no markup on a card payment to the supplier
    assert statement["blockers"] and statement["next_steps"] and statement["hotels"]["status"] == "not_integrated"
    sa = await repo.create_user(email=f"sa-{uuid.uuid4().hex[:8]}@platform.test", password_hash="x", full_name="SA", role="super_admin", agency_id=None)
    try:
        a, _ = tenants
        async with _client() as c:
            agency = {"Authorization": f"Bearer {create_access_token(a['user']['id'], 'agency_admin', a['agency']['id'])}"}
            assert (await c.get("/api/admin/finance/arrangement", headers=agency)).status_code == 403
            ok = await c.get("/api/admin/finance/arrangement", headers={"Authorization": f"Bearer {create_access_token(sa['id'], 'super_admin', None)}"})
            assert ok.status_code == 200 and ok.json()["blockers"]
    finally:
        await repo.get_pool().execute("DELETE FROM users WHERE id = $1", sa["id"])


def test_the_supplier_payment_method_is_declared_not_hidden():
    """The airline is paid from a prefunded Duffel balance today. That dependency is stated in one place and in the arrangement
    statement; it is not silently assumed to be avoidable."""
    source = (Path(__file__).resolve().parent.parent / "app" / "tools" / "flights.py").read_text(encoding="utf-8")
    assert '"type": "balance"' in source
    from app.platform import arrangement

    assert "balance" in arrangement.statement()["current_configuration"]["supplier_payment_method_in_code"]
