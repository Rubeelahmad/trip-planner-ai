"""Pure-logic tests for the Popular Searches counters (the SQL side is checked
against a real database separately): which events count, and under which key."""
from app.platform import repo


def test_flight_and_trip_events_key_on_origin_and_destination():
    assert repo._popular_key("flight_search", {"origin": "DXB", "destination": "LHR"}) == ("DXB", "LHR")
    assert repo._popular_key("trip_combo_viewed", {"origin": "DXB", "destination": "BER"}) == ("DXB", "BER")


def test_hotel_events_key_on_city_with_empty_second_part():
    assert repo._popular_key("hotel_search", {"city": "Paris"}) == ("Paris", "")


def test_events_missing_their_fields_or_of_other_types_are_not_counted():
    assert repo._popular_key("flight_search", {"origin": "DXB"}) is None
    assert repo._popular_key("flight_search", {"origin": "", "destination": "LHR"}) is None
    assert repo._popular_key("hotel_search", {}) is None
    assert repo._popular_key("hotel_search", {"city": 7}) is None
    assert repo._popular_key("plan_download", {"origin": "A", "destination": "B"}) is None
    assert repo._popular_key("trip_search", {"message": "go to Rome"}) is None


def test_every_ranked_event_type_is_handled():
    for event_type in repo._POPULAR_EVENT_TYPES:
        meta = {"city": "X"} if event_type == "hotel_search" else {"origin": "A", "destination": "B"}
        assert repo._popular_key(event_type, meta) is not None


def test_trending_needs_both_a_floor_and_a_real_jump():
    rows = [
        {"k": "steady", "recent_7d": 10, "prior_7d": 10},
        {"k": "surging", "recent_7d": 9, "prior_7d": 3},
        {"k": "tiny", "recent_7d": 2, "prior_7d": 0},
    ]
    out = {r["k"]: r["trending"] for r in repo._mark_trending(rows)}
    assert out == {"steady": False, "surging": True, "tiny": False}
