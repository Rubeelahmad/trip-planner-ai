"""Manage my booking: e-mailed one-time codes, ownership on every action, and customer-run flight cancellation with a refund that keeps the
platform fee. Real Postgres; Duffel and the payment provider are fakes, so no real cancellation or refund can happen."""
import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.platform import booking_records, booking_refunds as br, commission_policy, customer_portal, notifications, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.travel_payments import ProviderError
from app.tools import flights as flights_tool
from tests.provider_fakes import FakeProvider
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_tenant_isolation_db import tenants  # noqa: F401


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.fixture(autouse=True)
def _fresh_limits():
    """Each test starts with empty rate limits (they are per visitor and would otherwise accumulate across this module's tests)."""
    from app.platform.routers import manage_booking

    for limiter in (manage_booking._code_limiter, manage_booking._verify_limiter, manage_booking._action_limiter):
        limiter._events.clear()
    yield


@pytest.fixture(autouse=True)
def _no_global_limiter(monkeypatch):
    """The per-IP route limiter (40 public writes a minute) trips when CI runs this module quickly from one address and answers 429 to the
    one-time-code requests; the manage-booking limits under test (per visitor / e-mail / booking) stay on."""
    from app.config import settings

    monkeypatch.setattr(settings, "rate_limit_enabled", False)


@pytest.fixture
async def super_admin(tenants):   # also initialises the database pool
    user = await borrow_super_admin(uuid.uuid4().hex[:8])
    yield user
    await return_super_admin(user)


@pytest.fixture
def mailed(monkeypatch):
    """Captures the one-time codes instead of e-mailing them."""
    sent = []

    async def fake(email, code, minutes, booking):
        sent.append({"email": email, "code": code, "ref": booking["public_ref"]})
        return True

    monkeypatch.setattr(notifications, "send_booking_code", fake)
    return sent


class FakeDuffel:
    """Duffel as the airline would answer: an order that can be cancelled, a quote, a confirmation. Counts every call."""

    def __init__(self, monkeypatch, *, refund="1000.00", currency="USD"):
        self.refund, self.currency = refund, currency
        self.order_cancelled = False
        self.actions = ["cancel", "change"]
        self.confirm_calls = 0
        self.confirm_error = None
        self.quote_error = None
        monkeypatch.setattr(flights_tool, "get_order", self.get_order)
        monkeypatch.setattr(flights_tool, "quote_order_cancellation", self.quote)
        monkeypatch.setattr(flights_tool, "confirm_order_cancellation", self.confirm)

    async def get_order(self, order_id):
        return {"id": order_id, "booking_reference": "ABC123", "total_amount": "1000.00", "currency": "USD", "cancelled": self.order_cancelled,
                "available_actions": self.actions, "refund_before_departure": {"allowed": True, "penalty_amount": "0.00", "penalty_currency": "USD"}, "change_before_departure": None}

    async def quote(self, order_id):
        if self.quote_error:
            raise self.quote_error
        return {"id": "ore_test_1", "refund_amount": self.refund, "refund_currency": self.currency,
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat()}

    async def confirm(self, cancellation_id):
        self.confirm_calls += 1
        await asyncio.sleep(0.02)
        if self.confirm_error:
            raise self.confirm_error
        self.order_cancelled = True
        return {"id": cancellation_id, "confirmed_at": datetime.now(timezone.utc).isoformat()}


def _status_error(code: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "https://api.duffel.test/x")
    return httpx.HTTPStatusError("boom", request=request, response=httpx.Response(code, request=request))


@pytest.fixture
async def txns():
    made = []
    yield made
    for txn in made:
        await repo.get_pool().execute("DELETE FROM bookings WHERE payment_reference = $1", txn)
        await repo.get_pool().execute("DELETE FROM flight_order_requests WHERE payment_reference = $1", txn)


