"""What a customer's message says about the conversation (opt-out, goodbye,
pause) — and that only the right ones change state."""
import pytest

from app.platform import lifecycle
from app.platform.routers import whatsapp as wa


@pytest.mark.parametrize("text", [
    "STOP", "stop", "Stop!", "unsubscribe", "opt out", "please stop messaging me", "don't message me again",
    "do not contact me", "stop the follow-ups", "إلغاء الاشتراك", "لا تراسلني",
])
def test_opt_out_phrases(text):
    assert lifecycle.classify(text) == "opt_out"


def test_bare_stop_during_booking_means_cancel_not_opt_out():
    assert lifecycle.classify("stop", in_booking=True) is None            # the booking flow cancels instead
    assert lifecycle.classify("unsubscribe", in_booking=True) == "opt_out"  # unambiguous even mid-booking


@pytest.mark.parametrize("text", ["bye", "Goodbye!", "thanks, bye", "ok bye bye", "talk to you later", "see ya", "مع السلامة"])
def test_goodbye(text):
    assert lifecycle.classify(text) == "goodbye"


@pytest.mark.parametrize("text", ["that's all", "I'm done", "thanks that's all for now", "nothing else", "all set"])
def test_wrap_up(text):
    assert lifecycle.classify(text) == "wrap_up"


@pytest.mark.parametrize("text", ["I will decide later", "let me think about it", "maybe later", "not now", "I'll get back to you"])
def test_pause(text):
    assert lifecycle.classify(text) == "pause"


@pytest.mark.parametrize("text", [
    "thanks", "thank you", "Thanks!", "stop at Rome on the way", "I want to stop in Dubai", "bye the way what about hotels",
    "plan a trip to Paris", "I want to change my trip", "I will pay later with my card please book", "", "x" * 300,
])
def test_a_courtesy_or_a_normal_request_is_never_a_signal(text):
    assert lifecycle.classify(text) is None


def test_closing_state_needs_an_unbooked_trip_and_consent():
    assert lifecycle.closing_state(has_unbooked_trip=True, opted_out=False) == "follow_up_required"
    assert lifecycle.closing_state(has_unbooked_trip=True, opted_out=True) == "closed"     # consent wins
    assert lifecycle.closing_state(has_unbooked_trip=False, opted_out=False) == "closed"


class _Rec:
    def __init__(self, monkeypatch, *, ref="TRP-AAAAA", lead_status="new"):
        self.sent, self.lifecycle, self.opt_out = [], [], []

        async def send(_ch, _to, *, kind, text=None, **_k): self.sent.append(text)
        async def set_lc(agency_id, cid, state, **kw): self.lifecycle.append((state, kw["reason"])); return True
        async def set_out(agency_id, cid, value, **kw): self.opt_out.append(value); return True
        async def trip(_conv): return (1, ref)
        async def lead(_a, _l): return {"status": lead_status}

        monkeypatch.setattr(wa, "_send_reply_via_channel", send)
        monkeypatch.setattr(wa.repo, "set_whatsapp_lifecycle", set_lc)
        monkeypatch.setattr(wa.repo, "set_whatsapp_marketing_opt_out", set_out)
        monkeypatch.setattr(wa, "_active_trip", trip)
        monkeypatch.setattr(wa.repo, "get_agency_lead", lead)


def _conv(**over):
    return {"id": 1, "lead_id": 7, "lifecycle": "active", "marketing_opt_out": False, "booking_stage": None, **over}


async def test_opt_out_records_consent_closes_and_confirms(monkeypatch):
    r = _Rec(monkeypatch)
    assert await wa._apply_lifecycle(_conv(), {}, 5, "9", "STOP") is True
    assert r.opt_out == [True] and r.lifecycle == [("closed", "opted_out")]
    assert "won't send you any follow-up" in r.sent[0]


