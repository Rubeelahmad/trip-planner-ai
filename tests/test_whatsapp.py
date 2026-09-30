"""Unit tests for the WhatsApp integration's pure logic: payload parsing,
signature verification, reply-text derivation, and the token-encryption
helper — no live Meta API calls and no database (see repo.py's WhatsApp
functions, exercised end-to-end against a live server per HISTORY.md's
convention for DB-backed flows)."""
import hashlib
import hmac

import httpx
import pytest
import respx
from cryptography.fernet import Fernet

from app.platform import crypto
from app.platform.whatsapp_gateway import (
    format_interrupt_message,
    parse_booking_choice,
    parse_inbound_messages,
    parse_itinerary_review_choice,
    parse_resume_value,
    reply_text_from_turn_result,
    send_button_menu,
    send_list_menu,
    verify_signature,
)

SAMPLE_PAYLOAD = {
    "entry": [
        {
            "changes": [
                {
                    "value": {
                        "metadata": {"phone_number_id": "1234567890"},
                        "contacts": [{"wa_id": "971501234567", "profile": {"name": "Ahmed"}}],
                        "messages": [
                            {"from": "971501234567", "type": "text", "text": {"body": "Hi, I want to visit Dubai"}}
                        ],
                    }
                }
            ]
        }
    ]
}


def test_parse_inbound_messages_extracts_text_message():
    out = parse_inbound_messages(SAMPLE_PAYLOAD)
    assert out == [
        {
            "phone_number_id": "1234567890",
            "wa_id": "971501234567",
            "contact_name": "Ahmed",
            "kind": "text",
            "text": "Hi, I want to visit Dubai",
        }
    ]


def test_parse_inbound_messages_extracts_button_tap():
    payload = {
        "entry": [{"changes": [{"value": {
            "metadata": {"phone_number_id": "1234567890"},
            "contacts": [{"wa_id": "971501234567", "profile": {"name": "Ahmed"}}],
            "messages": [{
                "from": "971501234567", "type": "interactive",
                "interactive": {"type": "button_reply", "button_reply": {"id": "search_hotels", "title": "Search Hotels"}},
            }],
        }}]}]
    }
    out = parse_inbound_messages(payload)
    assert out == [
        {
            "phone_number_id": "1234567890",
            "wa_id": "971501234567",
            "contact_name": "Ahmed",
            "kind": "button",
            "button_id": "search_hotels",
            "button_title": "Search Hotels",
        }
    ]


def test_parse_inbound_messages_extracts_list_reply_as_button():
    # A tap on a list-menu row (see send_list_menu, used for the greeting
    # menu) collapses to the same "button" shape as a reply-buttons tap —
    # callers don't need to know which menu style produced it.
    payload = {
        "entry": [{"changes": [{"value": {
            "metadata": {"phone_number_id": "1"},
            "messages": [{"from": "1", "type": "interactive", "interactive": {"type": "list_reply", "list_reply": {"id": "plan_ai", "title": "Plan a trip"}}}],
        }}]}]
    }
    out = parse_inbound_messages(payload)
    assert out == [{"phone_number_id": "1", "wa_id": "1", "contact_name": None, "kind": "button", "button_id": "plan_ai", "button_title": "Plan a trip"}]


def test_parse_inbound_messages_skips_interactive_without_any_reply():
    # Some other interactive subtype (e.g. a native flow response) we
    # don't build for — must not crash or be mistaken for a button tap.
    payload = {
        "entry": [{"changes": [{"value": {
            "metadata": {"phone_number_id": "1"},
            "messages": [{"from": "1", "type": "interactive", "interactive": {"type": "nfm_reply", "nfm_reply": {"response_json": "{}"}}}],
        }}]}]
    }
    assert parse_inbound_messages(payload) == []


def test_parse_inbound_messages_skips_status_only_payloads():
    # Delivery/read receipts arrive through the same webhook with a
    # "statuses" key instead of "messages" — must not be mistaken for a
    # real inbound message.
    payload = {"entry": [{"changes": [{"value": {"metadata": {"phone_number_id": "1"}, "statuses": [{"status": "read"}]}}]}]}
    assert parse_inbound_messages(payload) == []


def test_parse_inbound_messages_skips_non_text_types():
    payload = {
        "entry": [{"changes": [{"value": {
            "metadata": {"phone_number_id": "1"},
            "messages": [{"from": "1", "type": "image", "image": {"id": "abc"}}],
        }}]}]
    }
    assert parse_inbound_messages(payload) == []


