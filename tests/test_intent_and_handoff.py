"""Intent routing, live-fare re-check, handoff summary and stale-menu handling."""
import pytest

from app.config import settings
from app.db import repository
from app.platform import email_templates as tpl
from app.platform import handoff, intent_router
from app.platform.intent_router import Intent
from app.platform.routers import whatsapp as wa


# --- intent rules -----------------------------------------------------------------------

@pytest.mark.parametrize("text,expected", [
    ("show my trips", Intent.MY_TRIPS), ("what are my saved trips", Intent.MY_TRIPS),
    ("send the pdf again", Intent.RESEND_ITINERARY), ("can you resend my itinerary", Intent.RESEND_ITINERARY),
    ("what changed since last time", Intent.VERSION_HISTORY), ("go back to the previous version", Intent.VERSION_HISTORY),
    ("I want to talk to a human", Intent.HUMAN_HANDOFF), ("call me please", Intent.HUMAN_HANDOFF),
    ("please cancel my booking", Intent.CANCEL_OR_REFUND), ("I want a refund", Intent.CANCEL_OR_REFUND),
    ("my card payment failed", Intent.PAYMENT_ISSUE), ("I was charged twice", Intent.PAYMENT_ISSUE),
    ("book it", Intent.BOOK_TRIP), ("let's book", Intent.BOOK_TRIP), ("pay now", Intent.BOOK_TRIP),
    ("change my flight", Intent.CHANGE_FLIGHT), ("find me a cheaper hotel", Intent.CHANGE_HOTEL),
    ("move the dates by a week", Intent.CHANGE_DATES), ("reduce my budget to 3000", Intent.CHANGE_BUDGET),
    ("actually make it for 5 people", Intent.CHANGE_TRAVELLERS),
])
def test_rules_recognise_operations(text, expected):
    assert intent_router.classify_rules(text).intent == expected


@pytest.mark.parametrize("text", [
    "Plan a 7-day trip to Rome for 4 people", "plan a holiday in Bali, budget around 3000 USD",
    "weekend in Barcelona for 2 adults", "hello", "I love sunny beaches",
])
def test_planning_requests_are_not_mistaken_for_commands(text):
    routed = intent_router.classify_rules(text)
    assert routed is None or routed.intent == Intent.NEW_TRIP


def test_risk_and_confirmation_flags():
    assert intent_router.classify_rules("book it").needs_confirmation is True
    assert intent_router.classify_rules("book it").risk == "high"
    assert intent_router.classify_rules("cancel my booking").risk == "high"
    assert intent_router.classify_rules("change my hotel").risk == "medium"
    assert intent_router.classify_rules("show my trips").risk == "low"


def test_essay_length_messages_go_to_the_planner():
    assert intent_router.classify_rules("change my flight " + "and more details " * 40) is None


class FakeLLM:
    def __init__(self, result=None, error=None):
        self.result, self.error = result, error

    def with_structured_output(self, schema):
        outer = self

        class _Chain:
            async def ainvoke(self, _messages):
                if outer.error:
                    raise outer.error
                return schema(**outer.result)
        return _Chain()


async def test_llm_fallback_is_used_only_when_rules_miss():
    llm = FakeLLM({"intent": "my_trips", "confidence": 0.92})
    assert (await intent_router.classify("could I see the stuff we planned before?", llm)).intent == Intent.MY_TRIPS
    assert (await intent_router.classify("could I see the stuff we planned before?", llm)).source == "llm"
    # rules win and the model is never consulted
    boom = FakeLLM(error=RuntimeError("must not be called"))
    assert (await intent_router.classify("cancel my booking", boom)).source == "rules"


async def test_llm_low_confidence_or_failure_falls_back_to_the_planner():
    assert (await intent_router.classify("hmm maybe", FakeLLM({"intent": "book_trip", "confidence": 0.4}))).intent == Intent.UNKNOWN
    assert (await intent_router.classify("hmm maybe", FakeLLM(error=RuntimeError("rate limited")))).intent == Intent.UNKNOWN
    assert (await intent_router.classify("hmm maybe", None)).intent == Intent.UNKNOWN


