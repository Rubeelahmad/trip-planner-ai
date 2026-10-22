"""A travel payment is applied as soon as the provider says it was collected, never before, and the customer and agency are told
what really happened. Offline."""
import pytest

from app.platform import booking_payments
from app.platform.travel_payments import service as tp_service
from tests.provider_fakes import FakeProvider


@pytest.mark.parametrize("status,applies", [("paid", True), ("requires_payment", False), ("processing", False), ("failed", False), ("cancelled", False), ("expired", False)])
async def test_booking_sync_applies_a_collected_payment_not_an_unpaid_one(monkeypatch, status, applies):
    applied = []

    async def fake_apply(**kw):
        applied.append(kw)

    provider = FakeProvider(monkeypatch)
    provider.payment_status = status
    monkeypatch.setattr(booking_payments, "apply_lead_booking_payment", fake_apply)
    await tp_service.sync_payment("sbx_x")
    assert bool(applied) is applies
    if applies:
        assert applied[0]["amount_cents"] == 37036 and applied[0]["reference"] == "sbx_x" and applied[0]["gateway"] == "sandbox"


def test_each_outcome_has_an_honest_customer_message():
    texts = booking_payments._CONFIRMATION_TEXT
    assert set(texts) == {"booked", "failed", "awaiting_agent"}
    assert "booked" not in texts["failed"].lower().replace("rebook", "") and "agent" in texts["failed"]
    assert "refund" in texts["failed"] and "don't need to pay again" in texts["failed"]
    assert "agent" in texts["awaiting_agent"] and "payment link" in texts["awaiting_agent"]


async def test_the_agency_is_alerted_live_and_by_email_only_when_a_person_must_act(monkeypatch):
    events, emails = [], []

    async def fake_broadcast(agency_id, event):
        events.append((agency_id, event))

    async def fake_email(agency, info):
        emails.append(info["outcome"])

    async def fake_agency(agency_id):
        return {"id": agency_id, "name": "A"}

    from app.platform import notifications, repo, ws_manager

    monkeypatch.setattr(ws_manager.manager, "broadcast", fake_broadcast)
    monkeypatch.setattr(notifications, "notify_agency_booking_needs_action", fake_email)
    monkeypatch.setattr(repo, "get_agency", fake_agency)
    lead = {"id": 7, "agency_id": 3, "name": "Rubeel"}
    for outcome in ("booked", "failed", "awaiting_agent"):
        await booking_payments._alert_agency_of_payment(lead, outcome, 37036, "USD", None)
    assert [e[1]["outcome"] for e in events] == ["booked", "failed", "awaiting_agent"]     # the dashboard hears about every payment
    assert emails == ["failed", "awaiting_agent"]                                          # an email only where someone has to act
