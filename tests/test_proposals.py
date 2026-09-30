"""Unit tests for the pure tier-selection logic behind AI-drafted trip
proposals — no LLM calls (see app/platform/proposals.py's docstring for
why price always comes from real fetched options, never the model)."""
from app.platform.proposals import _build_tiers, format_proposal_message


def _flight(price, currency="USD"):
    return {"price": str(price), "currency": currency, "airline": "Test Air"}


def _hotel(price, currency="USD"):
    return {"price": str(price), "currency": currency, "name": "Test Hotel"}


def test_build_tiers_picks_cheapest_middle_and_priciest():
    flights = [_flight(100), _flight(200), _flight(300)]
    hotels = [_hotel(50), _hotel(100), _hotel(150)]
    tiers = _build_tiers(flights, hotels)
    assert [t["label"] for t in tiers] == ["Budget", "Comfort", "Premium"]
    assert tiers[0]["total_price"] == 150.0  # cheapest flight + cheapest hotel
    assert tiers[2]["total_price"] == 450.0  # priciest + priciest


def test_build_tiers_dedupes_when_only_one_option_each():
    tiers = _build_tiers([_flight(100)], [_hotel(50)])
    assert len(tiers) == 1
    assert tiers[0]["label"] == "Budget"
    assert tiers[0]["total_price"] == 150.0


def test_build_tiers_handles_flights_only():
    tiers = _build_tiers([_flight(100), _flight(300)], [])
    assert len(tiers) == 2
    assert all(t["hotel"] is None for t in tiers)
    assert tiers[0]["total_price"] == 100.0
    assert tiers[-1]["total_price"] == 300.0


def test_build_tiers_empty_when_nothing_found():
    assert _build_tiers([], []) == []


def test_format_proposal_message_includes_title_pitch_and_price():
    proposal = {"title": "Smart & Simple", "pitch": "A great budget trip.", "total_price": 450.0, "currency": "USD"}
    text = format_proposal_message("Bali", proposal)
    assert "Smart & Simple" in text
    assert "Bali" in text
    assert "A great budget trip." in text
    assert "USD 450.00" in text