def test_parse_inbound_messages_handles_missing_contact_profile():
    payload = {
        "entry": [{"changes": [{"value": {
            "metadata": {"phone_number_id": "1"},
            "messages": [{"from": "971500000000", "type": "text", "text": {"body": "hi"}}],
        }}]}]
    }
    out = parse_inbound_messages(payload)
    assert out[0]["contact_name"] is None


@respx.mock
async def test_send_button_menu_posts_expected_interactive_payload():
    route = respx.post("https://graph.facebook.com/v21.0/123/messages").mock(
        return_value=httpx.Response(200, json={"messages": [{"id": "wamid.abc"}]})
    )
    await send_button_menu(
        phone_number_id="123", access_token="tok", to="971500000000",
        body_text="Choose one", buttons=[("plan_ai", "Plan with AI"), ("search_hotels", "Search Hotels")],
    )
    assert route.called
    sent = route.calls.last.request
    assert sent.headers["Authorization"] == "Bearer tok"
    import json as _json
    body = _json.loads(sent.content)
    assert body["type"] == "interactive"
    assert body["interactive"]["type"] == "button"
    assert body["interactive"]["body"]["text"] == "Choose one"
    ids = [b["reply"]["id"] for b in body["interactive"]["action"]["buttons"]]
    assert ids == ["plan_ai", "search_hotels"]


@respx.mock
async def test_send_list_menu_posts_expected_interactive_payload():
    route = respx.post("https://graph.facebook.com/v21.0/123/messages").mock(
        return_value=httpx.Response(200, json={"messages": [{"id": "wamid.abc"}]})
    )
    await send_list_menu(
        phone_number_id="123", access_token="tok", to="971500000000",
        body_text="Choose one", button_label="See options",
        rows=[("plan_ai", "Plan a trip", "Full itinerary"), ("search_flights", "Book flights", "Compare flights")],
    )
    assert route.called
    sent = route.calls.last.request
    import json as _json
    body = _json.loads(sent.content)
    assert body["interactive"]["type"] == "list"
    assert body["interactive"]["action"]["button"] == "See options"
    rows = body["interactive"]["action"]["sections"][0]["rows"]
    assert [r["id"] for r in rows] == ["plan_ai", "search_flights"]
    assert rows[0]["title"] == "Plan a trip"


def test_verify_signature_accepts_matching_hmac():
    secret = "app-secret"
    body = b'{"a":1}'
    header = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    assert verify_signature(secret, body, header) is True


def test_verify_signature_rejects_tampered_body():
    secret = "app-secret"
    header = "sha256=" + hmac.new(secret.encode(), b"original", hashlib.sha256).hexdigest()
    assert verify_signature(secret, b"tampered", header) is False


def test_verify_signature_rejects_missing_or_malformed_header():
    assert verify_signature("secret", b"body", None) is False
    assert verify_signature("secret", b"body", "not-sha256-prefixed") is False


def test_reply_text_from_clarify_interrupt_returns_the_question():
    result = {"status": "interrupted", "interrupt": {"type": "clarify", "question": "How many travelers?"}}
    assert reply_text_from_turn_result(result, "https://example.com") == "How many travelers?"


def test_reply_text_from_selection_interrupt_renders_numbered_list():
    result = {
        "status": "interrupted",
        "interrupt": {
            "type": "flight_selection",
            "question": "Which flight would you like?",
            "options": [
                {"option_id": "0", "price": 612, "currency": "USD", "labels": ["Cheapest"]},
                {"option_id": "1", "price": 910, "currency": "USD", "labels": ["Fastest"]},
            ],
        },
    }
    text = reply_text_from_turn_result(result, "https://example.com/?agency=pk_x")
    assert "1. USD 612 (Cheapest)" in text
    assert "2. USD 910 (Fastest)" in text
    assert "Reply with the number" in text
    assert "https://example.com" not in text


def test_format_interrupt_message_hotel_selection():
    payload = {
        "type": "hotel_selection",
        "question": "Which hotel would you like?",
        "options": [{"option_id": "0", "name": "Grand Hyatt", "price": 200, "currency": "USD", "labels": ["Top rated"]}],
    }
    text = format_interrupt_message(payload)
    assert "1. Grand Hyatt — USD 200 (Top rated)" in text


def test_format_interrupt_message_approval():
    payload = {"type": "approval", "itinerary": "Day 1: arrive in Tokyo..."}
    text = format_interrupt_message(payload)
    assert "Day 1: arrive in Tokyo..." in text
    assert "yes" in text.lower()