async def test_goodbye_with_an_unbooked_trip_becomes_follow_up_required_and_says_the_reference(monkeypatch):
    r = _Rec(monkeypatch)
    assert await wa._apply_lifecycle(_conv(), {}, 5, "9", "bye") is True
    assert r.lifecycle == [("follow_up_required", "goodbye")] and "TRP-AAAAA" in r.sent[0]


async def test_goodbye_after_booking_just_closes(monkeypatch):
    r = _Rec(monkeypatch, lead_status="booked")
    await wa._apply_lifecycle(_conv(), {}, 5, "9", "bye")
    assert r.lifecycle == [("closed", "goodbye")]


async def test_goodbye_after_opting_out_never_becomes_follow_up(monkeypatch):
    r = _Rec(monkeypatch)
    await wa._apply_lifecycle(_conv(marketing_opt_out=True), {}, 5, "9", "bye")
    assert r.lifecycle == [("closed", "goodbye")]


async def test_wrap_up_is_recorded_but_left_to_the_existing_feedback_flow(monkeypatch):
    r = _Rec(monkeypatch)
    assert await wa._apply_lifecycle(_conv(), {}, 5, "9", "that's all") is False
    assert r.lifecycle and r.sent == []


async def test_pause_is_not_a_close(monkeypatch):
    r = _Rec(monkeypatch)
    assert await wa._apply_lifecycle(_conv(), {}, 5, "9", "I will decide later") is True
    assert r.lifecycle == [("paused", "pause")]


async def test_customer_returning_reactivates_but_keeps_the_opt_out(monkeypatch):
    r = _Rec(monkeypatch)
    conv = _conv(lifecycle="closed", marketing_opt_out=True)
    assert await wa._apply_lifecycle(conv, {}, 5, "9", "hello again, I need a hotel") is False
    assert r.lifecycle == [("active", "customer_returned")] and r.opt_out == []


async def _takeover_message(monkeypatch, text):
    r = _Rec(monkeypatch)
    saved = []

    async def get_conv(*_a):
        return {"id": 1, "agency_id": 5, "wa_id": "9", "thread_id": "t", "lead_id": 7, "menu_pending": False, "language": "en",
                "human_takeover": True, "awaiting_proposal_selection": False, "lifecycle": "closed", "marketing_opt_out": False,
                "booking_stage": None}

    async def noop(*_a, **_k): return None
    async def idle(_cid): return 1.0                                  # an agent is active
    async def add(_t, role, content, **_k): saved.append((role, content))

    monkeypatch.setattr(wa.repo, "get_whatsapp_conversation", get_conv)
    monkeypatch.setattr(wa.repo, "touch_whatsapp_conversation", noop)
    monkeypatch.setattr(wa.repo, "whatsapp_agent_idle_minutes", idle)
    monkeypatch.setattr(wa.repository, "add_message", add)
    msg = {"kind": "text", "text": text, "wa_id": "9", "contact_name": "A", "phone_number_id": "1"}
    await wa._handle_message_for_channel(msg, {"agency_id": 5})
    return r, saved


async def test_stop_is_honoured_even_while_an_agent_has_the_chat(monkeypatch):
    r, saved = await _takeover_message(monkeypatch, "STOP")
    assert r.opt_out == [True] and ("closed", "opted_out") in r.lifecycle           # consent recorded
    assert any("won't send you any follow-up" in (s or "") for s in r.sent)         # and acknowledged


async def test_goodbye_during_a_takeover_is_recorded_without_the_bot_speaking(monkeypatch):
    r, saved = await _takeover_message(monkeypatch, "bye")
    assert r.lifecycle and r.lifecycle[0][1] == "goodbye" and r.sent == []          # state recorded, agent's chat left alone
    assert saved == [("user", "bye")]


async def test_writing_during_a_takeover_reopens_a_closed_chat(monkeypatch):
    r, saved = await _takeover_message(monkeypatch, "actually I have a question")
    assert r.lifecycle == [("active", "customer_returned")] and r.sent == []