# --- live fare re-check ---------------------------------------------------------------

async def test_revalidate_flight_outcomes(monkeypatch):
    flight = {"offer_id": "off_1", "price": "400.00"}

    async def live(price):
        async def get_offer(_id):
            return {"price": price} if price is not None else None
        return get_offer

    monkeypatch.setattr(wa.flights_tool, "get_offer", await live("401.00"))
    assert (await wa._revalidate_flight(flight)) == ("ok", 401.0)            # within tolerance
    monkeypatch.setattr(wa.flights_tool, "get_offer", await live("470.00"))
    assert (await wa._revalidate_flight(flight)) == ("changed", 470.0)        # moved more than the tolerance
    monkeypatch.setattr(wa.flights_tool, "get_offer", await live(None))
    assert (await wa._revalidate_flight(flight)) == ("expired", None)

    async def down(_id):
        raise RuntimeError("provider down")
    monkeypatch.setattr(wa.flights_tool, "get_offer", down)
    assert (await wa._revalidate_flight(flight)) == ("unavailable", None)      # never charge on a guess


async def test_revalidate_skips_sample_offers(monkeypatch):
    async def must_not_run(_id):
        raise AssertionError("sample offers must not hit the provider")
    monkeypatch.setattr(wa.flights_tool, "get_offer", must_not_run)
    assert (await wa._revalidate_flight({"offer_id": "mock-1", "price": "249.00"}))[0] == "ok"


# --- handoff ---------------------------------------------------------------------------

VALUES = {
    "trip_request": {"origin": "Dubai", "destination": "London", "start_date": "2026-11-01", "end_date": "2026-11-05", "adults": 2},
    "selected_flight": {"offer_id": "o1", "price": "412.50", "currency": "USD", "itineraries": [{"segments": [
        {"from": "DXB", "to": "LHR", "departure": "2026-11-01T09:00:00", "arrival": "2026-11-01T13:00:00",
         "carrier": "EK", "carrier_name": "Emirates", "flight_number": "3"}]}]},
    "selected_hotel": {"hotel_id": "h1", "name": "Grand Plaza", "price": "185.00", "currency": "USD", "room_type": "DELUXE"},
    "trip_search_id": 7,
}


@pytest.fixture
def fake_repository(monkeypatch):
    async def trip_root_id(_id): return 7
    async def get_trip_search(_id): return {"public_ref": "TRP-7K42M"}
    async def list_trip_versions(_id): return [{"version": 2, "change_summary": "Hotel: A → B", "notes": ["Your flight changed — check the arrival time."]}]
    async def list_messages(_t):
        return [{"role": "user", "content": "my card is 4242424242424242 please book"}, {"role": "assistant", "content": "Which hotel would you like?"}]
    monkeypatch.setattr(repository, "trip_root_id", trip_root_id)
    monkeypatch.setattr(repository, "get_trip_search", get_trip_search)
    monkeypatch.setattr(repository, "list_trip_versions", list_trip_versions)
    monkeypatch.setattr(repository, "list_messages", list_messages)


async def test_handoff_summary_has_what_an_agent_needs(fake_repository):
    conv = {"thread_id": "t", "wa_id": "971500000000", "contact_name": "Ann", "failure_count": 0}
    s = await handoff.build_summary(conv, {"name": "Ann Lee", "email": "ann@example.com"}, reason="custom_proposal", values=VALUES)
    assert s["customer"] == {"name": "Ann Lee", "phone": "971500000000", "email": "ann@example.com"}
    assert s["trip"]["reference"] == "TRP-7K42M" and s["trip"]["destination"] == "London"
    assert "2 adults" in s["trip"]["travellers"] and "Emirates" in s["trip"]["flight"] and "Grand Plaza" in s["trip"]["hotel"]
    assert s["trip"]["version"].startswith("v2") and s["trip"]["check"]
    assert s["open_question"] == "Which hotel would you like?"
    assert "custom proposal" in s["why"].lower() and s["recommended_action"]