async def _paid_flight(a, txns, *, product="flight", supplier=1000.0, with_order=True, markup_bps=0, super_admin=None):
    """A paid, ticketed booking priced by the real quote path (v5): supplier + agency markup + 3 % platform fee."""
    if markup_bps:
        await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0,
                                              platform_bps=markup_bps, reason="markup", model="agency_markup")
    txn = f"txn_mng_{uuid.uuid4().hex[:10]}"
    txns.append(txn)
    quote = await quote_for_agency(a["agency"], product=product, provider_base=supplier, currency="USD")
    pool = repo.get_pool()
    await pool.execute("UPDATE leads SET payment_reference = $2, status = 'new', source = 'web' WHERE id = $1", a["lead"]["id"], txn)
    await booking_records.record_checkout(lead=a["lead"], agency=a["agency"], transaction_id=txn, product=product, quote=quote,
                                          details={"description": "Flight DXB-LHR", "origin": "DXB", "destination": "LHR", "departure_date": "2099-03-12", "passengers": 1})
    if with_order:
        await pool.execute(
            "INSERT INTO flight_order_requests (agency_id, lead_id, offer_id, passenger_ids, total_amount, currency, passengers, status, payment_gateway, payment_reference, "
            "duffel_order_id, booking_reference) VALUES ($1, $2, 'off_x', '[]'::jsonb, $3, 'USD', '[]'::jsonb, 'booked', 'sandbox', $4, 'ord_test_1', 'ABC123')",
            a["agency"]["id"], a["lead"]["id"], f"{supplier:.2f}", txn)
    await pool.execute("UPDATE leads SET status = 'booked', booking_value_cents = $2, booking_currency = 'USD' WHERE id = $1", a["lead"]["id"], quote.breakdown.total_minor)
    booking = await booking_records.sync_booking(txn)
    return txn, booking


async def _wait_for_mail(mailed, before: int, seconds: float = 10.0):
    """Waits (up to `seconds`) for the code e-mail that is sent after the response, instead of sleeping a fixed time."""
    for _ in range(int(seconds / 0.05)):
        if len(mailed) > before:
            return mailed[-1]["code"]
        await asyncio.sleep(0.05)
    raise AssertionError("the one-time code e-mail never arrived")


async def _token(a, booking, mailed):
    email = a["lead"]["email"]
    async with _client() as c:
        before = len(mailed)
        await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": email})
        code = await _wait_for_mail(mailed, before)
        r = await c.post("/api/public/manage/verify", json={"reference": booking["public_ref"], "email": email, "code": code})
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['token']}"}


# ---------------------------------------------------------------- one-time codes and ownership

async def test_a_code_is_sent_only_for_a_matching_booking_and_the_answer_never_shows_which(tenants, txns, mailed):
    a, _ = tenants
    _, booking = await _paid_flight(a, txns)
    async with _client() as c:
        good = await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": a["lead"]["email"]})
        wrong_email = await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": "stranger@x.test"})
        no_booking = await c.post("/api/public/manage/code", json={"reference": "PTT-NOPE0000", "email": a["lead"]["email"]})
        await _wait_for_mail(mailed, 0)
        await asyncio.sleep(0.5)                                    # long enough for a wrong mail to show up, which would fail the assertion below
    assert good.status_code == wrong_email.status_code == no_booking.status_code == 200
    assert good.json() == wrong_email.json() == no_booking.json()                      # the same answer in every case
    assert [m["ref"] for m in mailed] == [booking["public_ref"]]                       # and only the real owner got a code
    assert len(mailed[0]["code"]) == 6 and mailed[0]["email"] == a["lead"]["email"].lower()


async def test_the_code_works_once_expires_and_is_limited_to_five_tries(tenants, txns, mailed):
    a, _ = tenants
    _, booking = await _paid_flight(a, txns)
    email = a["lead"]["email"].lower()
    async with _client() as c:
        before = len(mailed)
        await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": email})
        code = await _wait_for_mail(mailed, before)
        body = lambda c_: {"reference": booking["public_ref"], "email": email, "code": c_}
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(5):
            assert (await c.post("/api/public/manage/verify", json=body(wrong))).status_code == 400
        assert (await c.post("/api/public/manage/verify", json=body(code))).status_code == 400          # the attempts are used up: even the right code fails
        # a fresh code (after the one-minute pause) works once, then not again
        await repo.get_pool().execute("UPDATE booking_access_codes SET created_at = created_at - interval '2 minutes' WHERE booking_id = $1", booking["id"])
        before = len(mailed)
        await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": email})
        fresh = await _wait_for_mail(mailed, before)
        assert (await c.post("/api/public/manage/verify", json=body(fresh))).status_code == 200
        assert (await c.post("/api/public/manage/verify", json=body(fresh))).status_code == 400          # single use
        # an expired code is refused
        await repo.get_pool().execute("UPDATE booking_access_codes SET created_at = created_at - interval '2 minutes' WHERE booking_id = $1", booking["id"])
        before = len(mailed)
        await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": email})
        expired_code = await _wait_for_mail(mailed, before)
        await repo.get_pool().execute("UPDATE booking_access_codes SET expires_at = now() - interval '1 minute' WHERE booking_id = $1 AND used_at IS NULL", booking["id"])
        assert (await c.post("/api/public/manage/verify", json=body(expired_code))).status_code == 400


