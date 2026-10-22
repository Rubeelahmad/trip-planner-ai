"""Booking payments: secure payment links, duplicate-payment protection, the reconciliation queue, and customer refunds that
only a Super Admin can approve. Real Postgres; the payment provider is a fake (no real money, no network)."""
import asyncio
import json
import uuid

import httpx
import pytest

from app.config import settings
from app.platform import booking_refunds as br, finance_repo, payment_links, payment_reconcile, repo
from app.platform.travel_payments import ProviderError
from tests.provider_fakes import FakeProvider
from app.platform.security import create_access_token
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)

TXN = "txn_test_0001aaaa"


@pytest.fixture(autouse=True)
def sent_emails(monkeypatch):
    """Nothing in these tests may send a real email (SMTP is configured in .env); every send is captured instead."""
    from app.platform import email_gateway

    sent = []

    async def fake_send(to, subject, text, **kw):
        sent.append((to, subject))

    monkeypatch.setattr(email_gateway, "send_email", fake_send)
    monkeypatch.setattr(type(settings), "smtp_enabled", property(lambda self: True))
    return sent


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _auth(t):
    return {"Authorization": f"Bearer {create_access_token(t['user']['id'], 'agency_admin', t['agency']['id'])}"}


async def _paid(a, *, txn=TXN, cents=37036, order=None, source="whatsapp"):
    """Marks the tenant's lead as having paid `txn`, optionally with a flight order in the given state."""
    pool = repo.get_pool()
    await pool.execute("UPDATE leads SET payment_reference = $2, status = 'booked', booking_value_cents = $3, booking_currency = 'USD', "
                       "source = $4 WHERE id = $1", a["lead"]["id"], txn, cents, source)
    if order:
        await pool.execute(
            "INSERT INTO flight_order_requests (agency_id, lead_id, offer_id, passenger_ids, total_amount, currency, passengers, status, "
            "payment_gateway, payment_reference, duffel_order_id, booking_reference, customer_facing_amount, agency_markup_amount, "
            "platform_fee_amount, markup_bps, platform_fee_bps) VALUES ($1, $2, 'off_x', '[]'::jsonb, '352.72', 'USD', '[]'::jsonb, $3, 'sandbox', $4, "
            "$5, $6, '370.36', '17.64', '3.53', 500, 100)",
            a["agency"]["id"], a["lead"]["id"], order, txn, "ord_1" if order == "booked" else None, "ABC123" if order == "booked" else None)


async def _unpaid(a, *, txn=TXN):
    await repo.get_pool().execute("UPDATE leads SET payment_reference = $2, status = 'new' WHERE id = $1", a["lead"]["id"], txn)


FakePaddle = FakeProvider      # the tests below were written against Paddle; the provider-neutral fake has the same surface


# ============================== payment links ==============================

async def test_a_link_opens_checkout_only_while_the_server_says_it_can_be_paid(tenants, monkeypatch):
    a, b = tenants
    paddle = FakePaddle(monkeypatch)
    await _unpaid(a)
    token = await payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=TXN, amount_cents=37036, currency="USD")
    assert (await finance_repo.get_payment_link(token))["token_hash"] != token                      # only a hash is stored

    r = await payment_links.resolve(token=token)
    assert r["state"] == "ready" and r["can_pay"] and r["transaction_id"] == TXN and r["amount_cents"] == 37036

    assert (await payment_links.resolve(token="not-a-real-token"))["state"] == "invalid"
    assert (await payment_links.resolve(token=None, transaction_id="txn_unknown"))["state"] == "invalid"

    paddle.payment_status = "processing"                                                            # money is being collected right now
    r = await payment_links.resolve(token=token)
    assert r["state"] == "processing" and not r["can_pay"] and "transaction_id" not in r

    paddle.payment_status, paddle.attempt_failed = "requires_payment", True                         # the attempt failed: a retry is allowed
    r = await payment_links.resolve(token=token)
    assert r["state"] == "ready" and r["previous_attempt_failed"] is True

    paddle.payment_status = "failed"
    assert (await payment_links.resolve(token=token))["state"] == "failed"
    paddle.payment_status = "cancelled"
    assert (await payment_links.resolve(token=token))["state"] == "cancelled"


