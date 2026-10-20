"""WhatsApp quality: flight/hotel detail, trip references, error handling,
link safety and menu label limits. All offline."""
import asyncio

import pytest
from langgraph.errors import InvalidUpdateError

from app.agents.errors import classify, describe
from app.agents.runner import _is_corrupt_checkpoint
from app.config import settings
from app.db.repository import parse_trip_ref, ref_for_id
from app.platform import storage, wa_format
from app.platform.routers import whatsapp as wa
from app.platform.whatsapp_gateway import selection_list_rows

FLIGHT = {
    "option_id": "0", "offer_id": "off_1", "price": "412.50", "currency": "USD", "labels": ["Cheapest"],
    "cabin_class": "economy", "cabin_class_marketing_name": "Economy", "refundable": False, "changeable": True,
    "itineraries": [{
        "duration": "PT8H15M",
        "segments": [{
            "from": "DXB", "to": "LHR", "departure": "2026-11-15T22:30:00", "arrival": "2026-11-16T03:45:00",
            "carrier": "EK", "carrier_name": "Emirates", "flight_number": "3",
            "included_baggage": [{"type": "checked", "quantity": 1}],
        }],
    }],
}
CONNECTING = {
    "option_id": "1", "price": "300", "currency": "USD",
    "itineraries": [{"duration": "PT12H", "segments": [
        {"from": "DXB", "to": "IST", "departure": "2026-11-15T08:00:00", "arrival": "2026-11-15T12:00:00", "carrier": "TK", "carrier_name": "Turkish", "flight_number": "761"},
        {"from": "IST", "to": "LHR", "departure": "2026-11-15T14:00:00", "arrival": "2026-11-15T16:00:00", "carrier": "TK", "carrier_name": "Turkish", "flight_number": "1981"},
    ]}],
}


# --- flights --------------------------------------------------------------------

def test_flight_block_shows_real_details_only():
    block = wa_format.flight_option_block(1, FLIGHT)
    assert "Emirates EK3" in block
    assert "DXB 22:30 → LHR 03:45 (+1)" in block and "15 Nov" in block
    assert "8h 15m" in block and "Non-stop" in block and "Economy" in block
    assert "1 checked" in block and "USD 412.50" in block and "total for all travellers" in block
    assert "non-refundable" in block and "changes allowed" in block


def test_flight_block_omits_what_the_provider_did_not_return():
    bare = {"option_id": "2", "price": "99", "currency": "USD", "itineraries": []}
    block = wa_format.flight_option_block(1, bare)
    assert "Bags" not in block and "Fare:" not in block and "→" not in block
    assert "USD 99" in block


def test_connecting_flight_lists_each_segment():
    block = wa_format.flight_option_block(2, CONNECTING)
    assert "1 stop via IST" in block
    assert "Turkish TK761" in block and "Turkish TK1981" in block


def test_flight_row_fits_whatsapp_limits_and_keeps_the_price():
    title, desc = wa_format.flight_row({**FLIGHT, "itineraries": [{**FLIGHT["itineraries"][0]}]})
    assert len(title) <= 24 and "USD 412.50" in title
    assert len(desc) <= 72 and "DXB" in desc and "Non-stop" in desc
    long_airline = {**FLIGHT, "itineraries": [{"segments": [{**FLIGHT["itineraries"][0]["segments"][0], "carrier_name": "Extremely Long Airline Name International"}]}]}
    t2, _ = wa_format.flight_row(long_airline)
    assert len(t2) <= 24 and t2.endswith("USD 412.50")


def test_selection_rows_use_the_rich_rows_and_keep_skip():
    rows = selection_list_rows({"type": "flight_selection", "options": [FLIGHT, CONNECTING]})
    assert rows[0][0] == "0" and "USD 412.50" in rows[0][1]
    assert rows[-1][0] == "skip"
    assert all(len(t) <= 24 and len(d) <= 72 for _id, t, d in rows)


def test_sample_data_is_labelled():
    mock = {**FLIGHT, "offer_id": "mock-1"}
    text = wa_format.options_message({"type": "flight_selection", "options": [mock]})
    assert "sample options" in text
    real = wa_format.options_message({"type": "flight_selection", "options": [FLIGHT]})
    assert "sample options" not in real


