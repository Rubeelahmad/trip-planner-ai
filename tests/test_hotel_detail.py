"""The hotel page's rich detail: mapped from a Duffel Stays `accommodation` object (shape per Duffel's docs, not yet verified live),
present on the sample hotels in the same shape, and never shown to the AI planner (it would raise prompt cost)."""
import json

from app.agents.itinerary import _fallback_draft, _flight_hotel_data
from app.tools import hotels

ACCOMMODATION = {
    "id": "acc_123", "name": "Test Palace", "description": "A palace by the sea. " * 3, "rating": 5, "review_score": 9.1,
    "photos": [{"url": f"https://img.example/{i}.jpg"} for i in range(20)] + [{"url": None}, "junk"],
    "chain": {"name": "Palace Group"}, "brand": {"name": "Palace"},
    "check_in_information": {"check_in_after_time": "15:00", "check_in_before_time": "23:00", "check_out_before_time": "11:00"},
    "phone_number": "+971 4 000 0000", "email": "stay@palace.example",
    "location": {"address": {"line_one": "1 Marina Walk", "city_name": "Dubai", "region": "Dubai", "postal_code": "00000", "country_code": "AE"}},
    "amenities": [{"type": "wifi", "description": "Free WiFi"}, {"type": "pool", "description": "Pool"}, {"type": "x", "description": None}],
}


def test_a_duffel_accommodation_maps_to_the_page_detail():
    d = hotels._detail_from_accommodation(ACCOMMODATION)
    assert d["description"].startswith("A palace by the sea.") and d["chain"] == "Palace Group" and d["brand"] == "Palace"
    assert (d["check_in_after"], d["check_in_before"], d["check_out_before"]) == ("15:00", "23:00", "11:00")
    assert d["phone"] == "+971 4 000 0000" and d["email"] == "stay@palace.example"
    assert d["address"] == {"line_one": "1 Marina Walk", "city": "Dubai", "region": "Dubai", "postal_code": "00000", "country_code": "AE"}
    assert len(d["photos"]) == 12 and all(p["url"].startswith("https://img.example/") for p in d["photos"])       # capped, junk skipped
    assert d["amenities"] == [{"type": "wifi", "description": "Free WiFi"}, {"type": "pool", "description": "Pool"}]   # nameless one dropped


def test_missing_fields_leave_the_detail_empty_not_broken():
    assert hotels._detail_from_accommodation({}) == {}
    assert hotels._detail_from_accommodation({"location": None, "photos": None, "amenities": None, "check_in_information": None}) == {}


async def test_the_sample_hotels_carry_the_same_detail_shape():
    result = await hotels._mock_hotels("dubai", "2026-12-10", "2026-12-14")
    assert len(result["hotels"]) == 4
    for hotel in result["hotels"]:
        detail = hotel["detail"]
        assert detail["description"] and detail["check_in_after"] and detail["check_out_before"] and detail["amenities"]
        assert "photos" not in detail                                                    # no invented pictures
        room = detail["room"]
        assert room["name"] and room["beds"] and room["board_type"] and room["payment_type"] and "refundable" in room["cancellation"]
    assert result["hotels"][0]["detail"]["room"]["cancellation"]["refundable"] is False
    assert result["hotels"][1]["detail"]["room"]["cancellation"]["free_until"] == "2026-12-08T18:00:00"


async def test_the_planner_never_sees_the_page_detail():
    result = await hotels._mock_hotels("dubai", "2026-12-10", "2026-12-14")
    wrapped = {"mock": result}
    slim = hotels.without_detail(wrapped)
    assert "detail" not in json.dumps(slim) and "detail" in json.dumps(wrapped)           # original untouched
    assert len(json.dumps(slim)) < len(json.dumps(wrapped)) * 0.6

    marker = result["hotels"][2]["detail"]["description"]
    assert marker not in _flight_hotel_data(None, result["hotels"][2])
    assert marker not in _fallback_draft({"hotels_result": {"hotels": result["hotels"]}, "trip_request": {}})
    assert marker not in _fallback_draft({"selected_hotel": result["hotels"][2], "trip_request": {}})
