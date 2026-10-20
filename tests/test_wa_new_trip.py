"""'Plan a new trip' must start clean: no destination or dates are ever carried
over from an earlier conversation's first message or saved planner state."""
from app.platform.routers import whatsapp as wa

KEYS = (
    "awaiting_proposal_selection", "human_takeover", "booking_stage", "awaiting_email", "awaiting_reference",
    "awaiting_packages_destination", "itinerary_review_pending", "booking_offer_pending", "awaiting_feedback",
    "feedback_requested", "style_stage", "email_asked",
)


def _conv(**over):
    base = {k: False for k in KEYS}
    base.update(id=1, agency_id=5, wa_id="9", thread_id="t", lead_id=None, menu_pending=True, language="en", style_stage=None)
    base.update(over)
    return base


class _Env:
    def __init__(self, monkeypatch, history):
        self.sent, self.resets, self.styles, self.ai = [], [], [], []
        conv = _conv()

        async def get_conv(*_a): return conv
        async def noop(*_a, **_k): return None
        async def list_messages(_tid): return history
        async def reset(tid): self.resets.append(tid)
        async def send(_ch, _to, *, kind, **_k): self.sent.append(kind)
        async def style(_cid, stage): self.styles.append(stage)
        async def run_ai(_c, _ch, _a, _w, _v, message, **_k): self.ai.append(message)

        async def agency(_id): return {"id": 5, "name": "A", "credits_balance": 10}

        monkeypatch.setattr(wa.repo, "get_agency", agency)
        monkeypatch.setattr(wa.repo, "get_whatsapp_conversation", get_conv)
        monkeypatch.setattr(wa.repo, "touch_whatsapp_conversation", noop)
        monkeypatch.setattr(wa.repo, "set_whatsapp_conversation_menu_pending", noop)
        monkeypatch.setattr(wa.repo, "set_whatsapp_conversation_style_stage", style)
        monkeypatch.setattr(wa.repository, "list_messages", list_messages)
        monkeypatch.setattr(wa, "reset_thread_state", reset)
        monkeypatch.setattr(wa, "_send_reply_via_channel", send)
        monkeypatch.setattr(wa, "_run_ai_and_reply", run_ai)

    async def tap_plan(self):
        msg = {"kind": "button", "button_id": "plan_ai", "wa_id": "9", "contact_name": "A", "button_title": "Plan a new trip"}
        await wa._handle_message_for_channel(msg, {"agency_id": 5})


async def test_plan_new_trip_after_an_earlier_trip_starts_clean(monkeypatch):
    history = [
        {"role": "user", "content": "Hi can you help me to plan a trip for 5 days to Indonesia"},
        {"role": "assistant", "content": "Which flight would you like?"},
        {"role": "user", "content": "Hi"},
    ]
    env = _Env(monkeypatch, history)
    await env.tap_plan()
    assert env.resets == ["t"]                 # the old planner state is discarded
    assert env.ai == []                        # the old request is NOT replayed to the planner
    assert env.sent == ["styles"] and env.styles == ["ask"]


async def test_first_message_trip_details_are_still_used_on_a_brand_new_conversation(monkeypatch):
    history = [{"role": "user", "content": "plan 5 days in Rome for two people"}]
    env = _Env(monkeypatch, history)
    await env.tap_plan()
    assert env.resets == []
    assert env.ai and "Rome" in env.ai[0]
