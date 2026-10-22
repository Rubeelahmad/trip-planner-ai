"""WhatsApp: rejecting the destination while a flight / hotel question is pending, and "surprise me". Offline."""
import pytest

from app.platform.routers import whatsapp as wa


@pytest.mark.parametrize("text", [
    "i want to change city", "Change the destination", "can I pick a different city", "another destination please",
    "somewhere else", "not this city", "I'd like to switch country", "choose another place", "new destination",
])
def test_destination_change_phrases_are_recognised(text):
    assert wa._CHANGE_DEST_RE.search(text)


@pytest.mark.parametrize("text", [
    "2", "the cheapest", "option 3 please", "change hotel", "change flight", "I want the Zurich Luxury Suites",
    "skip", "yes", "looks good", "I want a different hotel", "show other options",
])
def test_hotel_and_flight_answers_are_not_mistaken_for_a_destination_change(text):
    assert not wa._CHANGE_DEST_RE.search(text)


def test_trip_context_carries_origin_dates_and_group_size():
    line = wa._trip_context_line({"origin": "Dubai", "start_date": "2026-11-15", "end_date": "2026-11-22", "adults": 2})
    assert "Dubai" in line and "2026-11-15" in line and "2026-11-22" in line and "2 traveller" in line
    assert wa._trip_context_line({}) == ""
    assert "for 7 days" in wa._trip_context_line({"duration_days": 7})


def test_surprise_phrases_still_match():
    assert wa._SURPRISE_RE.match("surprise me") and wa._SURPRISE_RE.match("you choose")


def test_new_review_menu_rows_and_their_titles_are_understood():
    from app.platform.whatsapp_gateway import parse_itinerary_review_choice as parse

    ids = {r[0] for r in wa._ITINERARY_REVIEW_ROWS}
    assert {"change_dates", "change_destination", "new_trip", "not_interested", "confirm", "custom"} <= ids
    assert len(wa._ITINERARY_REVIEW_ROWS) <= 10                     # WhatsApp list limit
    assert all(len(title) <= 24 for _id, title, _d in wa._ITINERARY_REVIEW_ROWS)
    cases = {
        "Selected: Change dates": "change_dates", "change the dates": "change_dates",
        "Selected: Change destination": "change_destination", "different city": "change_destination",
        "Selected: Plan another trip": "new_trip", "Selected: Not interested": "not_interested", "no thanks": "not_interested",
        "Selected: Change flight": "change_flight", "Selected: Change hotel": "change_hotel",
        "Selected: Confirm this trip": "confirm", "Selected: Custom proposal": "custom",
    }
    for text, expected in cases.items():
        assert parse(text) == expected, text


def test_itinerary_pdf_is_named_destination_underscore_reference():
    assert wa._itinerary_pdf_name("Switzerland", "TRP-RCJ7J") == "Switzerland_TRP-RCJ7J.pdf"
    assert wa._itinerary_pdf_name("New York, USA", "TRP-1AB2C") == "New-York-USA_TRP-1AB2C.pdf"
    assert wa._itinerary_pdf_name("", "TRP-1AB2C") == "Trip_TRP-1AB2C.pdf"
    assert wa._itinerary_pdf_name("Paris", None) == "Paris.pdf"
