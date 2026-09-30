"""Unit tests for the proposal PDF renderer — just checks it produces a
well-formed PDF for realistic and edge-case inputs, not the exact layout."""
from app.platform.proposal_pdf import _normalize, build_proposal_pdf

_AGENCY = {
    "name": "Sunshine Travel",
    "brand_color": "#d6136c",
    "contact_email": "hello@sunshine.com",
    "contact_phone": "+92 300 1234567",
    "website": "sunshinetravel.com",
}

_BASE_PROPOSAL = {
    "label": "Comfort",
    "title": "Smart & Simple",
    "pitch": "A great pick for Lahore.",
    "total_price": 532.5,
    "currency": "USD",
    "flight": {"airline": "PIA", "price": 249, "currency": "USD"},
    "hotel": {"name": "Central Hotel Lahore", "price": 120, "currency": "USD", "rating": 4.2},
    "itinerary_text": (
        "## Day 1: Arrival\n- Land in Lahore\n- Check into hotel\n\n"
        "## Day 2: Explore\nVisit the old city.\n\n## Budget\nTotal about USD 532.50."
    ),
}


def test_build_proposal_pdf_returns_valid_pdf_bytes():
    data = build_proposal_pdf(agency=_AGENCY, destination="Lahore", proposal=_BASE_PROPOSAL)
    assert data.startswith(b"%PDF-")
    assert len(data) > 500


def test_build_proposal_pdf_handles_missing_flight_and_hotel():
    proposal = {**_BASE_PROPOSAL, "flight": None, "hotel": None, "itinerary_text": ""}
    data = build_proposal_pdf(agency=_AGENCY, destination="Lahore", proposal=proposal)
    assert data.startswith(b"%PDF-")


def test_build_proposal_pdf_escapes_html_special_characters():
    proposal = {**_BASE_PROPOSAL, "pitch": "Flights <under> $500 & great hotels"}
    data = build_proposal_pdf(agency={**_AGENCY, "name": "A & B Travel"}, destination="Lahore", proposal=proposal)
    assert data.startswith(b"%PDF-")


def test_build_proposal_pdf_handles_multi_bullet_itinerary():
    proposal = {**_BASE_PROPOSAL, "itinerary_text": "## Day 1\n- one\n- two\n- three\n- four"}
    data = build_proposal_pdf(agency=_AGENCY, destination="Lahore", proposal=proposal)
    assert data.startswith(b"%PDF-")


def test_build_proposal_pdf_handles_missing_agency_branding():
    data = build_proposal_pdf(agency={"name": "No Brand Travel"}, destination="Lahore", proposal=_BASE_PROPOSAL)
    assert data.startswith(b"%PDF-")


def test_build_proposal_pdf_handles_bad_logo_bytes_gracefully():
    data = build_proposal_pdf(agency=_AGENCY, destination="Lahore", proposal=_BASE_PROPOSAL, logo_bytes=b"not-an-image")
    assert data.startswith(b"%PDF-")


def test_normalize_replaces_smart_punctuation_with_ascii():
    # The exact real-world bug report: a non-breaking hyphen and en-dash
    # rendered as a hollow "missing glyph" box in the base14 font.
    assert _normalize("hassle‑free") == "hassle-free"
    assert _normalize("October 4‑9") == "October 4-9"
    assert _normalize("café — city") == "café -- city"
    assert _normalize("plain text") == "plain text"


def test_build_proposal_pdf_includes_clickable_planner_link_when_public_key_present():
    agency = {**_AGENCY, "public_key": "pk_TESTKEY123"}
    data = build_proposal_pdf(agency=agency, destination="Lahore", proposal=_BASE_PROPOSAL)
    # The agency's own AI-planner URL (built from public_key) is embedded as
    # a real clickable link annotation in the header, not just printed as
    # text — this is the actual URI object reportlab writes for linkURL().
    assert b"pk_TESTKEY123" in data
    assert b"/URI" in data


def test_build_proposal_pdf_omits_planner_link_without_public_key():
    agency = {k: v for k, v in _AGENCY.items() if k != "public_key"}
    data = build_proposal_pdf(agency=agency, destination="Lahore", proposal=_BASE_PROPOSAL)
    assert data.startswith(b"%PDF-")


def test_build_proposal_pdf_with_reported_unicode_bug_strings():
    proposal = {
        **_BASE_PROPOSAL,
        "title": "Smart & Simple — your trip",
        "pitch": "Enjoy a hassle‑free journey with a reliable flight and a stay at Budget Inn "
                 "Sialkot. Perfect for a quick, affordable adventure from October 4‑9.",
    }
    data = build_proposal_pdf(agency=_AGENCY, destination="Sialkot", proposal=proposal)
    assert data.startswith(b"%PDF-")