async def test_an_expired_or_replaced_link_cannot_start_a_payment(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _unpaid(a)
    old = await payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=TXN, amount_cents=1, currency="USD")
    new = await payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=TXN, amount_cents=1, currency="USD")
    assert (await payment_links.resolve(token=old))["state"] == "cancelled"                          # superseded by the newer link
    assert (await payment_links.resolve(token=new))["can_pay"] is True

    await repo.get_pool().execute("UPDATE payment_links SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", finance_repo.hash_token(new))
    r = await payment_links.resolve(token=new)
    assert r["state"] == "expired" and not r["can_pay"] and paddle.cancel_calls == 1                 # the provider was asked to cancel the unpaid payment
    assert (await payment_links.resolve(token=new))["state"] == "expired"                           # and it stays closed


async def test_an_already_paid_link_never_reopens_checkout_and_a_refresh_changes_nothing(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="booked")
    token = await payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=TXN, amount_cents=37036, currency="USD")
    for _ in range(3):                                                                              # refresh, new tab, back button
        r = await payment_links.resolve(token=token)
        assert r["state"] == "paid" and r["can_pay"] is False and r["booking_outcome"] == "confirmed" and "transaction_id" not in r
    assert paddle.payment_calls == 0                                                                 # decided from our own record; no provider call, no second charge path
    assert (await finance_repo.get_payment_link(token))["status"] == "paid"


async def test_paid_but_ticketing_failed_is_reported_as_paid_with_a_booking_issue(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await payment_links.resolve(token=await payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=TXN, amount_cents=1, currency="USD"))
    assert r["state"] == "paid" and r["booking_outcome"] == "issue"                                 # payment succeeded; the booking is a separate state


