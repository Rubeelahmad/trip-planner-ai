"""Commission settings, booking records, invoices / credit notes, the bookings tables and the Paddle compliance guard.
Real Postgres; Paddle is mocked (no money, no network, no real email)."""
import asyncio
import uuid

import asyncpg
import httpx
import jwt
import pytest
from fastapi import HTTPException

from app.config import settings
from app.platform import booking_records, commission_policy, invoices, repo
from app.platform import booking_refunds as br
from app.platform.booking_pricing import quote_booking
from app.platform.security import create_access_token, resolve_jwt_secret
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_booking_payments_safety_db import TXN, FakePaddle, _paid, _request, sent_emails  # noqa: F401  (fixtures re-used)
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


# ============================== booking records, invoices, credit notes ==============================

async def _booking(a, *, order="booked", txn=TXN):
    await _paid(a, order=order, txn=txn)
    return await booking_records.sync_booking(txn)


async def test_a_paid_booking_gets_a_record_with_separate_statuses_and_exactly_one_invoice(tenants):
    a, _ = tenants
    b = await _booking(a)
    assert b["payment_status"] == "succeeded" and b["supplier_status"] == "confirmed" and b["refund_status"] == "none"
    assert b["public_ref"].startswith("PTT-") and b["supplier_reference"] == "ABC123" and b["paid_minor"] == 37036
    assert b["supplier_minor"] + b["agency_commission_minor"] + b["platform_commission_minor"] + b["tax_minor"] + b["payment_fee_minor"] == b["total_minor"] == 37036
    again = await booking_records.sync_booking(TXN)
    assert again["id"] == b["id"] and again["public_ref"] == b["public_ref"]                    # idempotent
    rows = await repo.get_pool().fetch("SELECT * FROM booking_invoices WHERE booking_id = $1", b["id"])
    assert len(rows) == 1 and rows[0]["kind"] == "invoice" and rows[0]["invoice_number"].startswith("INV-") and rows[0]["total_minor"] == 37036


async def test_concurrent_syncs_still_issue_one_invoice_with_one_number(tenants):
    a, _ = tenants
    await _paid(a, order="booked")
    results = await asyncio.gather(*[booking_records.sync_booking(TXN) for _ in range(6)], return_exceptions=True)
    assert not [r for r in results if isinstance(r, Exception)]
    b = await repo.get_pool().fetchrow("SELECT id FROM bookings WHERE payment_reference = $1", TXN)
    assert await repo.get_pool().fetchval("SELECT count(*) FROM booking_invoices WHERE booking_id = $1", b["id"]) == 1


async def test_a_paid_booking_that_could_not_be_ticketed_is_paid_but_supplier_failed(tenants):
    a, _ = tenants
    b = await _booking(a, order="failed")
    assert (b["payment_status"], b["supplier_status"]) == ("succeeded", "failed")               # never one ambiguous "failed"


async def test_an_unpaid_booking_has_no_invoice(tenants):
    a, _ = tenants
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'new' WHERE id = $1", a["lead"]["id"], TXN)
    quote = quote_booking(provider_base=100.0, currency="USD", agency_markup_bps=100)
    b = await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=TXN, product="hotel", quote=quote,
                                              details={"hotel_name": "Test Inn", "check_in": "2026-12-01", "check_out": "2026-12-03"})
    assert b["payment_status"] == "awaiting_payment" and b["total_minor"] == 10100 and b["agency_commission_minor"] == 100 and b["product"] == "hotel"
    assert await repo.get_pool().fetchval("SELECT count(*) FROM booking_invoices WHERE booking_id = $1", b["id"]) == 0


async def test_the_price_snapshot_never_changes_when_the_policy_does(tenants, super_admin):
    a, _ = tenants
    ag = a["agency"]["id"]
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'new' WHERE id = $1", a["lead"]["id"], TXN)
    from app.platform.booking_pricing import quote_for_agency

    quote = await quote_for_agency(a["agency"], product="hotel", provider_base=500.0, currency="USD")
    assert (quote.markup_bps, quote.platform_fee_bps, quote.customer_facing) == (0, 300, 515.0)   # 500 + 0 % agency markup + 3 % platform fee
    first = await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=TXN, product="hotel", quote=quote)
    assert first["policy_id"] == quote.policy_id and first["pricing"]["commission_base"] == "supplier_total" and first["pricing"]["quote_expires_at"]
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=ag, product="all", agency_bps=0, platform_bps=0, reason="exempt")
    await repo.get_pool().execute("UPDATE leads SET status = 'booked', booking_value_cents = 51500, booking_currency = 'USD' WHERE id = $1", a["lead"]["id"])
    later = await booking_records.sync_booking(TXN)
    assert later["id"] == first["id"] and later["platform_commission_bps"] == 300 and later["platform_commission_minor"] == 1500 and later["total_minor"] == 51500