async def test_only_the_verified_owner_sees_the_booking_and_other_tokens_are_refused(tenants, txns, mailed):
    a, b = tenants
    _, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    from app.platform.security import create_access_token, create_customer_token

    async with _client() as c:
        mine = (await c.get("/api/public/manage/bookings", headers=auth)).json()["items"]
        assert [i["reference"] for i in mine] == [booking["public_ref"]]
        assert (await c.get(f"/api/public/manage/bookings/{booking['public_ref']}", headers=auth)).status_code == 200
        stranger = {"Authorization": f"Bearer {create_customer_token('someone-else@x.test')}"}
        assert (await c.get(f"/api/public/manage/bookings/{booking['public_ref']}", headers=stranger)).status_code == 404      # someone else's booking
        assert (await c.get("/api/public/manage/bookings", headers=stranger)).json()["items"] == []
        assert (await c.get("/api/public/manage/bookings")).status_code == 401                                                 # no pass
        staff = {"Authorization": f"Bearer {create_access_token(a['user']['id'], 'agency_admin', a['agency']['id'])}"}
        assert (await c.get("/api/public/manage/bookings", headers=staff)).status_code == 401                                  # a dashboard token is not a customer pass
        assert (await c.post(f"/api/public/manage/bookings/{booking['public_ref']}/cancel/quote", headers=stranger)).status_code == 404
    # and a customer pass is not a dashboard session
    async with _client() as c:
        assert (await c.get("/api/agency/bookings", headers=auth)).status_code == 401


async def test_asking_for_codes_is_rate_limited(tenants, txns, mailed):
    from app.platform.routers import manage_booking

    a, _ = tenants
    _, booking = await _paid_flight(a, txns)
    async with _client() as c:
        codes = [(await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": f"rl-{uuid.uuid4().hex[:6]}@x.test"})).status_code for _ in range(1)]
        same = [(await c.post("/api/public/manage/code", json={"reference": booking["public_ref"], "email": "limit@x.test"})).status_code for _ in range(7)]
    assert 429 in same and codes == [200]


# ---------------------------------------------------------------- cancelling a flight

async def test_the_quote_shows_exactly_what_comes_back_and_keeps_the_platform_fee(tenants, txns, mailed, super_admin, monkeypatch):
    a, _ = tenants
    FakeDuffel(monkeypatch, refund="1000.00")
    _, booking = await _paid_flight(a, txns, markup_bps=300, super_admin=super_admin)       # 1000 + 30 markup + 30 fee = 1060
    auth = await _token(a, booking, mailed)
    async with _client() as c:
        q = await c.post(f"/api/public/manage/bookings/{booking['public_ref']}/cancel/quote", headers=auth)
    assert q.status_code == 200
    bd = q.json()["breakdown"]
    assert (bd["supplier_refund_minor"], bd["agency_markup_refund_minor"], bd["platform_fee_retained_minor"], bd["customer_refund_minor"], bd["paid_minor"]) == (100_000, 3000, 3000, 103_000, 106_000)
    assert q.json()["quote_token"] and q.json()["expires_at"]


async def test_a_confirmed_cancellation_cancels_once_refunds_once_and_the_fee_stays(tenants, txns, mailed, super_admin, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch, refund="1000.00")
    provider = FakeProvider(monkeypatch)
    txn, booking = await _paid_flight(a, txns, markup_bps=300, super_admin=super_admin)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        token = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()["quote_token"]
        done = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": token})
        why = [dict(r) for r in await repo.get_pool().fetch(
            "SELECT event, detail FROM financial_audit_events WHERE entity_type = 'refund' AND entity_id = (SELECT id::text FROM booking_refund_requests WHERE payment_reference = $1) ORDER BY id", txn)]
        assert done.status_code == 200 and done.json()["status"] == "processing", why        # the provider has accepted the refund; it is not 'succeeded' until it says so
        again = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": token})
        assert again.status_code == 200 and again.json()["status"] == "processing"         # the same confirmation again changes nothing
    assert duffel.confirm_calls == 1 and provider.refund_calls == 1                        # one cancellation with the airline, one refund
    assert provider.adjustments[0]["amount"] == 103_000                                    # supplier 1000 + markup 30; the 30 platform fee is kept
    provider.adjustments[0]["status"] = "succeeded"
    refund = (await repo.get_pool().fetchrow("SELECT id FROM booking_refund_requests WHERE payment_reference = $1", txn))["id"]
    await br.sync(refund)
    after = await booking_records.sync_booking(txn)
    assert after["refunded_minor"] == 103_000 and after["supplier_status"] == "cancelled"
    ledger = [dict(r) for r in await repo.get_pool().fetch("SELECT kind, entry_type, amount_minor FROM earnings_ledger WHERE booking_id = $1", booking["id"])]
    assert not [r for r in ledger if r["kind"] == "traveller_platform_fee" and r["entry_type"] == "reversal"]      # Plan To Travel keeps its fee
    assert sum(int(r["amount_minor"]) for r in ledger if r["kind"] == "agency_markup") == 3000 - round(3000 * 103_000 / (106_000 - 3000))   # markup returned in proportion


async def test_a_partial_airline_refund_gives_a_partial_customer_refund(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    FakeDuffel(monkeypatch, refund="600.00")
    provider = FakeProvider(monkeypatch)
    _, booking = await _paid_flight(a, txns)                                               # 1000 + 30 fee = 1030, no markup
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        assert q["breakdown"]["customer_refund_minor"] == 60_000 and q["breakdown"]["supplier_penalty_minor"] == 40_000
        await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]})
    assert provider.adjustments[0]["amount"] == 60_000