async def test_a_collected_payment_not_yet_applied_is_applied_by_the_server_not_the_browser(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _unpaid(a)
    paddle.payment_status = "paid"                                                                   # the provider says collected; our webhook hasn't landed
    r = await payment_links.resolve(transaction_id=TXN)                                              # the legacy ?txn= form, same checks
    assert r["state"] == "paid" and r["can_pay"] is False
    assert (await repo.get_pool().fetchval("SELECT status FROM leads WHERE id = $1", a["lead"]["id"])) == "booked"    # applied by the server


async def test_a_link_cannot_be_used_across_agencies(tenants, monkeypatch):
    a, b = tenants
    FakePaddle(monkeypatch)
    await _unpaid(a)
    assert (await payment_links.resolve(transaction_id=TXN, agency_key=b["agency"]["public_key"]))["state"] == "invalid"   # B's key, A's payment
    assert (await payment_links.resolve(transaction_id=TXN, agency_key=a["agency"]["public_key"]))["can_pay"] is True
    async with _client() as c:
        body = (await c.get("/api/public/pay/resolve", params={"txn": TXN, "agency": b["agency"]["public_key"]})).json()
    assert body == {"state": "invalid", "can_pay": False}                                           # nothing about A's payment leaks


async def test_concurrent_resolutions_all_agree_and_only_one_link_is_live(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    await _unpaid(a)
    tokens = await asyncio.gather(*[payment_links.create_link(agency=a["agency"], lead=a["lead"], transaction_id=TXN, amount_cents=1, currency="USD") for _ in range(5)])
    live = await repo.get_pool().fetchval("SELECT count(*) FROM payment_links WHERE lead_id = $1 AND status = 'active'", a["lead"]["id"])
    assert live == 1 and len(set(tokens)) == 5                                                       # five racing creators, exactly one survives


# ============================== reconciliation ==============================

async def test_the_reconciler_queues_paid_but_unfulfilled_bookings_and_never_orders_or_refunds(tenants, monkeypatch):
    a, b = tenants
    FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    boom = []
    from app.tools import flights as flights_tool

    async def no_order(*args, **kw):
        boom.append("order")

    monkeypatch.setattr(flights_tool, "create_order", no_order)
    stats = await payment_reconcile.reconcile_once()
    assert stats["cases_opened"] >= 1
    stats_again = await payment_reconcile.reconcile_once()                                           # safe to rerun: no duplicate case
    cases = [c for c in await finance_repo.list_cases(a["agency"]["id"]) if c["payment_reference"] == TXN]
    assert len(cases) == 1 and cases[0]["kind"] == "ticketing_failed" and cases[0]["status"] == "open"
    assert boom == [] and stats_again["cases_opened"] == 0                                           # it never created an airline order
    assert await finance_repo.list_cases(b["agency"]["id"]) == []                                    # another agency sees nothing


async def test_cases_are_agency_scoped_and_need_a_resolution(tenants, monkeypatch):
    a, b = tenants
    FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    case = await finance_repo.open_case(agency_id=a["agency"]["id"], lead_id=a["lead"]["id"], order_id=None, transaction_id=TXN, kind="ticketing_failed")
    async with _client() as c:
        assert (await c.post(f"/api/agency/booking-cases/{case['id']}", json={"status": "resolved", "resolution": "refunded"}, headers=_auth(b))).status_code == 404
        assert (await c.post(f"/api/agency/booking-cases/{case['id']}", json={"status": "resolved"}, headers=_auth(a))).status_code == 422
        ok = await c.post(f"/api/agency/booking-cases/{case['id']}", json={"status": "resolved", "resolution": "rebooked", "note": "new fare"}, headers=_auth(a))
        assert ok.status_code == 200 and ok.json()["status"] == "resolved"
        assert (await c.post(f"/api/agency/booking-cases/{case['id']}", json={"status": "in_progress"}, headers=_auth(a))).status_code == 404   # resolved stays resolved
        assert (await c.get("/api/agency/booking-cases", params={"status": "active"}, headers=_auth(a))).json()["cases"] == []
        assert (await c.get("/api/admin/operations", headers=_auth(a))).status_code in (401, 403)       # not for agency users


# ============================== refunds ==============================

async def _request(a, **kw):
    args = {"transaction_id": TXN, "email": a["lead"]["email"], "reason": "I can no longer travel"}
    args.update(kw)
    return await br.request_refund(**args)


async def test_a_refund_request_moves_no_money_and_is_validated_on_the_server(tenants, monkeypatch, sent_emails):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _unpaid(a)
    with pytest.raises(br.RefundError) as e:
        await _request(a)
    assert e.value.status_code == 409                                                                # not paid: nothing to refund

    await _paid(a, order="failed")
    with pytest.raises(br.RefundError) as e:
        await _request(a, email="someone.else@example.com")
    assert e.value.status_code == 404                                                                # wrong email: same answer as "no such booking"
    with pytest.raises(br.RefundError) as e:
        await _request(a, amount_cents=99_999_999)
    assert e.value.status_code == 422                                                                # more than was paid

    r = await _request(a)
    assert r["status"] == "requested" and r["requested_cents"] == 37036 and r["paid_cents"] == 37036
    assert paddle.refund_calls == 0 and paddle.adjustments == []                                      # asking refunds nothing
    with pytest.raises(br.RefundError) as e:
        await _request(a)
    assert e.value.status_code == 409                                                                # one open request per payment (also enforced by the DB)
    events = [x["event"] for x in await finance_repo.list_audit("refund", r["id"])]
    assert events == ["requested"]
    assert len(sent_emails) >= 2 and a["lead"]["email"] in [to for to, _ in sent_emails]            # customer acknowledgement + agency notice (+ Super Admin when configured)


async def test_only_the_owning_agency_can_see_a_refund_and_no_agency_can_decide_it(tenants, monkeypatch):
    a, b = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    async with _client() as c:
        assert (await c.get(f"/api/agency/customer-refunds/{r['id']}", headers=_auth(b))).status_code == 404
        assert r["id"] not in [x["id"] for x in (await c.get("/api/agency/customer-refunds", headers=_auth(b))).json()["refunds"]]
        assert r["id"] in [x["id"] for x in (await c.get("/api/agency/customer-refunds", headers=_auth(a))).json()["refunds"]]
        # the agency's decision endpoint is gone: only the platform decides, and an agency admin is not a Super Admin
        assert (await c.post(f"/api/agency/customer-refunds/{r['id']}/decision", json={"action": "approve", "confirm": True}, headers=_auth(a))).status_code in (404, 405)
        assert (await c.post(f"/api/admin/customer-refunds/{r['id']}/decision", json={"action": "approve", "confirm": True}, headers=_auth(a))).status_code == 403
        # an agency can reply, but only on its own request
        assert (await c.post(f"/api/agency/customer-refunds/{r['id']}/respond", json={"note": "The airline confirmed a full refund"}, headers=_auth(b))).status_code == 404
        assert (await c.post(f"/api/agency/customer-refunds/{r['id']}/respond", json={"note": "The airline confirmed a full refund"}, headers=_auth(a))).status_code == 200
    assert paddle.refund_calls == 0
    events = [x["event"] for x in await finance_repo.list_audit("refund", r["id"])]
    assert events == ["requested", "agency_responded"]


async def test_the_super_admin_review_flow_notifies_each_step_once(tenants, monkeypatch, sent_emails):
    a, _ = tenants
    FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    assert r["review_due_at"] is not None                                                              # the 24-hour promise has a deadline
    agency_mail = a["agency"]["contact_email"]
    review = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="start_review", note=None)
    assert review["status"] == "under_review"
    with pytest.raises(br.RefundError):
        await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="start_review", note=None)   # already under review
    info = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="request_info", note="Please send the airline email")
    assert info["status"] == "needs_info"
    back = await br.agency_respond(agency_id=a["agency"]["id"], user_id=a["user"]["id"], refund_id=r["id"], note="Attached to the case")
    assert back["status"] == "under_review"                                                            # the reply puts it back in the queue
    customer = [s for to, s in sent_emails if to == a["lead"]["email"]]
    assert customer == ["We received your refund request - " + a["agency"]["name"], "Your refund request is under review - " + a["agency"]["name"],
                        "More information needed for your refund - " + a["agency"]["name"]]
    agency_subjects = [s for to, s in sent_emails if to == agency_mail]
    assert any("received by Plan To Travel" in s for s in agency_subjects) and any("under review" in s for s in agency_subjects)