def test_hotel_block_and_row():
    hotel = {"name": "Grand Plaza", "price": "185.00", "currency": "USD", "rating": "4.2", "review_score": 8.9,
             "review_count": 1530, "room_type": "DELUXE", "address": "8 Plaza Blvd", "amenities": ["Pool", "Spa"], "labels": ["Top rated"]}
    block = wa_format.hotel_option_block(1, hotel)
    assert "Grand Plaza" in block and "★ 4.2" in block and "Deluxe" in block and "8 Plaza Blvd" in block and "USD 185" in block
    title, desc = wa_format.hotel_row(hotel)
    assert len(title) <= 24 and len(desc) <= 72


@pytest.mark.parametrize("value,expected", [("PT7H15M", "7h 15m"), ("PT45M", "45m"), ("PT2H", "2h"), ("P1DT2H", "26h"), ("", ""), ("junk", "")])
def test_duration_formatting(value, expected):
    assert wa_format.fmt_duration(value) == expected


# --- trip references ----------------------------------------------------------------

def test_trip_references_are_unique_and_well_formed():
    refs = [ref_for_id(i) for i in range(1, 20001)]
    assert len(set(refs)) == len(refs)
    assert all(r.startswith("TRP-") and len(r) == 9 for r in refs)
    assert not any(ch in r[4:] for r in refs[:500] for ch in "ILOU")


def test_parse_trip_ref_variants():
    assert parse_trip_ref("it's trp 7k42m please") == ("ref", "TRP-7K42M")
    assert parse_trip_ref("TRP-7K42M") == ("ref", "TRP-7K42M")
    assert parse_trip_ref("#42") == ("id", 42)
    assert parse_trip_ref("hello") is None


# --- errors ---------------------------------------------------------------------------

class RateLimitError(Exception):
    pass


def test_errors_are_classified_with_a_useful_message():
    assert classify(RateLimitError()).code == "LLM_RATE_LIMIT"
    assert classify(asyncio.TimeoutError()).code == "TIMEOUT"
    assert classify(InvalidUpdateError("x")).code == "STATE_RESET"
    assert classify(ValueError("boom")).code == "INTERNAL"


def test_internal_errors_carry_a_correlation_id_others_do_not():
    msg, cid, info = describe(ValueError("boom"), "en")
    assert f"ref {cid}" in msg and info.retryable is False
    msg2, cid2, _ = describe(RateLimitError(), "en")
    assert cid2 not in msg2 and "saved" in msg2


def test_generic_message_is_gone():
    msg, _cid, _ = describe(ValueError("x"), "en")
    assert msg != "Something went wrong — please try again in a moment."
    assert "saved" in msg


def test_corrupt_checkpoint_detection():
    assert _is_corrupt_checkpoint(InvalidUpdateError("At key 'language'"))
    assert not _is_corrupt_checkpoint(ValueError("x"))


# --- links ----------------------------------------------------------------------------

@pytest.mark.parametrize("url,expected", [
    ("http://127.0.0.1:8000/uploads/a.pdf", False), ("http://localhost:8000/x", False), ("http://192.168.1.5/x", False),
    ("https://abc.trycloudflare.com/uploads/a.pdf", True), ("https://api.example.com/x", True), ("", False), (None, False),
])
def test_loopback_links_are_not_publicly_reachable(url, expected):
    assert storage.is_publicly_reachable(url) is expected


def test_old_local_urls_are_rewritten_onto_the_public_origin(monkeypatch):
    monkeypatch.setattr(settings, "storage_local_base_url", "http://127.0.0.1:8000/uploads")
    monkeypatch.setattr(settings, "public_api_base_url", "https://api.example.com")
    assert storage.public_url("http://127.0.0.1:8000/uploads/itinerary/x.pdf") == "https://api.example.com/uploads/itinerary/x.pdf"
    assert storage.public_url("https://cdn.example.com/y.pdf") == "https://cdn.example.com/y.pdf"
    monkeypatch.setattr(settings, "public_api_base_url", "")
    assert storage.public_url("http://127.0.0.1:8000/uploads/x.pdf") == "http://127.0.0.1:8000/uploads/x.pdf"


# --- menus ------------------------------------------------------------------------------

def test_every_menu_title_and_description_fits_whatsapp():
    for rows in (wa._MENU_ROWS, wa._ITINERARY_REVIEW_ROWS, wa._STYLE_ROWS):
        ids = [r[0] for r in rows]
        assert len(set(ids)) == len(ids) and len(rows) <= 10
        for rid, title, desc in rows:
            assert len(title) <= 24, f"{title!r} is cut off by WhatsApp"
            assert len(desc) <= 72, f"{desc!r} is cut off by WhatsApp"
