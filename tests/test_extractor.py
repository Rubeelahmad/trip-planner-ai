"""Unit tests for extractor.py's pure domain-scope detection — no LLM, no
graph. See app/agents/supervisor.py for how wants_flights/wants_hotels
then gate which searches are mandatory before an itinerary is drafted."""
from langchain_core.messages import AIMessage, HumanMessage

from app.agents.extractor import _domain_scope, _domain_scope_from_text


def test_domain_scope_defaults_to_both_even_when_only_hotels_mentioned():
    """A prompt that only says '5-star hotels' still gets the flight step."""
    messages = [HumanMessage(content="Plan a 7-day luxury trip to Paris with 5-star hotels for 2 people")]
    assert _domain_scope(messages) == (True, True)
    assert _domain_scope([HumanMessage(content="find me hotels in rome")]) == (True, True)


def test_domain_scope_defaults_to_both_even_when_only_flight_mentioned():
    assert _domain_scope([HumanMessage(content="I need a flight to Tokyo")]) == (True, True)


def test_domain_scope_defaults_to_both_when_neither_mentioned():
    assert _domain_scope([HumanMessage(content="plan a 5 day trip to Lahore")]) == (True, True)


def test_domain_scope_defaults_to_both_when_both_mentioned():
    assert _domain_scope([HumanMessage(content="I need a flight and a hotel for Tokyo")]) == (True, True)


import pytest  # noqa: E402


@pytest.mark.parametrize("text", [
    "Plan Rome for 3 days, no flights needed",
    "hotels in Rome please, I already booked my flight",
    "3 days in Rome without flights",
    "I don't need a flight, just the stay",
    "flights are not needed for this trip",
])
def test_explicit_flight_opt_out_leaves_flights_out(text):
    assert _domain_scope([HumanMessage(content=text)]) == (False, True)


@pytest.mark.parametrize("text", [
    "Plan Rome for 3 days, no hotel needed",
    "flights to Rome, I already booked my hotel",
    "5 days in Rome, I'm staying with friends",
    "no accommodation required",
])
def test_explicit_hotel_opt_out_leaves_hotels_out(text):
    assert _domain_scope([HumanMessage(content=text)]) == (True, False)


def test_opting_out_of_both_keeps_both():
    assert _domain_scope([HumanMessage(content="no flights and no hotel needed")]) == (True, True)


def test_opt_out_can_be_reversed_later():
    messages = [
        HumanMessage(content="Plan Rome for 3 days, no flights needed"),
        AIMessage(content="Here's your trip."),
        HumanMessage(content="Yes, please also find flight options for this trip."),
    ]
    assert _domain_scope(messages) == (True, True)


def test_opt_out_persists_across_unrelated_turns():
    messages = [
        HumanMessage(content="Plan Rome for 3 days, no flights needed"),
        AIMessage(content="Which hotel would you like?"),
        HumanMessage(content="make it a bit cheaper"),
    ]
    assert _domain_scope(messages) == (False, True)


def test_domain_scope_ignores_non_human_messages():
    messages = [
        HumanMessage(content="find me hotels in rome, no flights"),
        AIMessage(content="Sure, flights are included in this combo."),
    ]
    assert _domain_scope(messages) == (False, True)


def test_domain_scope_from_text():
    assert _domain_scope_from_text("plan a trip to Muscat, Oman") == (True, True)
    assert _domain_scope_from_text("find me hotels in rome, skip the flights") == (False, True)


# --- strict inputs (WhatsApp): ask, never guess -------------------------------------------

from app.agents.state import TripDetails  # noqa: E402


def test_strict_mode_asks_for_origin_departure_date_and_length():
    d = TripDetails(destination="Rome")
    assert d.missing_required_fields(strict=True) == ["departure city", "departure date", "trip length or return date"]
    # the web planner's lenient rule is unchanged
    assert d.missing_required_fields() == ["travel dates or trip length"]


def test_strict_mode_is_satisfied_by_real_details_and_skips_origin_without_flights():
    full = TripDetails(destination="Rome", origin="Dubai", start_date="2026-12-01", duration_days=5)
    assert full.missing_required_fields(strict=True) == []
    no_flights = TripDetails(destination="Rome", start_date="2026-12-01", end_date="2026-12-05")
    assert no_flights.missing_required_fields(strict=True, wants_flights=False) == []
    assert no_flights.missing_required_fields(strict=True) == ["departure city"]


def test_a_start_date_alone_is_not_enough_in_strict_mode():
    assert TripDetails(destination="Rome", origin="Dubai", start_date="2026-12-01").missing_required_fields(strict=True) == ["trip length or return date"]
    assert TripDetails(destination="Rome", origin="Dubai", duration_days=5).missing_required_fields(strict=True) == ["departure date"]


def test_no_destination_is_never_assumed():
    assert TripDetails().missing_required_fields(strict=True)[0] == "destination"
    assert TripDetails().missing_required_fields()[0] == "destination"
