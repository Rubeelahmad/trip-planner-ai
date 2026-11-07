"""'Email plan': the itinerary PDF is attached to a branded e-mail, and the sender reports honestly whether it went out."""
import email
from email import policy

import pytest

from app.config import settings
from app.platform import email_gateway, notifications

PDF = b"%PDF-1.4 fake pdf body"
AGENCY = {"name": "Sunshine Holidays", "contact_email": "hello@sunshine.test"}


def test_the_message_carries_the_pdf_as_a_download_under_the_html_and_text(monkeypatch):
    sent = {}

    class FakeSMTP:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def starttls(self): pass
        def login(self, *a): pass
        def sendmail(self, frm, to, raw): sent.update(frm=frm, to=to, raw=raw)

    monkeypatch.setattr(email_gateway.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(settings, "smtp_host", "smtp.test")
    monkeypatch.setattr(settings, "smtp_from_email", "admin@plantotravel.co")
    email_gateway._send_sync("guest@x.test", "Your plan", "plain text", "<p>html</p>", "Sunshine Holidays", "hello@sunshine.test",
                             [("rome-itinerary.pdf", PDF, "application/pdf")])
    msg = email.message_from_string(sent["raw"], policy=policy.default)
    assert msg.get_content_type() == "multipart/mixed"
    attachments = list(msg.iter_attachments())
    assert [a.get_filename() for a in attachments] == ["rome-itinerary.pdf"]
    assert attachments[0].get_payload(decode=True) == PDF
    assert msg.get_body(preferencelist=("html",)).get_content().strip() == "<p>html</p>"
    assert msg["Reply-To"] == "hello@sunshine.test" and "Sunshine Holidays" in msg["From"] and "admin@plantotravel.co" in msg["From"]


async def test_send_plan_email_reports_success_and_failure(monkeypatch):
    calls = []

    async def ok(to, subject, body, html=None, **kw):
        calls.append((to, subject, kw))

    monkeypatch.setattr(settings, "smtp_host", "smtp.test")
    monkeypatch.setattr(settings, "smtp_from_email", "admin@plantotravel.co")
    monkeypatch.setattr(email_gateway, "send_email", ok)
    args = dict(to_email="guest@x.test", name="Sara", agency=AGENCY, pdf_bytes=PDF, filename="rome-itinerary.pdf", destination="Rome",
                dates="2027-03-12 to 2027-03-16", travellers="2 travellers", pdf_url="https://api.test/uploads/x.pdf")
    assert await notifications.send_plan_email(**args) is True
    to, subject, kw = calls[0]
    assert to == "guest@x.test" and "Rome" in subject and kw["attachments"] == [("rome-itinerary.pdf", PDF, "application/pdf")]
    assert kw["from_name"] == "Sunshine Holidays" and kw["reply_to"] == "hello@sunshine.test"

    async def boom(*a, **k):
        raise email_gateway.EmailSendError("smtp down")

    monkeypatch.setattr(email_gateway, "send_email", boom)
    assert await notifications.send_plan_email(**args) is False


async def test_without_smtp_nothing_is_sent_and_it_says_so(monkeypatch):
    monkeypatch.setattr(settings, "smtp_host", "")
    assert await notifications.send_plan_email(to_email="guest@x.test", name="Sara", agency=AGENCY, pdf_bytes=PDF, filename="a.pdf",
                                               destination="Rome", dates="", travellers="", pdf_url=None) is False


def test_the_email_template_shows_the_trip_and_escapes_text():
    from app.platform import email_templates

    html = email_templates.plan_email_html("<b>Sara</b>", AGENCY, destination="Rome & <Lazio>", dates="2027-03-12 to 2027-03-16", travellers="2 travellers", pdf_url=None)
    assert "Rome &amp; &lt;Lazio&gt;" in html and "&lt;b&gt;Sara&lt;/b&gt;" in html and "Sunshine Holidays" in html
