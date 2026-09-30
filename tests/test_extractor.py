"""Unit tests for extractor.py's pure domain-scope detection — no LLM, no
graph. See app/agents/supervisor.py for how wants_flights/wants_hotels
then gate which searches are mandatory before an itinerary is drafted."""
from langchain_core.messages import AIMessage, HumanMessage

from app.agents.extractor import _domain_scope, _domain_scope_from_text


def test_domain_scope_hotels_only():
    messages = [HumanMessage(content="find me hotels in rome")]
    assert _domain_scope(messages) == (False, True)


def test_domain_scope_flights_only():
    messages = [HumanMessage(content="I need a flight to Tokyo")]
    assert _domain_scope(messages) == (True, False)


def test_domain_scope_defaults_to_both_when_neither_mentioned():
    messages = [HumanMessage(content="plan a 5 day trip to Lahore")]
    assert _domain_scope(messages) == (True, True)


def test_domain_scope_defaults_to_both_when_both_mentioned():
    messages = [HumanMessage(content="I need a flight and a hotel for Tokyo")]
    assert _domain_scope(messages) == (True, True)


def test_domain_scope_widens_once_the_other_domain_is_later_mentioned():
    messages = [
        HumanMessage(content="find me hotels in rome"),
        AIMessage(content="Sure, here are some hotel options."),
        HumanMessage(content="actually can you also show me flights"),
    ]
    assert _domain_scope(messages) == (True, True)


def test_domain_scope_ignores_non_human_messages():
    messages = [
        HumanMessage(content="find me hotels in rome"),
        AIMessage(content="Here's a flight and hotel combo for your trip."),
    ]
    assert _domain_scope(messages) == (False, True)


def test_domain_scope_from_text_matches_single_message_scope():
    assert _domain_scope_from_text("plan a trip to Muscat, Oman") == (True, True)
    assert _domain_scope_from_text("find me hotels in rome") == (False, True)