async def test_a_refund_adds_a_credit_note_and_updates_the_booking_and_invoice_once(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    b = await _booking(a)
    r = await _request(a, amount_cents=10_000)
    assert (await booking_records.sync_booking(TXN))["refund_status"] == "requested"
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="start_review", note=None)
    assert (await booking_records.sync_booking(TXN))["refund_status"] == "under_review"
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note="ok", confirm=True, supplier_cancellation_done=True)
    assert (await booking_records.sync_booking(TXN))["refund_status"] == "processing"
    paddle.adjustments[0]["status"] = "succeeded"
    await br.sync(r["id"])
    await br.sync(r["id"])
    after = await booking_records.sync_booking(TXN)
    assert after["refund_status"] == "partially_refunded" and after["refunded_minor"] == 10_000
    docs = await repo.get_pool().fetch("SELECT * FROM booking_invoices WHERE booking_id = $1 ORDER BY id", b["id"])
    assert [d["kind"] for d in docs] == ["invoice", "credit_note"] and docs[1]["invoice_number"].startswith("CN-") and docs[1]["total_minor"] == 10_000
    assert docs[0]["status"] == "partially_refunded" and docs[1]["related_invoice_id"] == docs[0]["id"]
    assert docs[0]["total_minor"] == 37036                                                      # the original invoice is never edited
    r2 = await _request(a, amount_cents=27_036)                                                 # the rest
    await br.decide(refund_id=r2["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
    paddle.adjustments[1]["status"] = "succeeded"
    await br.sync(r2["id"])
    final = await booking_records.sync_booking(TXN)
    assert final["refund_status"] == "refunded" and final["refunded_minor"] == 37_036
    assert (await repo.get_pool().fetchval("SELECT status FROM booking_invoices WHERE id = $1", docs[0]["id"])) == "refunded"
    assert await repo.get_pool().fetchval("SELECT count(*) FROM booking_invoices WHERE booking_id = $1 AND kind = 'credit_note'", b["id"]) == 2


async def test_a_rejected_refund_leaves_the_booking_and_invoice_alone(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    b = await _booking(a)
    r = await _request(a)
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="reject", note="Non-refundable fare")
    after = await booking_records.sync_booking(TXN)
    assert after["refund_status"] == "rejected" and after["refunded_minor"] == 0 and after["payment_status"] == "succeeded"
    assert await repo.get_pool().fetchval("SELECT count(*) FROM booking_invoices WHERE booking_id = $1 AND kind = 'credit_note'", b["id"]) == 0


# ============================== invoice access ==============================

async def test_invoice_pdfs_open_only_through_short_lived_signed_links(tenants):
    a, b_tenant = tenants
    b = await _booking(a)
    inv = await invoices.ensure_invoice(b["id"])
    async with _client() as c:
        assert (await c.post(f"/api/agency/booking-invoices/{inv['id']}/link", headers=_auth(b_tenant))).status_code == 404                    # another agency's invoice
        link = await c.post(f"/api/agency/booking-invoices/{inv['id']}/link", headers=_auth(a))
        assert link.status_code == 200 and link.json()["expires_in_seconds"] == 900
        pdf = await c.get(link.json()["url"])
        assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF") and pdf.headers["cache-control"] == "no-store"
        assert (await c.get("/api/public/invoices/not-a-token/pdf")).status_code == 404
        expired = jwt.encode({"iid": inv["id"], "purpose": "booking-invoice-pdf", "exp": 1}, resolve_jwt_secret(), algorithm="HS256")
        assert (await c.get(f"/api/public/invoices/{expired}/pdf")).status_code == 410
        wrong_purpose = jwt.encode({"iid": inv["id"], "purpose": "something-else", "exp": 9999999999}, resolve_jwt_secret(), algorithm="HS256")
        assert (await c.get(f"/api/public/invoices/{wrong_purpose}/pdf")).status_code == 404
        forged = jwt.encode({"iid": inv["id"], "purpose": "booking-invoice-pdf", "exp": 9999999999}, "x" * 40, algorithm="HS256")
        assert (await c.get(f"/api/public/invoices/{forged}/pdf")).status_code == 404


async def test_a_customer_needs_the_booking_email_to_see_the_booking_or_get_an_invoice(tenants):
    a, _ = tenants
    b = await _booking(a)
    inv = await invoices.ensure_invoice(b["id"])
    mine = {"transaction_id": TXN, "email": a["lead"]["email"]}
    async with _client() as c:
        view = await c.post("/api/public/my-booking", json=mine)
        assert view.status_code == 200
        body = view.json()
        assert body["reference"] == b["public_ref"] and body["can_request_refund"] is True and body["invoices"][0]["number"] == inv["invoice_number"]
        assert not {"agency_commission_minor", "platform_commission_minor", "net_revenue_minor", "customer"} & set(body)              # nothing internal
        assert (await c.post("/api/public/my-booking", json={**mine, "email": "nope@example.com"})).status_code == 404
        assert (await c.post("/api/public/booking-invoices/link", json={**mine, "invoice_id": inv["id"]})).status_code == 200
        assert (await c.post("/api/public/booking-invoices/link", json={**mine, "email": "nope@example.com", "invoice_id": inv["id"]})).status_code == 404


async def test_the_refund_policy_is_published(tenants):
    async with _client() as c:
        body = (await c.get("/api/public/refund-policy")).json()
    assert body["review_hours"] == settings.refund_review_hours and len(body["sections"]) >= 5


# ============================== the tables ==============================

async def test_the_agency_table_is_scoped_and_the_admin_table_sees_everything(tenants, super_admin):
    a, b_tenant = tenants
    await _booking(a, txn="txn_tbl_a_0001")
    await _booking(b_tenant, txn="txn_tbl_b_0001")
    async with _client() as c:
        mine = (await c.get("/api/agency/bookings-table", headers=_auth(a))).json()
        assert [x["payment_reference"] for x in mine["items"]] == ["txn_tbl_a_0001"] and mine["total"] == 1
        assert "net_revenue_minor" not in mine["items"][0] and mine["items"][0]["invoice_number"].startswith("INV-")
        detail = await c.get(f"/api/agency/bookings-table/{mine['items'][0]['id']}", headers=_auth(a))
        assert detail.status_code == 200 and detail.json()["invoices"][0]["kind"] == "invoice"
        assert (await c.get(f"/api/agency/bookings-table/{mine['items'][0]['id']}", headers=_auth(b_tenant))).status_code == 404       # not B's booking
        allb = (await c.get("/api/admin/bookings-table", params={"q": "txn_tbl_"}, headers=_admin(super_admin))).json()
        assert sorted(x["payment_reference"] for x in allb["items"]) == ["txn_tbl_a_0001", "txn_tbl_b_0001"]
        assert "net_revenue_minor" in allb["items"][0] and allb["items"][0]["agency_name"]
        only_b = (await c.get("/api/admin/bookings-table", params={"agency_id": b_tenant["agency"]["id"]}, headers=_admin(super_admin))).json()
        assert [x["payment_reference"] for x in only_b["items"]] == ["txn_tbl_b_0001"]
        assert (await c.get("/api/admin/bookings-table", headers=_auth(a))).status_code == 403
        filtered = (await c.get("/api/agency/bookings-table", params={"payment_status": "awaiting_payment"}, headers=_auth(a))).json()
        assert filtered["total"] == 0
        assert (await c.get("/api/agency/bookings-table", params={"sort": "drop table"}, headers=_auth(a))).status_code == 422       # sort is a whitelist
        page = (await c.get("/api/agency/bookings-table", params={"limit": 1, "offset": 5}, headers=_auth(a))).json()
        assert page["items"] == [] and page["total"] == 1
        invs = (await c.get("/api/agency/booking-invoices", headers=_auth(a))).json()
        assert invs["total"] == 1 and invs["items"][0]["booking_ref"] == mine["items"][0]["public_ref"]
        r = await c.get("/api/admin/booking-invoices", params={"q": "inv-"}, headers=_admin(super_admin))
        assert r.status_code == 200, r.text
        assert r.json()["total"] >= 2


# ============================== pricing errors ==============================

async def test_an_invalid_price_configuration_stops_checkout_with_a_409():
    from app.main import _pricing_error
    from app.platform.pricing import PricingError

    response = await _pricing_error(None, PricingError("bad rate"))
    assert response.status_code == 409


# ============================== hotels: the server decides the price ==============================

def _hotel_request(**kw):
    from app.platform.schemas import HotelBookingRequest

    base = dict(name="Sara Khan", email="sara@example.com", phone="+971500000000", hotel_name="Central Hotel Paris", city="Paris", check_in="2026-12-01",
                check_out="2026-12-03", adults=2, total_amount="120.00", currency="USD", hotel_id="MOCK2")
    base.update(kw)
    return HotelBookingRequest(**base)


AGENCY = {"id": None, "is_platform_owned": False}


async def test_the_hotel_price_comes_from_the_server_not_the_browser(tenants, monkeypatch):
    from app.platform.routers import public

    async def fake_search(city, check_in, check_out, adults, max_results=5):
        return {"mock": {"hotels": [{"name": "Central Hotel Paris", "hotel_id": "MOCK2", "price": "120.00", "currency": "USD"}]}}

    monkeypatch.setattr(public, "search_hotels", fake_search)
    AGENCY = tenants[0]["agency"]                                                              # a real test agency (its markup is pinned to 0 %), not a global-markup-dependent stand-in
    assert await public._revalidate_hotel_offer(_hotel_request(), AGENCY) == (120.0, "USD")
    with pytest.raises(HTTPException) as moved:                                              # the page showed a cheaper price than the supplier's
        await public._revalidate_hotel_offer(_hotel_request(total_amount="20.00"), AGENCY)
    assert moved.value.status_code == 409 and moved.value.detail["new_total_amount"] == "120.00"
    assert moved.value.detail["new_customer_amount"] == "123.60"                                # 120 + 3 % platform fee
    with pytest.raises(HTTPException) as other_currency:
        await public._revalidate_hotel_offer(_hotel_request(currency="EUR"), AGENCY)
    assert other_currency.value.status_code == 409
    with pytest.raises(HTTPException) as gone:
        await public._revalidate_hotel_offer(_hotel_request(hotel_id="MOCK9"), AGENCY)
    assert gone.value.status_code == 410
    with pytest.raises(HTTPException) as bad:
        await public._revalidate_hotel_offer(_hotel_request(total_amount="abc"), AGENCY)
    assert bad.value.status_code == 422


# ============================== disputes ==============================

async def test_a_chargeback_opens_one_case_and_changes_nothing_else(tenants, monkeypatch, sent_emails):
    import json

    from app.platform import finance_repo, stripe_gateway

    a, _ = tenants
    FakePaddle(monkeypatch)
    monkeypatch.setattr(type(settings), "stripe_webhooks_enabled", property(lambda self: True))
    monkeypatch.setattr(stripe_gateway, "construct_webhook_event", lambda payload, header: json.loads(payload))
    await _paid(a, order="booked")
    await repo.get_pool().execute("UPDATE leads SET stripe_payment_intent_id = 'pi_disp_1' WHERE id = $1", a["lead"]["id"])
    run = uuid.uuid4().hex[:8]                                                                    # provider events are deduplicated across runs
    event = {"id": f"evt_cb_{run}", "type": "charge.dispute.created", "data": {"object": {"id": "dp_1", "payment_intent": "pi_disp_1", "reason": "fraudulent", "status": "needs_response"}}}
    headers = {"Stripe-Signature": "t=1,v1=ok"}
    async with _client() as c:
        assert (await c.post("/api/stripe/webhook", content=json.dumps(event), headers=headers)).status_code == 200
        again = {**event, "id": f"evt_cb2_{run}"}                                                  # a different delivery of the same dispute
        assert (await c.post("/api/stripe/webhook", content=json.dumps(again), headers=headers)).status_code == 200
    cases = [x for x in await finance_repo.list_cases(a["agency"]["id"], status="active") if x["kind"] == "payment_dispute"]
    assert len(cases) == 1
    ctx = await finance_repo.payment_context(TXN)
    assert ctx["lead_status"] == "booked" and ctx["order_status"] == "booked"                      # we never auto-refund or cancel on a dispute


async def test_the_invoice_pdf_may_be_framed_only_by_our_own_web_app(tenants):
    a, _ = tenants
    inv = await invoices.ensure_invoice((await _booking(a))["id"])
    async with _client() as c:
        pdf = await c.get(invoices.link_url(inv["id"]))
        other = await c.get("/health")
    csp = pdf.headers["content-security-policy"]
    assert csp.startswith("frame-ancestors 'self'") and "x-frame-options" not in pdf.headers
    assert "frame-ancestors 'none'" in other.headers["content-security-policy"] and other.headers["x-frame-options"] == "DENY"       # everything else stays locked


async def test_a_customer_can_use_our_booking_reference_and_a_reply_restarts_the_review_clock(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    b = await _booking(a)
    async with _client() as c:
        by_ref = await c.post("/api/public/my-booking", json={"transaction_id": b["public_ref"], "email": a["lead"]["email"]})
    assert by_ref.status_code == 200 and by_ref.json()["transaction_id"] == TXN
    r = await _request(a)
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="request_info", note="Need the airline email")
    await repo.get_pool().execute("UPDATE booking_refund_requests SET review_due_at = now() - interval '2 hours' WHERE id = $1", r["id"])
    back = await br.agency_respond(agency_id=a["agency"]["id"], user_id=a["user"]["id"], refund_id=r["id"], note="Sent it")
    assert back["status"] == "under_review" and back["review_due_at"] > (await repo.get_pool().fetchval("SELECT now()"))
