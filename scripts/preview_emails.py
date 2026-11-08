"""Render every email template with sample data to HTML files you can open
in a browser (or send to yourself) to review the design.

    python scripts/preview_emails.py [output_dir]

Default output is ./email_previews (git-ignored). Used by
tests/test_email_templates.py too, so the samples stay valid."""
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.platform import email_templates as t  # noqa: E402

AGENCY = {
    "id": 1, "name": "Blue Sky Travel", "logo_url": None, "contact_email": "hello@bluesky.example",
    "contact_phone": "+971 4 123 4567", "website": "https://bluesky.example",
}
LEAD = {"id": 7, "name": "Ann Lee", "email": "ann@example.com", "phone": "+971501234567", "source": "package_enquiry",
        "notes": "Interested in Maldives in March, 2 adults."}
INVOICE = {"id": 42, "description": "Growth plan - monthly", "amount_cents": 14900, "currency": "usd", "plan_name": "Growth",
           "credits": 2000, "payment_gateway": "paddle"}
REFUND = {
    "invoice_id": 42, "invoice_description": "Growth plan", "invoice_currency": "usd", "reason": "Subscribed by mistake",
    "gross_refund_cents": 14900, "fee_cents": 745, "platform_fee_cents": 500, "net_refund_cents": 13655,
    "tax_in_net_cents": 2275, "credits_clawback": 0, "actual_gateway_fee_cents": 560, "gateway_refund_id": "adj_01",
}
DEMO = {"name": "Sam Rivers", "email": "sam@agency.example", "phone": "+971500000000", "agency_name": "Rivers Travel",
        "preferred_slots": [], "notes": "We run 30 bookings a week."}
PROPOSALS = [
    {"label": "Budget", "title": "Dubai 5 days - essentials", "currency": "USD", "total_price": 1840.0, "pdf_url": "https://example.com/p1.pdf"},
    {"label": "Premium", "title": "Dubai 5 days - five-star", "currency": "USD", "total_price": 4120.5, "pdf_url": "https://example.com/p2.pdf"},
]


def render_all() -> dict[str, str]:
    slot = "Tue, Oct 21 - 03:00 PM (GMT+4)"
    return {
        "demo_admin": t.admin_notification_html(DEMO, slot, "https://meet.google.com/abc-defg-hij", "https://calendar.google.com/x"),
        "demo_requester": t.requester_confirmation_html(DEMO, slot, "https://meet.google.com/abc-defg-hij"),
        "enquiry_confirmation": t.enquiry_confirmation_html(LEAD, AGENCY, package_title="Maldives Water Villa Escape"),
        "booking_receipt": t.booking_payment_confirmation_html(LEAD, AGENCY, booking_reference="QX7R2P", amount="USD 1,964.02"),
        "proposal_sent": t.proposal_sent_html(LEAD, AGENCY, proposals=PROPOSALS),
        "itinerary_ready": t.itinerary_ready_html(LEAD, AGENCY, pdf_url="https://example.com/itinerary.pdf"),
        "custom_proposal": t.custom_proposal_shared_html(
            {"title": "Kyoto in cherry-blossom season", "destination": "Japan", "price": 5200, "currency": "USD"}, AGENCY, share_url="https://example.com/p/abc"),
        "trip_plan": t.trip_plan_shared_html(
            {"title": "7 days in Rome", "destination": "Italy", "total_price": 3100, "currency": "EUR"}, AGENCY, share_url="https://example.com/tp/abc"),
        "trip_followup": t.trip_search_followup_html({"trip_request": {"destination": "Lisbon"}}, AGENCY, continue_url="https://example.com/?agency=pk_x"),
        "new_lead": t.new_lead_notification_html(LEAD, AGENCY, dashboard_url="https://example.com/agency/leads"),
        "price_alert": t.price_alert_lead_html({"email": "ann@example.com", "phone": "+971501234567"}, AGENCY, what="DXB to LHR, 12 Dec"),
        "invoice_paid": t.invoice_paid_html(INVOICE, AGENCY),
        "agency_signup_received": t.agency_signup_received_html(AGENCY),
        "agency_approved": t.agency_approved_html(AGENCY, trial_credits=25),
        "password_changed": t.password_changed_html("Ann", when=datetime.now(timezone.utc).strftime("%d %b %Y at %H:%M UTC")),
        "refund_requested_admin": t.refund_requested_admin_html(REFUND, AGENCY, large=True),
        "whatsapp_setup_admin": t.whatsapp_setup_requested_admin_html({"agency_name": "Blue Sky Travel", "note": "Number ends 4567"}),
        "agency_signup_admin": t.agency_signup_admin_html(AGENCY),
        "package_submitted_admin": t.package_submitted_admin_html({"title": "Bali Retreat", "destination": "Indonesia", "duration_days": 7}, AGENCY),
        "booking_failed_admin": t.booking_fulfillment_failed_admin_html({"total_amount": "1964.02", "currency": "USD"}, "Blue Sky Travel", error="Offer expired"),
        "refund_processing": t.refund_status_html(REFUND, AGENCY, status="processing"),
        "refund_refunded": t.refund_status_html(REFUND, AGENCY, status="refunded"),
        "refund_rejected": t.refund_status_html({**REFUND, "review_note": "Outside the 7-day window."}, AGENCY, status="rejected"),
        "refund_failed": t.refund_status_html(REFUND, AGENCY, status="failed"),
        "refund_cancelled": t.refund_status_html(REFUND, AGENCY, status="cancelled"),
        "contact_message": t.contact_message_html(
            {"id": 12, "name": "Layla Haddad", "email": "layla@example.com", "company": "Haddad Travel", "phone": "+971501234567",
             "business_type": "Travel agency", "interest": "White-label planner", "message": "Hi,\nWe would like a demo.\nThanks"},
            admin_url="https://example.com/admin/contact-messages"),
        "price_alert_confirmation": t.price_alert_confirmation_html({"email": "ann@example.com"}, what="DXB to LHR"),
        "admin_booking_paid": t.admin_booking_html(
            {"public_ref": "PTT-CD5GSJ8X", "customer": {"name": "Pay Test", "email": "pay@example.com"}, "product": "flight", "payment_status": "succeeded",
             "supplier_status": "manual_review", "refund_status": "none", "payment_reference": "txn_123"},
            "supplier_manual_review", amount="USD 1,000.00", admin_url="https://example.com/admin/bookings"),
        "admin_dispute": t.admin_dispute_html(
            {"payment_reference": "txn_123", "agency_name": "Blue Sky Travel", "name": "Pay Test"}, {"action": "dispute.created"},
            admin_url="https://example.com/admin/operations"),
    }


def main() -> int:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "email_previews"
    out.mkdir(parents=True, exist_ok=True)
    pages = render_all()
    for name, html in pages.items():
        (out / f"{name}.html").write_text(html, encoding="utf-8")
    links = "".join(f'<li><a href="{n}.html">{n}</a></li>' for n in pages)
    (out / "index.html").write_text(
        f"<!doctype html><meta charset=utf-8><title>Email previews</title><h1>Email previews</h1><ul>{links}</ul>", encoding="utf-8")
    print(f"wrote {len(pages)} emails to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