async def test_a_non_refundable_ticket_is_shown_but_cannot_be_cancelled_for_nothing(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch, refund="0.00")
    provider = FakeProvider(monkeypatch)
    _, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        assert q["breakdown"]["customer_refund_minor"] == 0
        r = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]})
    assert r.status_code == 409 and duffel.confirm_calls == 0 and provider.refund_calls == 0     # nothing cancelled, nothing refunded


async def test_when_the_airline_refuses_the_cancellation_nothing_is_refunded(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)
    duffel.confirm_error = _status_error(422)
    provider = FakeProvider(monkeypatch)
    txn, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        r = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]})
    assert r.status_code == 200 and r.json()["status"] == "rejected"
    assert provider.refund_calls == 0 and duffel.confirm_calls == 1
    assert (await booking_records.sync_booking(txn))["supplier_status"] != "cancelled"


async def test_an_unclear_airline_answer_is_never_retried_and_goes_to_a_person(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)
    duffel.confirm_error = httpx.ReadTimeout("timed out")
    provider = FakeProvider(monkeypatch)
    txn, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        r = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]})
    assert r.status_code == 200 and r.json()["status"] == "under_review"
    assert duffel.confirm_calls == 1 and provider.refund_calls == 0                        # not retried, not refunded
    row = await repo.get_pool().fetchrow("SELECT status, supplier_cancellation FROM booking_refund_requests WHERE payment_reference = $1", txn)
    assert row["status"] == "under_review" and row["supplier_cancellation"] == "required"


async def test_an_unclear_answer_that_turns_out_to_be_a_cancellation_continues_to_the_refund(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)

    async def timeout_after_cancelling(cancellation_id):
        duffel.confirm_calls += 1
        duffel.order_cancelled = True                                                      # the airline did cancel, but we never heard
        raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(flights_tool, "confirm_order_cancellation", timeout_after_cancelling)
    provider = FakeProvider(monkeypatch)
    _, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        r = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]})
    assert r.json()["status"] == "processing" and duffel.confirm_calls == 1 and provider.refund_calls == 1


async def test_a_failed_payment_refund_keeps_the_cancellation_and_a_retry_never_cancels_again(tenants, txns, mailed, super_admin, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)
    provider = FakeProvider(monkeypatch)
    provider.refund_error = ProviderError("card network said no", status_code=400)
    txn, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        r = await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]})
    assert r.json()["status"] == "failed" and duffel.confirm_calls == 1
    row = await repo.get_pool().fetchrow("SELECT id, supplier_cancellation FROM booking_refund_requests WHERE payment_reference = $1", txn)
    assert row["supplier_cancellation"] == "confirmed"                                    # the airline side is done and stays done
    provider.refund_error = None
    retried = await br.decide(refund_id=row["id"], admin_id=super_admin["id"], action="retry", note=None)
    assert retried["status"] == "processing" and provider.refund_calls == 2 and len(provider.adjustments) == 1
    assert duffel.confirm_calls == 1                                                       # never cancelled twice


