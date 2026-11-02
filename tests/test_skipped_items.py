"""A flight or hotel the traveler skipped must not be counted, priced or written into their plan: the itinerary prompt, the
fallback draft, the WhatsApp booking offer and the PDF total all cover only what was picked. (Before, a skip fell back to the
whole list of options found, so skipped items and their prices still showed up.)"""
import pytest

from app.agents import itinerary
from app.platform.proposal_pdf import hero_price_parts
from app.platform.routers.whatsapp import _has_bookable_selection

FLIGHT = {"offer_id": "off_1", "price": "418.28", "currency": "USD", "itineraries": [{"segments": [{"from": "DXB", "to": "LHR"}]}]}
HOTEL = {"name": "Central Hotel Dubai", "hotel_id": "h1", "price": "120.00", "currency": "USD"}
# What the searches found: present in state even when the traveler skipped them.
FOUND_FLIGHTS = {"offers": [{**FLIGHT, "offer_id": "found_1", "price": "9999.11"}, {**FLIGHT, "offer_id": "found_2", "price": "9999.22"}]}
FOUND_HOTELS = {"hotels": [{**HOTEL, "name": "Skipped Palace", "price": "8888.11"}]}


class _CapturingLLM:
    def __init__(self):
        self.prompt = ""

    async def ainvoke(self, messages):
        self.prompt = messages[0].content

        class _Reply:
            content = "## Day 1: Arrival"

        return _Reply()


@pytest.fixture
def llm(monkeypatch):
    fake = _CapturingLLM()
    monkeypatch.setattr("app.llm.get_llm", lambda *a, **k: fake)
    return fake


def _state(**over):
    base = {
        "messages": [], "trip_request": {"destination": "London", "duration_days": 5}, "weather_result": None,
        "flights_result": FOUND_FLIGHTS, "hotels_result": FOUND_HOTELS, "selected_flight": None, "selected_hotel": None,
        "completed_agents": [], "agent_trace": [], "language": "en",
    }
    return {**base, **over}


async def test_a_skipped_flight_is_not_written_into_the_itinerary_or_its_budget(llm):
    await itinerary.itinerary_agent(_state(selected_hotel=HOTEL))
    p = llm.prompt
    assert "Central Hotel Dubai" in p and "120.00" in p
    assert "9999" not in p and "found_1" not in p                        # nothing of the flights that were only found
    assert "no flight selected" in p and "skipped it" in p
    assert "totals ONLY the traveler's selected hotel" in p              # the budget covers the hotel alone


async def test_a_skipped_hotel_is_not_written_into_the_itinerary_or_its_budget(llm):
    await itinerary.itinerary_agent(_state(selected_flight=FLIGHT))
    p = llm.prompt
    assert "418.28" in p and "Skipped Palace" not in p and "8888" not in p
    assert "no hotel selected" in p and "totals ONLY the traveler's selected flight" in p


async def test_skipping_both_leaves_no_budget_section_at_all(llm):
    await itinerary.itinerary_agent(_state())
    p = llm.prompt
    assert "9999" not in p and "8888" not in p and "Skipped Palace" not in p
    assert "## Budget" not in p and "no flight or hotel selected" in p


async def test_picking_both_still_budgets_both(llm):
    await itinerary.itinerary_agent(_state(selected_flight=FLIGHT, selected_hotel=HOTEL))
    assert "totals ONLY the traveler's selected flight and hotel" in llm.prompt
    assert "no flight selected" not in llm.prompt


def test_the_fallback_draft_lists_only_what_was_picked():
    draft = itinerary._fallback_draft(_state(selected_hotel=HOTEL))
    assert "Central Hotel Dubai" in draft and "Where to stay" in draft
    assert "Flights found" not in draft and "9999" not in draft and "Hotels found" not in draft
    skipped_both = itinerary._fallback_draft(_state())
    assert "9999" not in skipped_both and "8888" not in skipped_both
    assert "Getting there" not in skipped_both and "Where to stay" not in skipped_both


@pytest.mark.parametrize("data,expected", [
    ({"selected_flight": FLIGHT, "selected_hotel": HOTEL}, True),
    ({"selected_flight": FLIGHT, "selected_hotel": None}, True),       # hotel skipped: the flight can still be booked
    ({"selected_flight": None, "selected_hotel": HOTEL}, True),        # flight skipped: the hotel can still be booked
    ({"selected_flight": None, "selected_hotel": None}, False),
    ({}, False),
])
def test_whatsapp_offers_booking_for_whatever_was_picked(data, expected):
    assert _has_bookable_selection(data) is expected


@pytest.mark.parametrize("proposal,expected", [
    ({"flight": FLIGHT, "hotel": HOTEL, "currency": "USD", "total_price": 538.28}, ("USD 538.28", "Total - flight + hotel")),
    ({"flight": FLIGHT, "hotel": None, "currency": "USD", "total_price": 418.28}, ("USD 418.28", "Total - flight")),
    ({"flight": None, "hotel": HOTEL, "currency": "USD", "total_price": 120.0}, ("USD 120.00", "Total - hotel")),
    ({"flight": None, "hotel": None, "currency": "USD", "total_price": 0}, ("", "")),
])
def test_the_pdf_total_names_and_counts_only_what_is_in_the_plan(proposal, expected):
    assert hero_price_parts(proposal) == expected