async def test_handoff_summary_never_leaks_card_numbers(fake_repository):
    conv = {"thread_id": "t", "wa_id": "9715", "contact_name": "Ann", "failure_count": 0}
    s = await handoff.build_summary(conv, None, reason="customer_requested", values=VALUES)
    assert "4242424242424242" not in str(s) and "4242424242424242" not in handoff.to_text(s)


async def test_handoff_summary_works_with_nothing_but_the_conversation(monkeypatch):
    async def list_messages(_t): return []
    monkeypatch.setattr(repository, "list_messages", list_messages)
    s = await handoff.build_summary({"thread_id": "t", "wa_id": "9715", "contact_name": "Bo"}, None, reason="repeated_failures", values={})
    assert s["customer"]["name"] == "Bo" and s["trip"]["destination"] is None
    assert "failed several times" in s["why"]
    assert "Handoff" in handoff.to_text(s)


async def test_handoff_email_renders_and_escapes(fake_repository):
    conv = {"thread_id": "t", "wa_id": "971500000000", "contact_name": "<b>Ann</b>", "failure_count": 0}
    s = await handoff.build_summary(conv, {"name": "<script>x</script>", "email": "a@b.co"}, reason="booking_request", values=VALUES)
    html = tpl.handoff_html(s, {"name": "Blue Sky"}, dashboard_url="https://x.test/agency/leads")
    assert html.startswith("<!doctype html>") and "needs you" in html and "Open the conversation" in html
    assert "<script>x</script>" not in html


# --- stale menus ---------------------------------------------------------------------------

class _Calls:
    def __init__(self):
        self.sent, self.menu_pending = [], []


@pytest.fixture
def stale_env(monkeypatch):
    calls = _Calls()

    async def send(channel, wa_id, *, kind, text=None, payload=None):
        calls.sent.append(kind)

    async def set_menu_pending(_cid, pending):
        calls.menu_pending.append(pending)

    class _Snap:
        interrupts = []
        values = {}

    class _Graph:
        async def aget_state(self, _cfg):
            return _Snap()

    monkeypatch.setattr(wa, "_send_reply_via_channel", send)
    monkeypatch.setattr(wa.repo, "set_whatsapp_conversation_menu_pending", set_menu_pending)
    monkeypatch.setattr(wa, "get_graph", lambda: _Graph())
    return calls


def _conv(**over):
    base = {"id": 1, "thread_id": "t", "itinerary_review_pending": False, "booking_offer_pending": False, "menu_pending": False}
    base.update(over)
    return base


async def test_old_itinerary_menu_tap_is_stale_and_gets_a_fresh_menu(stale_env):
    assert await wa._handle_stale_tap(_conv(), {}, "9", "change_hotel") is True
    assert stale_env.sent[-1] == "menu"


async def test_current_itinerary_menu_tap_is_not_stale(stale_env):
    assert await wa._handle_stale_tap(_conv(itinerary_review_pending=True), {}, "9", "change_hotel") is False


async def test_flight_option_tap_with_no_pending_selection_is_stale(stale_env):
    assert await wa._handle_stale_tap(_conv(), {}, "9", "2") is True
    assert await wa._handle_stale_tap(_conv(), {}, "9", "skip") is True


async def test_old_main_menu_tap_still_starts_the_action(stale_env):
    conv = _conv()
    assert await wa._handle_stale_tap(conv, {}, "9", "plan_ai") is False
    assert conv["menu_pending"] is True and stale_env.menu_pending == [True]


async def test_old_book_now_tap_is_stale(stale_env):
    assert await wa._handle_stale_tap(_conv(), {}, "9", "book_now") is True
    assert await wa._handle_stale_tap(_conv(booking_offer_pending=True), {}, "9", "book_now") is False