async def test_two_confirmations_at_once_cancel_and_refund_once(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)
    provider = FakeProvider(monkeypatch)
    _, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        q = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()
        results = await asyncio.gather(*[c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": q["quote_token"]}) for _ in range(3)])
    assert [r.status_code for r in results].count(200) >= 1
    assert duffel.confirm_calls == 1 and provider.refund_calls == 1


async def test_an_old_or_foreign_quote_cannot_be_confirmed(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)
    FakeProvider(monkeypatch)
    _, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        first = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()["quote_token"]
        second = (await c.post(f"/api/public/manage/bookings/{ref}/cancel/quote", headers=auth)).json()["quote_token"]
        assert (await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": first})).status_code == 409   # superseded
        assert (await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": "nope-nope-nope-nope"})).status_code == 404
        await repo.get_pool().execute("UPDATE customer_cancellation_quotes SET expires_at = now() - interval '1 minute' WHERE token = $1", second)
        assert (await c.post(f"/api/public/manage/bookings/{ref}/cancel/confirm", headers=auth, json={"quote_token": second})).status_code == 409   # expired
    assert duffel.confirm_calls == 0


async def test_an_order_the_airline_will_not_cancel_online_is_not_offered_a_quote(tenants, txns, mailed, monkeypatch):
    a, _ = tenants
    duffel = FakeDuffel(monkeypatch)
    duffel.actions = ["change"]                                                           # no 'cancel' among the available actions
    _, booking = await _paid_flight(a, txns)
    auth = await _token(a, booking, mailed)
    async with _client() as c:
        r = await c.post(f"/api/public/manage/bookings/{booking['public_ref']}/cancel/quote", headers=auth)
    assert r.status_code == 409 and "ask our team" in r.json()["detail"].lower()


# ---------------------------------------------------------------- hotels and anything not instant: a request a person handles

async def test_a_hotel_cancellation_is_a_request_that_cannot_be_approved_without_the_supplier_side(tenants, txns, mailed, super_admin, monkeypatch):
    a, _ = tenants
    FakeProvider(monkeypatch)
    txn, booking = await _paid_flight(a, txns, product="hotel", with_order=False)
    auth = await _token(a, booking, mailed)
    ref = booking["public_ref"]
    async with _client() as c:
        detail = (await c.get(f"/api/public/manage/bookings/{ref}", headers=auth)).json()
        assert detail["actions"][0]["mode"] == "request"                                    # no instant cancellation for a hotel
        r = await c.post(f"/api/public/manage/bookings/{ref}/cancel/request", headers=auth, json={"reason": "Plans changed"})
        assert r.status_code == 201 and r.json()["status"] == "requested"
        again = await c.post(f"/api/public/manage/bookings/{ref}/cancel/request", headers=auth, json={"reason": "again"})
        assert again.status_code == 409                                                     # one open request per booking
    row = await repo.get_pool().fetchrow("SELECT id, supplier_cancellation, reason FROM booking_refund_requests WHERE payment_reference = $1", txn)
    assert row["supplier_cancellation"] == "required" and "Hotel cancellation request" in row["reason"]
    with pytest.raises(br.RefundError) as e:
        await br.decide(refund_id=row["id"], admin_id=super_admin["id"], action="approve", note=None, confirm=True)
    assert e.value.status_code == 409                                                       # the hotel must be cancelled with the supplier first


async def test_filters_and_the_customers_own_financial_breakdown(tenants, txns, mailed, super_admin, monkeypatch):
    a, _ = tenants
    FakeDuffel(monkeypatch)
    FakeProvider(monkeypatch)
    _, booking = await _paid_flight(a, txns, markup_bps=300, super_admin=super_admin)
    auth = await _token(a, booking, mailed)
    async with _client() as c:
        upcoming = (await c.get("/api/public/manage/bookings?status=upcoming", headers=auth)).json()["items"]
        cancelled = (await c.get("/api/public/manage/bookings?status=cancelled", headers=auth)).json()["items"]
        detail = (await c.get(f"/api/public/manage/bookings/{booking['public_ref']}", headers=auth)).json()
    assert [i["reference"] for i in upcoming] == [booking["public_ref"]] and cancelled == []
    assert detail["breakdown"] == {"supplier_minor": 100_000, "agency_markup_minor": 3000, "platform_fee_minor": 3000, "tax_minor": 0, "payment_fee_minor": 0, "total_minor": 106_000}
    assert detail["brand"]["name"] and "passengers" not in str(detail).lower().replace("travellers", "")      # no passenger details are exposed in the list view
