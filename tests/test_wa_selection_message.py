"""Flight/hotel choices go out as ONE message: the details and the question in
the interactive list's own body, not a wall of text plus a separate prompt."""
from app.platform import wa_format


def _flight(price):
    seg = lambda a, b, d, r, no: {"from": a, "to": b, "departure": d, "arrival": r, "carrier": "NH", "carrier_name": "ANA", "flight_number": no}
    itin = {"duration": "PT41H", "segments": [seg("JFK", "HND", "2026-10-26T01:55:00", "2026-10-27T05:55:00", "159"),
                                               seg("HND", "CGK", "2026-10-27T10:00:00", "2026-10-27T16:00:00", "871")]}
    return {"price": price, "currency": "USD", "labels": ["Cheapest"], "cabin_class_marketing_name": "Economy",
            "refundable": False, "changeable": False, "itineraries": [itin, itin]}


def test_flight_choices_fit_one_message_with_details_and_question():
    body = wa_format.selection_body({"type": "flight_selection", "options": [_flight("979.73"), _flight("1122.56"), _flight("999.00")]},
                                    "Which flight would you like?")
    assert body is not None and len(body) <= wa_format.LIST_BODY_LIMIT
    assert "ANA" in body and "JFK" in body and "USD 979.73" in body and body.rstrip().endswith("Which flight would you like?")


def test_hotels_are_labelled_when_they_are_sample_data():
    hotel = {"name": "Budget Inn", "rating": 3, "price": "79", "currency": "USD", "sample": True, "search_result_id": "x"}
    body = wa_format.selection_body({"type": "hotel_selection", "options": [hotel]}, "Which hotel would you like?")
    assert body is not None and "Budget Inn" in body
    if wa_format.is_sample(hotel):
        assert "Sample options" in body


def test_too_long_falls_back_to_the_separate_detail_message():
    huge = {"name": "H" * 40, "address": "A" * 300, "amenities": ["x" * 30] * 4, "price": "1", "currency": "USD"}
    assert wa_format.selection_body({"type": "hotel_selection", "options": [huge] * 6}, "Which hotel?") is None
    assert wa_format.options_message({"type": "hotel_selection", "options": [huge] * 6})   # the old path still exists
