"""After a trip is booked, a question about it goes to a person (the planner would re-draft the
itinerary); a new-trip request and an un-booked customer are left alone. And a typed change request
while "which trip?" is open is acted on, not rejected as a bad reference."""
import pytest

from app.platform.routers import whatsapp as wa


class _Rec:
    def __init__(self, monkeypatch, status="booked"):
        self.handoffs, self.sent = [], []

        async def lead(_a, _l): return {"status": status}
        async def hand_off(conv, channel, agency_id, wa_id, reason, text): self.handoffs.append((reason, text))

        monkeypatch.setattr(wa.repo, "get_agency_lead", lead)
        monkeypatch.setattr(wa, "_hand_off", hand_off)


CONV = {"id": 1, "lead_id": 7}


@pytest.mark.parametrize("text", [
    "Can I add extra baggage?", "how do I choose seats", "hello, one more question", "What time is check-in",
    "I want to add a meal", "is the hotel near the beach?",
])
async def test_questions_about_a_booked_trip_go_to_an_agent(monkeypatch, text):
    r = _Rec(monkeypatch)
    assert await wa._booked_followup(CONV, {}, 5, "9", text) is True
    assert r.handoffs and r.handoffs[0][0] == "booking_change" and "already booked" in r.handoffs[0][1]


@pytest.mark.parametrize("text", ["Plan a trip to Paris for 4 days", "I'd like a holiday in Rome", "thanks", "Dubai"])
async def test_new_trip_requests_and_plain_statements_are_left_to_the_planner(monkeypatch, text):
    r = _Rec(monkeypatch)
    assert await wa._booked_followup(CONV, {}, 5, "9", text) is False and r.handoffs == []


async def test_an_unbooked_customer_is_not_handed_off(monkeypatch):
    r = _Rec(monkeypatch, status="new")
    assert await wa._booked_followup(CONV, {}, 5, "9", "Can I add extra baggage?") is False and r.handoffs == []


async def test_no_lead_no_handoff(monkeypatch):
    r = _Rec(monkeypatch)
    assert await wa._booked_followup({"id": 1, "lead_id": None}, {}, 5, "9", "Can I add baggage?") is False


async def test_change_request_typed_while_asked_for_a_reference_is_acted_on(monkeypatch):
    routed, sent = [], []

    async def noop(*_a, **_k): return None
    async def route(conv, channel, agency_id, wa_id, visitor_id, text): routed.append((visitor_id, text)); return True
    async def send(_ch, _to, *, kind, text=None, **_k): sent.append(text)

    monkeypatch.setattr(wa.repo, "set_whatsapp_conversation_awaiting_reference", noop)
    monkeypatch.setattr(wa, "_route_intent", route)
    monkeypatch.setattr(wa, "_send_reply_via_channel", send)
    await wa._resolve_edit_reference({"id": 1, "thread_id": "t"}, {}, 5, "9", "I want to change the hotel")
    assert routed == [("wa-9", "I want to change the hotel")] and sent == []

    # and a reply that is neither a reference nor a change request still gets the helpful hint
    await wa._resolve_edit_reference({"id": 1, "thread_id": "t"}, {}, 5, "9", "blue")
    assert sent and "trip reference" in sent[0]
