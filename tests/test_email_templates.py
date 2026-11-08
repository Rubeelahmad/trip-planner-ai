"""Every email template renders, escapes untrusted input, carries the right
branding, and keeps the structure mail clients need."""
import importlib.util
import sys
from pathlib import Path

import pytest

_spec = importlib.util.spec_from_file_location(
    "preview_emails", Path(__file__).resolve().parent.parent / "scripts" / "preview_emails.py"
)
preview = importlib.util.module_from_spec(_spec)
sys.modules["preview_emails"] = preview
_spec.loader.exec_module(preview)

from app.platform import email_templates as t  # noqa: E402

PAGES = preview.render_all()
TRAVELER = [
    "enquiry_confirmation", "booking_receipt", "proposal_sent", "itinerary_ready",
    "custom_proposal", "trip_plan", "trip_followup",
]


@pytest.mark.parametrize("name", sorted(PAGES))
def test_every_template_is_a_complete_document(name):
    html = PAGES[name]
    assert html.startswith("<!doctype html>") and html.rstrip().endswith("</html>")
    assert 'name="viewport"' in html and "<title>" in html
    assert "Plan To" in html
    assert "{{" not in html and ">None<" not in html


@pytest.mark.parametrize("name", TRAVELER)
def test_traveler_emails_use_agency_branding(name):
    html = PAGES[name]
    assert "Blue Sky Travel" in html
    assert "hello@bluesky.example" in html      # agency contact in the footer
    assert "Powered by" in html                 # our credit is small, not the header
    assert "Refund policy</a>" not in html      # no platform link row on agency emails


@pytest.mark.parametrize("name", ["new_lead", "invoice_paid", "agency_approved", "refund_refunded"])
def test_platform_emails_use_platform_footer(name):
    html = PAGES[name]
    assert "Privacy</a>" in html and "Refund policy</a>" in html


def test_untrusted_input_is_escaped():
    evil = '<script>alert(1)</script>"><img src=x onerror=alert(1)>'
    agency = {**preview.AGENCY, "name": evil}
    lead = {**preview.LEAD, "name": evil, "notes": evil}
    docs = [
        t.enquiry_confirmation_html(lead, agency, package_title=evil),
        t.new_lead_notification_html(lead, agency, dashboard_url="https://x.test/?a=1&b=2"),
        t.proposal_sent_html(lead, agency, proposals=[
            {"label": evil, "title": evil, "currency": "USD", "total_price": 1.0, "pdf_url": 'https://x.test/"onmouseover="x'}]),
        t.custom_proposal_shared_html({"title": evil, "destination": evil, "price": 1, "currency": "USD"}, agency, share_url="https://x.test"),
        t.contact_message_html({"id": 1, "name": evil, "email": "a@b.test", "company": evil, "phone": evil, "business_type": evil, "interest": evil, "message": evil},
                               admin_url="https://x.test/admin"),
        t.price_alert_confirmation_html({"email": evil}, what=evil),
        t.admin_booking_html({"public_ref": evil, "customer": {"name": evil, "email": "a@b.test"}, "product": evil, "payment_status": evil,
                              "supplier_status": evil, "refund_status": evil, "payment_reference": evil}, "paid", amount=evil, admin_url="https://x.test"),
        t.admin_dispute_html({"payment_reference": evil, "agency_name": evil, "name": evil}, {"action": evil}, admin_url="https://x.test"),
    ]
    for html in docs:
        assert "<script>" not in html and "<img src=x" not in html
        assert 'onmouseover="x' not in html


def test_preheader_is_hidden_and_present():
    html = PAGES["booking_receipt"]
    assert "display:none" in html and "Payment confirmed" in html


def test_responsive_block_and_no_dark_mode_inversion():
    html = PAGES["new_lead"]
    assert "@media only screen and (max-width:620px)" in html
    assert 'name="color-scheme" content="light only"' in html


def test_hosted_logo_replaces_badge(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "email_logo_url", "https://cdn.example.com/logo.png")
    html = t.invoice_paid_html(preview.INVOICE, preview.AGENCY)
    assert 'src="https://cdn.example.com/logo.png"' in html


def test_buttons_are_bulletproof():
    html = PAGES["itinerary_ready"]
    assert 'bgcolor="#d6136c"' in html and "View your itinerary" in html


def test_refund_breakdown_math_visible():
    html = PAGES["refund_processing"]
    assert "USD 149.00" in html and "USD 136.55" in html
