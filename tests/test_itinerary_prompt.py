"""Unit tests for itinerary.py's prompt-building helpers — pure functions,
no LLM. Regression coverage for the "Getting there / No flight details
were provided..." bug: the old prompt unconditionally asked the LLM to
write a Getting there/Where to stay section "or note none was
selected/found," which fabricated that disclaimer on trips that never
searched for a flight or hotel at all (see supervisor.py's
wants_flights/wants_hotels domain scoping)."""
from app.agents.itinerary import _flight_hotel_data, _flight_hotel_rule, _flight_hotel_sections

_FLIGHT = {"airline": "PIA", "price": 249, "currency": "USD"}
_HOTEL = {"name": "Budget Inn", "price": 79, "currency": "USD"}


def test_sections_omitted_when_both_missing():
    assert _flight_hotel_sections(None, None) == ""


def test_sections_include_only_hotel_when_flight_missing():
    text = _flight_hotel_sections(None, _HOTEL)
    assert "Getting there" not in text
    assert "Where to stay" in text


def test_sections_include_only_flight_when_hotel_missing():
    text = _flight_hotel_sections(_FLIGHT, None)
    assert "Getting there" in text
    assert "Where to stay" not in text


def test_sections_include_both_when_both_present():
    text = _flight_hotel_sections(_FLIGHT, _HOTEL)
    assert "Getting there" in text
    assert "Where to stay" in text


def test_rule_forbids_mentioning_missing_flight():
    text = _flight_hotel_rule(None, _HOTEL)
    assert "flight" in text
    assert "never write" in text
    assert "hotel" not in text.split("never write")[0]  # only flight named as missing


def test_rule_empty_when_both_present():
    assert _flight_hotel_rule(_FLIGHT, _HOTEL) == ""


def test_rule_names_both_when_both_missing():
    text = _flight_hotel_rule(None, None)
    assert "flight" in text and "hotel" in text


def test_data_omits_missing_domains():
    assert _flight_hotel_data(None, None) == ""
    assert "Getting there" in _flight_hotel_data(_FLIGHT, None)
    assert "Where to stay" not in _flight_hotel_data(_FLIGHT, None)