def test_format_interrupt_message_includes_error_prefix_on_retry():
    payload = {"type": "flight_selection", "error": "Sorry, I didn't get that.", "question": "Pick one:", "options": []}
    text = format_interrupt_message(payload)
    assert text.startswith("Sorry, I didn't get that.")


def test_parse_resume_value_selection_by_number():
    payload = {"type": "flight_selection", "options": [{"option_id": "0"}, {"option_id": "1"}, {"option_id": "2"}]}
    assert parse_resume_value(payload, "2") == {"option_id": "1"}


def test_parse_resume_value_selection_by_keyword():
    payload = {
        "type": "hotel_selection",
        "options": [
            {"option_id": "0", "labels": ["Cheapest"]},
            {"option_id": "1", "labels": ["Top rated"]},
        ],
    }
    assert parse_resume_value(payload, "I want the cheapest one") == {"option_id": "0"}


def test_parse_resume_value_approval_affirmative():
    assert parse_resume_value({"type": "approval"}, "Yes looks good!") == {"decision": "approve"}


def test_parse_resume_value_approval_revise():
    result = parse_resume_value({"type": "approval"}, "Can you make it cheaper?")
    assert result == {"decision": "revise", "feedback": "Can you make it cheaper?"}


def test_parse_resume_value_clarify_passthrough():
    assert parse_resume_value({"type": "clarify"}, "5 days") == {"answer": "5 days"}


def test_parse_booking_choice_book_keywords():
    for text in ["book", "Book Now", "1", "I'd like to pay now", "let's proceed"]:
        assert parse_booking_choice(text) == "book"


def test_parse_booking_choice_agent_keywords():
    for text in ["agent", "2", "can I talk to a human?", "call me instead"]:
        assert parse_booking_choice(text) == "agent"


def test_parse_booking_choice_unmatched_returns_none():
    assert parse_booking_choice("can you change the hotel?") is None


def test_parse_itinerary_review_choice_confirm():
    for text in ["1", "confirm", "Confirm this trip", "yes", "looks good"]:
        assert parse_itinerary_review_choice(text) == "confirm"


def test_parse_itinerary_review_choice_change_flight():
    for text in ["2", "can you change the flight?", "I want a different flight"]:
        assert parse_itinerary_review_choice(text) == "change_flight"


def test_parse_itinerary_review_choice_change_hotel():
    for text in ["3", "change the hotel please", "a different hotel would be better"]:
        assert parse_itinerary_review_choice(text) == "change_hotel"


def test_parse_itinerary_review_choice_custom():
    for text in ["4", "I want a custom proposal", "can I talk to an agent"]:
        assert parse_itinerary_review_choice(text) == "custom"


def test_parse_itinerary_review_choice_unmatched_returns_none():
    assert parse_itinerary_review_choice("what's the weather like there?") is None


def test_reply_text_completed_short_reply_passes_through():
    result = {"status": "completed", "reply": "Here's your itinerary for Dubai!"}
    assert reply_text_from_turn_result(result, "https://example.com") == "Here's your itinerary for Dubai!"


def test_reply_text_completed_long_reply_truncates_with_link():
    result = {"status": "completed", "reply": "x" * 5000}
    text = reply_text_from_turn_result(result, "https://example.com")
    assert len(text) < 4000
    assert "https://example.com" in text


def test_encrypt_decrypt_roundtrip(monkeypatch):
    key = Fernet.generate_key().decode()
    monkeypatch.setattr(crypto.settings, "whatsapp_token_encryption_key", key)
    token = crypto.encrypt_secret("EAAG_super_secret_access_token")
    assert token != "EAAG_super_secret_access_token"
    assert crypto.decrypt_secret(token) == "EAAG_super_secret_access_token"


def test_encrypt_without_key_configured_raises(monkeypatch):
    monkeypatch.setattr(crypto.settings, "whatsapp_token_encryption_key", "")
    with pytest.raises(crypto.EncryptionNotConfigured):
        crypto.encrypt_secret("secret")


def test_decrypt_tampered_ciphertext_raises(monkeypatch):
    key = Fernet.generate_key().decode()
    monkeypatch.setattr(crypto.settings, "whatsapp_token_encryption_key", key)
    token = crypto.encrypt_secret("secret")
    with pytest.raises(ValueError):
        crypto.decrypt_secret(token[:-2] + "xx")
