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


# Regression coverage for the "AI planner only suggests one-way flights"
# bug: a round-trip selected flight (2 itineraries) must be called out
# explicitly, or a writer LLM tends to describe only the outbound leg.
_ONE_WAY_FLIGHT = {"itineraries": [{"duration": "PT8H", "segments": []}]}
_ROUND_TRIP_FLIGHT = {"itineraries": [{"duration": "PT8H", "segments": []}, {"duration": "PT9H", "segments": []}]}
_RAW_RESULT_ONE_WAY = {"offers": [{"itineraries": [{"duration": "PT8H", "segments": []}]}]}
_RAW_RESULT_ROUND_TRIP = {"offers": [{"itineraries": [{"duration": "PT8H", "segments": []}, {"duration": "PT9H", "segments": []}]}]}


def test_data_calls_out_round_trip_for_two_itineraries():
    text = _flight_hotel_data(_ROUND_TRIP_FLIGHT, None)
    assert "ROUND TRIP" in text
    assert "outbound" in text.lower() and "return" in text.lower()


def test_data_calls_out_one_way_for_single_itinerary():
    text = _flight_hotel_data(_ONE_WAY_FLIGHT, None)
    assert "ONE WAY" in text
    assert "ROUND TRIP" not in text


def test_data_detects_round_trip_from_raw_search_result_shape():
    """`flight` is sometimes the raw search result (offers: [...]) rather
    than a single selected offer, e.g. when no selection step ran."""
    text = _flight_hotel_data(_RAW_RESULT_ROUND_TRIP, None)
    assert "ROUND TRIP" in text


def test_data_detects_one_way_from_raw_search_result_shape():
    text = _flight_hotel_data(_RAW_RESULT_ONE_WAY, None)
    assert "ONE WAY" in text