async def test_approval_needs_explicit_confirmation_and_rejection_needs_a_reason(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    uid, ag = a["user"]["id"], a["agency"]["id"]
    with pytest.raises(br.RefundError) as e:
        await br.decide(refund_id=r["id"], admin_id=uid, action="approve", note=None, confirm=False)
    assert e.value.status_code == 422 and paddle.refund_calls == 0
    with pytest.raises(br.RefundError) as e:
        await br.decide(refund_id=r["id"], admin_id=uid, action="reject", note="", confirm=False)
    assert e.value.status_code == 422
    done = await br.decide(refund_id=r["id"], admin_id=uid, action="reject", note="Non-refundable fare", confirm=False)
    assert done["status"] == "rejected" and done["reviewed_by"] == uid and paddle.refund_calls == 0
    with pytest.raises(br.RefundError) as e:                                                         # a decided request cannot be decided again
        await br.decide(refund_id=r["id"], admin_id=uid, action="approve", note=None, confirm=True)
    assert e.value.status_code == 409


async def test_an_approved_refund_is_processing_until_the_provider_confirms_it(tenants, monkeypatch, sent_emails):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    uid, ag = a["user"]["id"], a["agency"]["id"]
    done = await br.decide(refund_id=r["id"], admin_id=uid, action="approve", note="ok", confirm=True)
    assert done["status"] == "processing" and done["provider_refund_id"] == "ref_1" and done["approved_cents"] == 37036    # accepted is not completed
    paddle.adjustments[0]["status"] = "succeeded"
    done = await br.sync(r["id"])
    assert done["status"] == "succeeded" and done["completed_at"] is not None
    await br.sync(r["id"])                                                                           # re-running a finished refund does nothing
    assert paddle.refund_calls == 1
    events = [x["event"] for x in await finance_repo.list_audit("refund", r["id"])]
    assert events == ["requested", "approved", "execution_started", "provider_refund_created", "succeeded"]
    with pytest.raises(br.RefundError):                                                              # the payment is now fully refunded
        await _request(a)
    customer_mails = [s for to, s in sent_emails if to == a["lead"]["email"]]
    assert customer_mails == ["We received your refund request - " + a["agency"]["name"], "Your refund was approved - " + a["agency"]["name"],
                              "Your refund has been issued - " + a["agency"]["name"]]                # one email per step, never repeated


async def test_two_simultaneous_approvals_create_exactly_one_refund(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    uid, ag = a["user"]["id"], a["agency"]["id"]
    results = await asyncio.gather(
        *[br.decide(refund_id=r["id"], admin_id=uid, action="approve", note=None, confirm=True) for _ in range(4)],
        return_exceptions=True)
    winners = [x for x in results if isinstance(x, dict)]
    losers = [x for x in results if isinstance(x, br.RefundError)]
    assert len(winners) == 1 and len(losers) == 3 and all(x.status_code == 409 for x in losers)
    assert paddle.refund_calls == 1 and len(paddle.adjustments) == 1                                  # one refund at the provider, not four


async def test_a_provider_timeout_never_creates_a_second_refund(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    uid, ag = a["user"]["id"], a["agency"]["id"]
    paddle.refund_error = ProviderError("read timeout")                           # outcome unknown: Paddle may have created it
    done = await br.decide(refund_id=r["id"], admin_id=uid, action="approve", note=None, confirm=True)
    assert done["status"] == "processing" and done["provider_refund_id"] is None and done["provider_status"] == "unconfirmed"
    # Paddle had in fact created it: the next reconciliation finds it by its tag and adopts it instead of creating another.
    paddle.refund_error = None
    paddle.adjustments.append({"id": "adj_real", "status": "succeeded", "tag": f"booking-refund:{r['public_ref']}", "amount": 37036})
    done = await br.sync(r["id"])
    assert done["status"] == "succeeded" and done["provider_refund_id"] == "adj_real" and paddle.refund_calls == 1


async def test_repeated_provider_failures_end_in_failed_for_a_person_not_endless_retries(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    paddle.refund_error = ProviderError("unreachable")
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    for _ in range(br.MAX_PROVIDER_ATTEMPTS):
        done = await br.sync(r["id"])
    assert done["status"] == "failed" and "provider" in (done["failure_reason"] or "").lower()
    assert await finance_repo.refunded_or_pending_cents(TXN) == 0                                     # a failed refund frees the payment for a new request


async def test_a_refusal_from_the_provider_fails_the_refund_at_once(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    r = await _request(a)
    paddle.refund_error = ProviderError("invalid amount", 400)
    done = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    assert done["status"] == "failed" and paddle.refund_calls == 1


def _fake_duffel(monkeypatch, *, refund_amount="200.00", quote_error=None, confirm_error=None):
    """The airline side of a cancellation, without the network: a quote, then a confirmation."""
    from app.tools import flights as flights_tool

    calls = {"quote": 0, "confirm": 0}

    async def quote(order_id):
        calls["quote"] += 1
        if quote_error:
            raise quote_error
        return {"id": "ore_1", "refund_amount": refund_amount, "refund_currency": "USD", "expires_at": None}

    async def confirm(cancellation_id):
        calls["confirm"] += 1
        if confirm_error:
            raise confirm_error
        return {"id": cancellation_id}

    monkeypatch.setattr(flights_tool, "quote_order_cancellation", quote)
    monkeypatch.setattr(flights_tool, "confirm_order_cancellation", confirm)
    return calls


async def test_a_live_airline_booking_is_cancelled_with_the_airline_before_the_money_goes_back(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    calls = _fake_duffel(monkeypatch, refund_amount="176.36")                                        # the airline keeps half of its 352.72
    await _paid(a, order="booked")                                                                    # a ticketed flight
    r = await _request(a)
    assert r["supplier_cancellation"] == "required"
    admin = a["user"]["id"]
    done = await br.decide(refund_id=r["id"], admin_id=admin, action="approve", note=None, confirm=True)
    assert calls == {"quote": 1, "confirm": 1}                                                       # the airline order was cancelled by the approval itself
    assert done["supplier_cancellation"] == "confirmed" and done["supplier_cancellation_id"] == "ore_1"
    assert done["approved_cents"] == 18_518 and done["supplier_refund_minor"] == 17_636              # the customer's refund follows the airline's: half of 370.36
    assert done["status"] == "processing" and paddle.refund_calls == 1


async def test_if_the_airline_refuses_the_cancellation_nothing_is_approved_and_no_money_moves(tenants, monkeypatch):
    import httpx

    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    err = httpx.RequestError("airline down")
    calls = _fake_duffel(monkeypatch, confirm_error=err)
    await _paid(a, order="booked")
    r = await _request(a)
    with pytest.raises(br.RefundError) as e:
        await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    assert e.value.status_code == 502 and paddle.refund_calls == 0
    after = await finance_repo.get_refund_any(r["id"])
    assert after["status"] == "under_review" and after["approved_cents"] is None and after["supplier_cancellation"] == "required"   # undone, can be retried
    calls_ok = _fake_duffel(monkeypatch)                                                              # the airline recovers
    done = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    assert done["status"] == "processing" and calls_ok["confirm"] == 1 and paddle.refund_calls == 1
    assert calls["confirm"] == 1                                                                      # the failed attempt confirmed nothing


async def test_a_quote_failure_approves_nothing_and_a_manual_cancellation_can_be_confirmed(tenants, monkeypatch):
    import httpx

    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    _fake_duffel(monkeypatch, quote_error=httpx.RequestError("down"))
    await _paid(a, order="booked")
    r = await _request(a)
    with pytest.raises(br.RefundError) as e:
        await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    assert e.value.status_code == 502 and (await finance_repo.get_refund_any(r["id"]))["status"] == "requested"
    done = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note="cancelled by phone", confirm=True, supplier_cancellation_done=True)
    assert done["supplier_cancellation"] == "confirmed" and done["status"] == "processing" and paddle.refund_calls == 1


async def test_the_supplier_quote_is_a_preview_that_suggests_the_customer_refund(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    calls = _fake_duffel(monkeypatch, refund_amount="352.72")
    await _paid(a, order="booked")
    r = await _request(a)
    out = await br.supplier_quote(r["id"], admin_id=a["user"]["id"])
    assert calls == {"quote": 1, "confirm": 0} and out["suggested_cents"] == 37_036                 # a full airline refund suggests the whole payment
    stored = await finance_repo.get_refund_any(r["id"])
    assert stored["status"] == "requested" and stored["suggested_cents"] == 37_036 and stored["supplier_quote"]["id"] == "ore_1"


async def test_a_failed_refund_can_be_retried_without_cancelling_the_airline_again(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    calls = _fake_duffel(monkeypatch)
    await _paid(a, order="booked")
    r = await _request(a)
    paddle.refund_error = ProviderError("refused", 400)                                               # the payment refund fails after the airline was cancelled
    failed = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    assert failed["status"] == "failed" and failed["supplier_cancellation"] == "confirmed" and calls["confirm"] == 1
    paddle.refund_error = None
    again = await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="retry", note="provider fixed")
    assert again["status"] == "processing" and calls["confirm"] == 1                                  # no second airline cancellation
    with pytest.raises(br.RefundError):
        await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="retry", note=None)       # only a failed refund can be retried


async def test_the_refund_cannot_exceed_what_is_left_and_partial_refunds_add_up(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed", cents=10_000)
    uid, ag = a["user"]["id"], a["agency"]["id"]
    r1 = await _request(a, amount_cents=4_000)
    await br.decide(refund_id=r1["id"], admin_id=uid, action="approve", note=None, confirm=True)
    paddle.adjustments[0]["status"] = "succeeded"
    await br.sync(r1["id"])
    r2 = await _request(a, amount_cents=6_000)                                                        # exactly the rest
    with pytest.raises(br.RefundError) as e:
        await br.decide(refund_id=r2["id"], admin_id=uid, action="approve", note=None, confirm=True, amount_cents=6_001)
    assert e.value.status_code == 422
    with pytest.raises(br.RefundError):
        await _request(a, amount_cents=1)                                                             # r2 is still open
    # a refund already made elsewhere at the provider is noticed before another is created
    paddle.adjustments.append({"id": "adj_ext", "status": "succeeded", "tag": "manual", "amount": 9000})
    done = await br.decide(refund_id=r2["id"], admin_id=uid, action="approve", note=None, confirm=True)
    assert done["status"] == "failed" and "already been refunded" in done["failure_reason"] and paddle.refund_calls == 1


async def test_a_successful_refund_reverses_commission_proportionally_and_only_once(tenants, monkeypatch):
    a, _ = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="booked", cents=37036)
    order = await repo.get_pool().fetchrow("SELECT id FROM flight_order_requests WHERE lead_id = $1", a["lead"]["id"])
    earned = await repo.create_booking_ledger_entry(
        lead_id=a["lead"]["id"], agency_id=a["agency"]["id"], flight_order_request_id=order["id"], channel="flight_booking", event_type="earned",
        provider_base_amount=352.72, agency_markup_amount=17.64, platform_fee_amount=3.53, customer_facing_amount=370.36, currency="USD",
        markup_bps=500, platform_fee_bps=100, payment_gateway="paddle", gateway_reference=TXN)
    r = await _request(a, amount_cents=18_518)                                                        # half
    await br.decide(refund_id=r["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True, supplier_cancellation_done=True)
    paddle.adjustments[0]["status"] = "succeeded"
    await br.sync(r["id"])
    await br._reverse_ledger(await finance_repo.get_refund_any(r["id"]))                              # a second call adds nothing
    rows = await repo.get_pool().fetch("SELECT * FROM booking_ledger_entries WHERE flight_order_request_id = $1 AND event_type = 'reversed'", order["id"])
    assert len(rows) == 1 and rows[0]["reversed_entry_id"] == earned["id"]
    assert float(rows[0]["customer_facing_amount"]) == pytest.approx(185.18, abs=0.02)                 # about half of 370.36
    assert float(rows[0]["agency_markup_amount"]) == pytest.approx(8.82, abs=0.02)
    assert float((await repo.get_pool().fetchrow("SELECT customer_facing_amount FROM booking_ledger_entries WHERE id = $1", earned["id"]))["customer_facing_amount"]) == 370.36   # history untouched


async def test_the_customer_view_hides_internal_details(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    async with _client() as c:
        made = await c.post("/api/public/booking-refunds", json={"transaction_id": TXN, "email": a["lead"]["email"], "reason": "Changed my plans"})
        assert made.status_code == 201
        body = made.json()
        assert set(body) == {"reference", "status", "currency", "requested_cents", "approved_cents", "requested_at", "agency_note", "review_due_at"}
        assert (await c.post("/api/public/booking-refunds", json={"transaction_id": TXN, "email": a["lead"]["email"], "reason": "again please"})).status_code == 409
        assert (await c.post("/api/public/booking-refunds", json={"transaction_id": TXN, "email": "nope@example.com", "reason": "Changed my plans"})).status_code == 404
        status = await c.post("/api/public/booking-refunds/status", json={"transaction_id": TXN, "email": a["lead"]["email"]})
        assert status.status_code == 200 and status.json()["refunds"][0]["reference"] == body["reference"]
        assert (await c.post("/api/public/booking-refunds/status", json={"transaction_id": TXN, "email": "nope@example.com"})).status_code == 404


# ============================== webhooks ==============================

def _stripe_event(event_id, event_type, obj):
    return {"id": event_id, "type": event_type, "data": {"object": obj}}


def _install_stripe_webhook(monkeypatch, applied):
    """The webhook route with signature checking replaced: a payload is 'forged' unless the header says it is good."""
    from app.platform import stripe_gateway
    from app.platform.routers import stripe_webhook as wh

    monkeypatch.setattr(type(settings), "stripe_webhooks_enabled", property(lambda self: True))

    def construct(payload, header):
        if not header.endswith("good"):
            import stripe

            raise stripe.error.SignatureVerificationError("bad", header)
        return json.loads(payload)

    monkeypatch.setattr(stripe_gateway, "construct_webhook_event", construct)

    async def fake_apply(**kw):
        applied.append(kw)

    monkeypatch.setattr(wh, "apply_lead_booking_payment", fake_apply)
    return wh


async def test_webhooks_are_verified_deduplicated_and_never_downgrade_a_paid_booking(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    applied = []
    _install_stripe_webhook(monkeypatch, applied)
    await _paid(a, order="booked")
    event_id = f"evt_dup_{uuid.uuid4().hex[:8]}"
    event = _stripe_event(event_id, "checkout.session.completed", {"id": TXN, "payment_status": "paid", "amount_total": 37036, "currency": "usd",
                                                                    "metadata": {"booking_lead_id": str(a["lead"]["id"])}, "payment_intent": "pi_1"})
    async with _client() as c:
        bad = await c.post("/api/stripe/webhook", content=json.dumps(event), headers={"Stripe-Signature": "t=1,v1=bad"})
        assert bad.status_code == 400 and applied == []                                               # forged: rejected, nothing applied
        good = {"Stripe-Signature": "t=1,v1=good"}
        assert (await c.post("/api/stripe/webhook", content=json.dumps(event), headers=good)).status_code == 200
        assert (await c.post("/api/stripe/webhook", content=json.dumps(event), headers=good)).status_code == 200     # provider retry / duplicate
        assert len(applied) == 1 and applied[0]["gateway"] == "stripe"                                # applied once
        failed = _stripe_event(f"evt_fail_{uuid.uuid4().hex[:8]}", "payment_intent.payment_failed", {"id": "pi_1"})
        assert (await c.post("/api/stripe/webhook", content=json.dumps(failed), headers=good)).status_code == 200
    ctx = await finance_repo.payment_context(TXN)
    assert ctx["lead_status"] == "booked" and ctx["order_status"] == "booked"                          # a late failure event changed nothing


async def test_a_failed_delivery_is_retried_and_visible_to_operators(tenants, monkeypatch):
    a, _ = tenants
    FakePaddle(monkeypatch)
    calls = {"n": 0}
    applied = []
    wh = _install_stripe_webhook(monkeypatch, applied)

    async def flaky_apply(**kw):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("database hiccup")

    monkeypatch.setattr(wh, "apply_lead_booking_payment", flaky_apply)
    event_id = f"evt_retry_{uuid.uuid4().hex[:8]}"
    event = _stripe_event(event_id, "checkout.session.completed", {"id": "sbx_retry_1", "payment_status": "paid", "amount_total": 100, "currency": "usd",
                                                                   "metadata": {"booking_lead_id": "1"}})
    h = {"Stripe-Signature": "t=1,v1=good"}
    async with _client() as c:
        assert (await c.post("/api/stripe/webhook", content=json.dumps(event), headers=h)).status_code == 500        # Stripe will retry
        assert event_id in [p["event_id"] for p in await finance_repo.list_provider_event_problems()]                # operators can see it
        assert (await c.post("/api/stripe/webhook", content=json.dumps(event), headers=h)).status_code == 200        # the retry is processed
    assert calls["n"] == 2 and event_id not in [p["event_id"] for p in await finance_repo.list_provider_event_problems()]
    await repo.get_pool().execute("DELETE FROM provider_events WHERE event_id = $1", event_id)


async def test_a_stale_paddle_travel_event_is_ignored_and_never_applied_to_a_booking(tenants, monkeypatch):
    """Paddle is not a travel payment provider: even a validly signed event for a travel booking must not change one."""
    from app.platform import paddle_gateway

    a, _ = tenants
    await _unpaid(a)
    monkeypatch.setattr(type(settings), "paddle_webhooks_enabled", property(lambda self: True))
    monkeypatch.setattr(paddle_gateway, "verify_webhook_signature", lambda payload, header: True)
    event = {"event_id": f"evt_pd_{uuid.uuid4().hex[:8]}", "event_type": "transaction.completed",
             "data": {"id": TXN, "currency_code": "USD", "details": {"totals": {"total": "37036"}}, "custom_data": {"booking_lead_id": str(a["lead"]["id"])}}}
    async with _client() as c:
        r = await c.post("/api/paddle/webhook", content=json.dumps(event), headers={"Paddle-Signature": "ts=1;h1=x", "Content-Type": "application/json"})
    assert r.status_code == 200
    assert (await repo.get_pool().fetchval("SELECT status FROM leads WHERE id = $1", a["lead"]["id"])) != "booked"


async def test_an_agency_can_open_a_refund_for_its_own_failed_booking_but_it_is_still_only_a_request(tenants, monkeypatch, sent_emails):
    a, b = tenants
    paddle = FakePaddle(monkeypatch)
    await _paid(a, order="failed")
    case = await finance_repo.open_case(agency_id=a["agency"]["id"], lead_id=a["lead"]["id"], order_id=None, transaction_id=TXN, kind="ticketing_failed")
    async with _client() as c:
        assert (await c.post(f"/api/agency/booking-cases/{case['id']}/refund", json={}, headers=_auth(b))).status_code == 404       # not B's case
        made = await c.post(f"/api/agency/booking-cases/{case['id']}/refund", json={"reason": "We could not ticket the flight"}, headers=_auth(a))
        assert made.status_code == 201 and made.json()["status"] == "requested" and made.json()["requested_cents"] == 37036
        assert (await c.post(f"/api/agency/booking-cases/{case['id']}/refund", json={}, headers=_auth(a))).status_code == 409         # one open request per payment
    assert paddle.refund_calls == 0 and paddle.adjustments == []                                      # no money has moved
    events = await finance_repo.list_audit("refund", made.json()["id"])
    assert events[0]["event"] == "requested" and events[0]["actor_type"] == "agency_user" and events[0]["actor_id"] == a["user"]["id"]
    assert a["lead"]["email"] in [to for to, _ in sent_emails]                                          # the customer is told it was started
    done = await br.decide(refund_id=made.json()["id"], admin_id=a["user"]["id"], action="approve", note=None, confirm=True)
    assert done["status"] == "processing" and paddle.refund_calls == 1                                  # money moves only at the approval step
