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


# ---- grounding: the planner must never invent a destination or dates the traveler did not give ----
from app.agents.extractor import ExtractedTripDetails, _ground_extraction  # noqa: E402


def _ground(text, **fields):
    return _ground_extraction(ExtractedTripDetails(**fields), text)


@pytest.mark.parametrize("text,quote", [
    ("I want to plan a honeymoon trip", "honeymoon"),          # a style, not a place
    ("Plan a family holiday for us", "family holiday"),
    ("I'd like a luxury adventure", None),                      # no quote and the place appears nowhere in their words
])
def test_a_trip_style_alone_never_becomes_a_destination_or_dates(text, quote):
    out, dropped = _ground(text, destination="Maldives", destination_quote=quote, duration_days=7, start_date="2027-02-01")
    assert out.destination is None
    assert out.duration_days is None and out.start_date is None
    assert len(dropped) == 2


def test_a_named_city_and_stated_length_are_kept():
    out, dropped = _ground("5 days in Lisbon in May for two", destination="Lisbon, Portugal", destination_quote="Lisbon", duration_days=5)
    assert out.destination == "Lisbon, Portugal" and out.duration_days == 5 and dropped == []


def test_lower_case_names_and_accents_still_match():
    assert _ground("plan paris for a week", destination="Paris", duration_days=7)[0].destination == "Paris"
    assert _ground("weekend in sao paulo", destination="São Paulo, Brazil", destination_quote="sao paulo")[0].destination == "São Paulo, Brazil"


def test_a_typed_city_may_be_reported_as_its_country_but_a_lower_case_one_may_not():
    assert _ground("Tokyo, for a week", destination="Japan", destination_quote="Tokyo", duration_days=7)[0].destination == "Japan"
    assert _ground("tokyo please for 7 days", destination="Japan", destination_quote="tokyo", duration_days=7)[0].destination is None


def test_a_made_up_quote_is_rejected():
    out, _ = _ground("I want a beach holiday", destination="Bali", destination_quote="Bali", duration_days=None)
    assert out.destination is None                                # "Bali" is not in what the traveler wrote


def test_arabic_names_are_grounded_by_their_quote_and_arabic_style_words_are_not_places():
    kept, dropped = _ground("أريد رحلة إلى اليابان لمدة 7 أيام", destination="Japan", destination_quote="اليابان", duration_days=7)
    assert kept.destination == "Japan" and kept.duration_days == 7 and dropped == []
    out, _ = _ground("أريد التخطيط لشهر عسل", destination="Maldives", destination_quote="شهر عسل", duration_days=7)
    assert out.destination is None and out.duration_days is None


@pytest.mark.parametrize("text", ["for 10 days", "next weekend", "in March", "عشرة ايام", "من 5 يناير", "around Christmas", "two weeks", "leaving 12/03", "on the 5th", "in 2027", "7-day trip"])
def test_date_like_words_allow_dates(text):
    out, _ = _ground(text, destination=None, duration_days=7)
    assert out.duration_days == 7


@pytest.mark.parametrize("text", ["plan a trip to Rome", "a luxury family holiday", "somewhere warm", "Plan a luxury trip with 5-star hotels", "a honeymoon for 2"])
def test_without_any_date_like_word_dates_are_dropped(text):
    out, dropped = _ground(text, destination=None, duration_days=7, end_date="2027-03-08")
    assert out.duration_days is None and out.end_date is None and dropped == ["dates/trip length"]
