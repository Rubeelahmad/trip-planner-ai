"""Best-effort side-channel alerts for things the platform team (or a
traveler) should notice quickly — currently new demo requests (see
routers/public.py) and price-alert confirmations. Failures here are
logged, never raised: whatever triggered the notification (a saved demo
request, a saved price alert) already succeeded by the time this runs, so
a broken SMTP or WhatsApp credential must never turn into a 500 for
whoever's waiting on the actual action — they just don't get the extra
heads-up/receipt, and the real thing (the demo request, the subscription)
is still there either way."""
import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from app.config import settings
from app.platform import admin_alerts, email_gateway, email_templates, google_calendar, whatsapp_gateway

logger = logging.getLogger("trip_planner.platform.notifications")


def _pct_line(part_cents: int, whole_cents: int) -> str:
    """Plain-text equivalent of email_templates._pct, for the non-HTML
    refund status body."""
    if not whole_cents:
        return "0%"
    pct = part_cents / whole_cents * 100
    return f"{pct:.0f}%" if pct == round(pct) else f"{pct:.1f}%"


def _gateway_confirmation_note_line(request: dict) -> str:
    """Plain-text equivalent of email_templates._gateway_confirmation_note
    — see its docstring for why this is a separate, purely informational
    note rather than folded into the main fee breakdown's math. Empty
    string (no note) until the gateway has actually confirmed the refund
    and we've recorded what it really kept (request['actual_gateway_fee_cents'])."""
    fee_cents = request.get("actual_gateway_fee_cents")
    if fee_cents is None:
        return ""
    reference = request.get("gateway_refund_id")
    ref_part = f" (reference: {reference})" if reference else ""
    return (
        f"\n\nFor full transparency: our payment provider has confirmed it retained "
        f"{request['invoice_currency']} {fee_cents / 100:.2f} of its own processing fee on this specific "
        f"refund{ref_part}. This is shown for your records only - it doesn't change the amount above, which "
        f"was already calculated and sent."
    )

# Only used for the *manual* quick-add fallback link below, when Google
# Calendar automation (google_calendar.py) isn't configured.
_DEMO_DURATION = timedelta(minutes=30)
_GOOGLE_CALENDAR_BASE = "https://calendar.google.com/calendar/render"


def _format_preferred_at(request: dict) -> str | None:
    """"Tue, Oct 14 · 03:00 PM (GMT+4)" — the chosen slot in the
    REQUESTER's own timezone (not the server's), falling back to a plain
    UTC label if the browser-supplied IANA zone name didn't parse.
    Deliberately uses only the portable %d/%I strftime codes (no %-d/%-e
    "no leading zero" variants — those are glibc/macOS extensions that
    raise on Windows's C runtime)."""
    preferred_at = request.get("preferred_at")
    if not preferred_at:
        return None
    tz_name = request.get("timezone")
    if tz_name:
        try:
            local = preferred_at.astimezone(ZoneInfo(tz_name))
            return local.strftime("%a, %b %d · %I:%M %p (%Z)")
        except Exception:  # noqa: BLE001 — an unrecognized/garbled tz name just falls through to UTC below
            pass
    return preferred_at.astimezone(timezone.utc).strftime("%a, %b %d · %I:%M %p UTC")


def _google_calendar_link(request: dict) -> str | None:
    """A one-click "add to Google Calendar" link for whoever ends up
    running the demo — pre-filled with the title, the chosen time, and
    the requester already added as a guest. No Google Calendar API/OAuth
    setup needed at all: clicking this just opens a normal "create event"
    screen in the admin's own Google account. Saving it both invites the
    guest AND (Google Calendar's own default for an event with guests)
    attaches a Google Meet link automatically — Google emails that invite,
    Meet link included, straight to the requester. None when no time was
    picked (an older/legacy request, or a visitor who skipped the
    calendar step)."""
    preferred_at = request.get("preferred_at")
    if not preferred_at:
        return None
    start = preferred_at.astimezone(timezone.utc)
    end = start + _DEMO_DURATION
    fmt = "%Y%m%dT%H%M%SZ"
    title = f"Plan To Travel demo — {request.get('agency_name') or request['name']}"
    details_lines = [f"Demo call with {request['name']} ({request['email']}, {request['phone']})."]
    if request.get("agency_name"):
        details_lines.append(f"Agency: {request['agency_name']}")
    if request.get("notes"):
        details_lines.append(f"Notes: {request['notes']}")
    details_lines.append("Google Meet video conferencing is added automatically when you save this event.")
    params = {
        "action": "TEMPLATE",
        "text": title,
        "dates": f"{start.strftime(fmt)}/{end.strftime(fmt)}",
        "details": "\n".join(details_lines),
        "add": request["email"],
    }
    return f"{_GOOGLE_CALENDAR_BASE}?{urlencode(params)}"


def _demo_request_body(request: dict, *, preferred_label: str | None, meet_link: str | None, event_link: str | None) -> str:
    lines = [
        f"New demo request from {request['name']}",
        f"Email: {request['email']}",
        f"Phone: {request['phone']}",
    ]
    if request.get("agency_name"):
        lines.append(f"Agency: {request['agency_name']}")

    if preferred_label:
        lines.append(f"Requested time: {preferred_label}")
    else:
        # Legacy rows from before the calendar picker only ever had these.
        slots = ", ".join(request.get("preferred_slots") or []) or "Not specified"
        lines.append(f"Preferred time slots: {slots}")
    if request.get("notes"):
        lines.append(f"Notes: {request['notes']}")

    if meet_link:
        lines.append("")
        lines.append(f"A Google Calendar event was created automatically and {request['name']} has been invited.")
        lines.append(f"Join on Google Meet: {meet_link}")
        if event_link:
            lines.append(f"View event: {event_link}")
    else:
        # Google Calendar automation isn't configured (or the API call
        # failed) — fall back to the old one-click manual quick-add link.
        calendar_link = _google_calendar_link(request)
        if calendar_link:
            lines.append("")
            lines.append(f"Add to Google Calendar & invite {request['name']} (adds Google Meet automatically):")
            lines.append(calendar_link)
    return "\n".join(lines)


async def notify_contact_message(message: dict) -> str:
    """To the team (settings.resolved_demo_notify_email, i.e. admin@): a Contact Us form was submitted. Replies go straight
    to the visitor. Returns the status to store: 'sent', 'failed' or 'disabled' (no SMTP)."""
    await admin_alerts.contact_message(message)
    if not settings.smtp_enabled:
        return "disabled"
    lines = [
        f"New Contact Us message from {message['name']}",
        "",
        f"Email: {message['email']}",
    ]
    admin_url = f"{settings.frontend_base_url.rstrip('/')}/admin/contact-messages"
    for label, key in (("Company", "company"), ("Phone", "phone"), ("Business type", "business_type"), ("Interest", "interest")):
        if message.get(key):
            lines.append(f"{label}: {message[key]}")
    lines += ["", message["message"], "", f"Saved as contact message #{message['id']} in the admin dashboard."]
    subject = f"New Contact Us message - {message['name']}"
    try:
        await email_gateway.send_email(
            settings.resolved_demo_notify_email, subject, "\n".join(lines), reply_to=message["email"],
            html=email_templates.contact_message_html(message, admin_url=admin_url),
        )
        return "sent"
    except email_gateway.EmailSendError:
        logger.warning("contact message email failed for message_id=%s", message["id"], exc_info=True)
        return "failed"


async def notify_demo_request(request: dict) -> None:
    """To the platform team — see settings.resolved_demo_notify_email
    (defaults to settings.super_admin_email if unset). Also fully
    automates the Google Meet link: when Google Calendar automation is
    configured (settings.google_calendar_enabled), this creates the actual
    Calendar event here and stashes the resulting Meet/event links on
    `request` (as "_meet_link"/"_event_link") so
    notify_demo_request_confirmation — called right after this by the
    caller — can reuse them without creating a second, duplicate event."""
    await admin_alerts.demo_requested(request)
    preferred_label = _format_preferred_at(request)
    calendar_result = await google_calendar.create_demo_meeting(request)
    meet_link = calendar_result["meet_link"] if calendar_result else None
    event_link = calendar_result["event_link"] if calendar_result else None
    request["_meet_link"] = meet_link

    body = _demo_request_body(request, preferred_label=preferred_label, meet_link=meet_link, event_link=event_link)

    if settings.smtp_enabled:
        try:
            html = email_templates.admin_notification_html(request, preferred_label, meet_link, event_link)
            await email_gateway.send_email(
                settings.resolved_demo_notify_email, f"New demo request — {request['name']}", body, html=html,
            )
        except email_gateway.EmailSendError:
            logger.warning("demo request email notification failed", exc_info=True)

    if settings.platform_whatsapp_enabled:
        try:
            wa_to = re.sub(r"\D", "", settings.demo_request_notify_whatsapp)
            await whatsapp_gateway.send_text_message(
                phone_number_id=settings.platform_whatsapp_phone_number_id,
                access_token=settings.platform_whatsapp_access_token,
                to=wa_to,
                text=body,
            )
        except whatsapp_gateway.WhatsAppSendError:
            logger.warning("demo request WhatsApp notification failed", exc_info=True)


async def notify_demo_request_confirmation(request: dict) -> None:
    """To the PERSON who asked for the demo, not the platform team — sets
    expectations immediately, and when Google Calendar automation already
    produced a Meet link in notify_demo_request (reused here via
    request["_meet_link"], never recreated), hands it to them right away
    instead of making them wait on a human."""
    if not settings.smtp_enabled:
        return
    preferred_label = _format_preferred_at(request)
    meet_link = request.get("_meet_link")

    lines = [f"Hi {request['name']},", "", "Thanks for requesting a demo of Plan To Travel!"]
    if meet_link and preferred_label:
        lines.append(f"You're all set for {preferred_label} — join on Google Meet: {meet_link}")
        lines.append("You'll also get a separate calendar invite from Google.")
    elif preferred_label:
        lines.append(f"You asked for {preferred_label} — we'll confirm by sending you a Google Meet calendar invite for that time shortly.")
    else:
        lines.append("Our team will reach out shortly to find a time that works for you.")
    lines += ["", "Talk soon,", "The Plan To Travel team"]

    try:
        html = email_templates.requester_confirmation_html(request, preferred_label, meet_link)
        await email_gateway.send_email(request["email"], "We've got your demo request", "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("demo request confirmation email failed", exc_info=True)


async def notify_enquiry_confirmation(lead: dict, agency: dict, *, package_title: str) -> None:
    """To the TRAVELER — confirms their package enquiry actually went
    through (previously only the agency heard about it; the traveler got
    no acknowledgment at all). Branded via from_name/reply_to (see
    email_gateway.send_email's docstring) so a reply reaches the agency
    directly, not Plan To Travel."""
    if not settings.smtp_enabled or not lead.get("email"):
        return
    lines = [
        f"Thanks for your enquiry about {package_title} — {agency['name']} has been notified and will be in touch shortly.",
    ]
    try:
        html = email_templates.enquiry_confirmation_html(lead, agency, package_title=package_title)
        await email_gateway.send_email(
            lead["email"], f"We've got your enquiry — {agency['name']}", "\n".join(lines), html=html,
            from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError:
        logger.warning("enquiry confirmation email failed for lead_id=%s", lead.get("id"), exc_info=True)


async def notify_booking_payment_confirmation(lead: dict, agency: dict, *, booking_reference: str | None, outcome: str = "booked") -> None:
    """To the TRAVELER — a receipt confirming their flight/hotel booking
    payment went through. Previously the ONLY confirmation of any kind was
    a WhatsApp message, and only if they already had an active WhatsApp
    conversation with the agency — a traveler who booked straight through
    the website got nothing at all. Branded via from_name/reply_to."""
    if not settings.smtp_enabled or not lead.get("email"):
        return
    amount = f"{lead['booking_currency']} {lead['booking_value_cents'] / 100:.2f}" if lead.get("booking_value_cents") else None
    lines = {
        "booked": [f"Payment received — your booking with {agency['name']} is confirmed."],
        "failed": [f"Payment received, but we could not issue your flight ticket automatically (the fare changed). This is not a confirmed booking: an agent will rebook at the current fare or refund you in full. You do not need to pay again."],
        "awaiting_agent": [f"Payment received. Your booking with {agency['name']} is not confirmed yet: an agent will contact you shortly to confirm it."],
    }[outcome]
    if amount:
        lines.append(f"Amount: {amount}")
    if booking_reference:
        lines.append(f"Booking reference: {booking_reference}")
    platform_ref = invoice_number = manage_url = invoice_url = None
    try:
        # Our own order number and invoice number, and a link to the page where the customer (with their email) opens the
        # invoice PDF or asks for a refund. The PDF itself is only ever opened through a short-lived signed link from there.
        from app.db.pool import get_pool

        row = await get_pool().fetchrow(
            "SELECT b.public_ref, i.invoice_number FROM bookings b LEFT JOIN booking_invoices i ON i.booking_id = b.id AND i.kind = 'invoice' "
            "WHERE b.payment_reference = $1", lead.get("payment_reference"))
        if row:
            platform_ref, invoice_number = row["public_ref"], row["invoice_number"]
            manage_url = f"{settings.frontend_base_url.rstrip('/')}/manage-booking"
            invoice_url = f"{settings.frontend_base_url.rstrip('/')}/refund?txn={lead['payment_reference']}"
    except Exception:  # noqa: BLE001 — the receipt must still go out without these extras
        logger.exception("could not look up the order and invoice numbers for lead_id=%s", lead.get("id"))
    try:
        html = email_templates.booking_payment_confirmation_html(lead, agency, booking_reference=booking_reference, amount=amount, outcome=outcome,
                                                                 platform_ref=platform_ref, invoice_number=invoice_number, manage_url=manage_url, invoice_url=invoice_url)
        await email_gateway.send_email(
            lead["email"], f"Payment received — {agency['name']}", "\n".join(lines), html=html,
            from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError:
        logger.warning("booking payment confirmation email failed for lead_id=%s", lead.get("id"), exc_info=True)


async def notify_proposal_sent(lead: dict, agency: dict, *, proposals: list[dict]) -> None:
    """To the TRAVELER — a copy of the trip proposal(s) an agency just sent
    over WhatsApp (see routers/agency.py's send_lead_proposal /
    send_all_lead_proposals). Proposals currently go out WhatsApp-only;
    this is a second delivery channel so a lead who doesn't check WhatsApp
    promptly (or at all) still has it. Best-effort and skipped entirely if
    the lead has no email on file — not guaranteed for a WhatsApp-sourced
    contact. `proposals` is a list of {label, title, currency, total_price,
    pdf_url}, one or several (send-all bundles more than one)."""
    if not settings.smtp_enabled or not lead.get("email"):
        return
    lines = [f"{agency['name']} sent you {'a trip proposal' if len(proposals) == 1 else f'{len(proposals)} trip proposals'}:"]
    for p in proposals:
        lines.append(f"{p['label']}: {p['title']} ({p['currency']} {p['total_price']:,.2f}) — {p['pdf_url']}")
    subject = f"Your trip proposal from {agency['name']}" if len(proposals) == 1 else f"Your trip proposals from {agency['name']}"
    try:
        html = email_templates.proposal_sent_html(lead, agency, proposals=proposals)
        await email_gateway.send_email(
            lead["email"], subject, "\n".join(lines), html=html,
            from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError:
        logger.warning("proposal sent email failed for lead_id=%s", lead.get("id"), exc_info=True)


async def send_plan_email(*, to_email: str, name: str, agency: dict, pdf_bytes: bytes, filename: str, destination: str, dates: str,
                          travellers: str, pdf_url: str | None) -> bool:
    """To the TRAVELLER who pressed "Email plan": the itinerary PDF as an attachment (plus a link as a backup). Returns whether it was
    sent, so the page can say so honestly. Branded as the agency (display name and reply-to), never from the agency's own address."""
    if not settings.smtp_enabled or not to_email:
        return False
    text = (
        f"Hi {name}, your itinerary from {agency['name']} is attached as a PDF."
        + (f"\nTrip: {destination}" if destination else "") + (f"\nDates: {dates}" if dates else "")
        + (f"\nOpen it online: {pdf_url}" if pdf_url else "")
    )
    try:
        html = email_templates.plan_email_html(name, agency, destination=destination, dates=dates, travellers=travellers, pdf_url=pdf_url)
        await email_gateway.send_email(
            to_email, f"Your trip plan from {agency['name']}" + (f": {destination}" if destination else ""), text, html=html,
            from_name=agency["name"], reply_to=agency.get("contact_email"), attachments=[(filename, pdf_bytes, "application/pdf")],
        )
        return True
    except email_gateway.EmailSendError:
        logger.warning("plan email failed", exc_info=True)
        return False


async def send_booking_code(email: str, code: str, minutes: int, booking: dict) -> bool:
    """The customer's one-time code for Manage my booking. Plain wording, no booking details beyond the reference."""
    if not settings.smtp_enabled or not email:
        return False
    text = f"Your Plan To Travel verification code is {code}. It works once and expires in {minutes} minutes. If you did not ask for it, ignore this email."
    try:
        await email_gateway.send_email(email, f"Your verification code: {code}", text, html=email_templates.booking_code_html(code, minutes, booking))
        return True
    except email_gateway.EmailSendError:
        logger.warning("booking code email failed for %s", booking.get("public_ref"), exc_info=True)
        return False


async def notify_itinerary_ready(lead: dict, agency: dict, *, pdf_url: str) -> None:
    """To the TRAVELER — emails a link to their downloaded itinerary as a
    durable backup, since the browser download itself can be lost (closed
    tab, cleared downloads folder). Best-effort, fired right after the PDF
    actually finished uploading — see routers/chat.py's submit_lead."""
    if not settings.smtp_enabled or not lead.get("email"):
        return
    lines = [
        f"Here's a link to the itinerary {agency['name']} planned for you — keep this email for your records:",
        pdf_url,
    ]
    try:
        html = email_templates.itinerary_ready_html(lead, agency, pdf_url=pdf_url)
        await email_gateway.send_email(
            lead["email"], f"Your itinerary from {agency['name']}", "\n".join(lines), html=html,
            from_name=agency["name"], reply_to=agency.get("contact_email"),
        )
    except email_gateway.EmailSendError:
        logger.warning("itinerary-ready email failed for lead_id=%s", lead.get("id"), exc_info=True)


async def notify_new_lead(lead: dict, agency: dict) -> None:
    """To the agency itself — fired once per brand-new lead (callers only
    invoke this when repo.upsert_lead/repository.upsert_lead returned
    is_new=True, never on a repeat visit/message from the same contact).
    Gated by the agency's own notify_new_leads toggle (default on — see
    schema.sql), not just settings.smtp_enabled, since this is an agency
    preference, not a platform-wide one."""
    if not settings.smtp_enabled or not agency.get("notify_new_leads"):
        return
    to_email = agency.get("lead_notification_email") or agency.get("contact_email")
    if not to_email:
        return

    lines = [f"New lead for {agency['name']}:", "", f"Name: {lead['name']}"]
    if lead.get("email"):
        lines.append(f"Email: {lead['email']}")
    if lead.get("phone"):
        lines.append(f"Phone: {lead['phone']}")
    if lead.get("notes"):
        lines.append(f"Details: {lead['notes']}")
    lines += ["", f"View it in your dashboard: {settings.frontend_base_url}/agency/leads"]

    try:
        html = email_templates.new_lead_notification_html(lead, agency, dashboard_url=f"{settings.frontend_base_url}/agency/leads")
        await email_gateway.send_email(to_email, f"New lead: {lead['name']}", "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("new lead email notification failed for lead_id=%s", lead.get("id"), exc_info=True)


async def notify_price_alert_lead(alert: dict, agency: dict) -> None:
    """To the agency — a traveler subscribed to a price-drop alert on
    their planner, a prospect-interest signal worth following up on just
    like any other lead. Gated the same way as notify_new_lead (the
    notify_new_leads toggle + lead_notification_email fallback), even
    though this doesn't go through repo.upsert_lead's is_new dedup — a
    price-alert subscription isn't deduplicated against other lead
    sources, since the same traveler reasonably triggering both a lead
    row and a price alert should notify the agency about each."""
    if not settings.smtp_enabled or not agency.get("notify_new_leads"):
        return
    to_email = agency.get("lead_notification_email") or agency.get("contact_email")
    if not to_email:
        return

    what = (
        f"{alert['origin']} to {alert['destination']}" if alert.get("kind") == "flight" and alert.get("origin")
        else alert.get("city") or "a trip"
    )
    lines = [f"A traveler asked to be notified if {what} gets cheaper.", f"Contact: {alert['email']}"]
    if alert.get("phone"):
        lines.append(f"Phone: {alert['phone']}")

    try:
        html = email_templates.price_alert_lead_html(alert, agency, what=what)
        await email_gateway.send_email(to_email, f"New price-alert lead: {what}", "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("price-alert lead email failed for alert_id=%s", alert.get("id"), exc_info=True)


async def notify_invoice_paid(invoice: dict, agency: dict) -> None:
    """To the agency — a receipt confirming their own plan/credit-pack
    payment (not a traveler's booking payment) went through. Unlike
    notify_new_lead/notify_price_alert_lead, this is NOT gated by
    notify_new_leads — that toggle is about prospect-interest signals, not
    the agency's own transactional payments, which they should always
    hear about. Called from the Stripe/Paddle webhook handlers and their
    sync-on-return counterparts, right after
    repo.mark_invoice_paid_via_stripe/_paddle succeeds."""
    to_email = agency.get("contact_email")
    if not settings.smtp_enabled or not to_email:
        return
    lines = [
        f"Invoice #{invoice['id']} - {invoice['description']}",
        f"Amount: {invoice['currency'].upper()} {invoice['amount_cents'] / 100:.2f}",
    ]
    if invoice.get("plan_name"):
        lines.append(f"Plan: {invoice['plan_name']}")
    if invoice.get("credits"):
        lines.append(f"Credits added: {invoice['credits']}")
    try:
        html = email_templates.invoice_paid_html(invoice, agency)
        await email_gateway.send_email(to_email, "Payment received", "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("invoice-paid email failed for invoice_id=%s", invoice.get("id"), exc_info=True)


async def notify_price_alert_confirmation(alert: dict) -> None:
    """Confirms a "notify me if this gets cheaper" subscription to the
    traveler who requested it (Popular Searches page) — sent to THEM, not
    the platform team, unlike every other function here. Same best-effort
    contract: the alert row is already saved by the time this runs, so a
    broken SMTP config must never turn the subscribe action into an
    error — the traveler just doesn't get a confirmation email, the
    subscription is still live. There's no price-drop email yet (that
    needs a recurring job reading repo.get_price_trend against pending
    alerts, not built here) — this is only the "you're on the list" receipt."""
    if not settings.smtp_enabled:
        return
    if alert["kind"] == "flight":
        what = f"{alert['origin']} → {alert['destination']}"
    else:
        what = alert["city"]
    body = (
        f"You'll get an email here at {alert['email']} if the price for {what} drops.\n\n"
        "No action needed — just keep an eye on your inbox."
    )
    try:
        await email_gateway.send_email(alert["email"], f"Price alert set for {what}", body, html=email_templates.price_alert_confirmation_html(alert, what=what))
    except email_gateway.EmailSendError:
        logger.warning("price alert confirmation email failed", exc_info=True)


_LARGE_REFUND_THRESHOLD_CENTS = 20_000  # $200 — arbitrary but cheap to tune; just flags which refund emails to open first


async def notify_refund_requested(request: dict, agency: dict) -> None:
    """To the platform team — a new refund request is waiting on a
    decision. Reuses the same admin address as demo requests (see
    settings.resolved_demo_notify_email) rather than a separate setting —
    there's only one "someone on the team should look at this" inbox."""
    await admin_alerts.plan_refund_requested(request, agency)
    if not settings.smtp_enabled:
        return
    large = request["net_refund_cents"] >= _LARGE_REFUND_THRESHOLD_CENTS
    subject = f"New refund request — {agency['name']}"
    if large:
        subject = f"⚠️ Large refund request — {agency['name']}"
    lines = [
        f"New refund request from {agency['name']}",
        f"Invoice: #{request['invoice_id']} — {request['invoice_description']}",
        f"Requested net refund: {request['invoice_currency']} {request['net_refund_cents'] / 100:.2f}",
        f"Credits clawback: {request['credits_clawback']}",
        f"Reason: {request['reason']}",
    ]
    try:
        html = email_templates.refund_requested_admin_html(request, agency, large=large)
        await email_gateway.send_email(settings.resolved_demo_notify_email, subject, "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("refund request admin notification failed", exc_info=True)


async def notify_whatsapp_setup_requested(request: dict) -> None:
    """To the platform team — an agency asked for its WhatsApp number to
    be connected (self-service is deliberately not offered — see
    schema.sql's whatsapp_setup_requests comment). Without this, the only
    way to notice a new request was to manually open the admin dashboard's
    WhatsApp requests queue."""
    await admin_alerts.whatsapp_setup_requested(request)
    if not settings.smtp_enabled:
        return
    lines = [f"{request['agency_name']} asked to have their WhatsApp number connected."]
    if request.get("note"):
        lines.append(f"Note: {request['note']}")
    try:
        html = email_templates.whatsapp_setup_requested_admin_html(request)
        await email_gateway.send_email(
            settings.resolved_demo_notify_email, f"WhatsApp setup requested — {request['agency_name']}",
            "\n".join(lines), html=html,
        )
    except email_gateway.EmailSendError:
        logger.warning("WhatsApp setup request admin notification failed", exc_info=True)


async def notify_agency_signup(agency: dict) -> None:
    """To the platform team — a brand-new agency self-registered and is
    sitting in 'pending' status awaiting approval (see routers/auth.py's
    signup endpoint). Without this, a pending signup was only visible by
    manually browsing the agencies list and noticing one."""
    await admin_alerts.agency_signed_up(agency)
    if not settings.smtp_enabled:
        return
    lines = [
        f"{agency['name']} just signed up and is awaiting approval.",
        f"Contact: {agency['contact_email']}",
    ]
    try:
        html = email_templates.agency_signup_admin_html(agency)
        await email_gateway.send_email(
            settings.resolved_demo_notify_email, f"New agency signup — {agency['name']}", "\n".join(lines), html=html,
        )
    except email_gateway.EmailSendError:
        logger.warning("agency signup admin notification failed", exc_info=True)


async def notify_package_submitted(package: dict, agency: dict) -> None:
    """To the platform team — a package was created or edited and is now
    sitting in the 'pending' review queue (any edit to a live package also
    reverts it to pending — see repo.update_agency_package). Without this,
    a submission was only visible by manually opening the admin packages
    list filtered to 'pending'."""
    await admin_alerts.package_submitted(package, agency)
    if not settings.smtp_enabled:
        return
    lines = [
        f"{agency['name']} submitted a package for review: {package['title']} ({package['destination']}).",
    ]
    try:
        html = email_templates.package_submitted_admin_html(package, agency)
        await email_gateway.send_email(
            settings.resolved_demo_notify_email, f"Package awaiting review — {agency['name']}",
            "\n".join(lines), html=html,
        )
    except email_gateway.EmailSendError:
        logger.warning("package submitted admin notification failed", exc_info=True)


async def notify_booking_fulfillment_failed(order_request: dict, agency: dict | None, *, error: str) -> None:
    """To the platform team — a traveler's card was already charged (via
    Stripe) for a direct flight booking, but creating the actual Duffel
    order (the real PNR) failed. This is the single most urgent email in
    the product: real money moved with nothing to show for it, and only a
    human can resolve it (retry the booking manually, or refund). See
    stripe_webhook.py's _create_duffel_order_if_pending — previously this
    failure was logged only, with no alert at all."""
    await admin_alerts.fulfillment_failed(order_request, agency, error)
    if not settings.smtp_enabled:
        return
    agency_name = agency["name"] if agency else f"agency #{order_request['agency_id']}"
    lines = [
        f"A traveler was charged for a flight booking with {agency_name}, but the Duffel order failed to create.",
        f"Amount charged: {order_request['currency']} {order_request['total_amount']}",
        f"Error: {error}",
        "This needs manual follow-up — either retry the booking or refund the traveler.",
    ]
    try:
        html = email_templates.booking_fulfillment_failed_admin_html(order_request, agency_name, error=error)
        await email_gateway.send_email(
            settings.resolved_demo_notify_email, f"⚠️ Booking failed after payment — {agency_name}",
            "\n".join(lines), html=html,
        )
    except email_gateway.EmailSendError:
        logger.warning("booking fulfillment failure admin notification failed", exc_info=True)


async def notify_refund_status(request: dict, agency: dict, *, status: str) -> None:
    """To the agency — covers every status they actually need to hear
    about (processing/refunded/rejected/failed). Looks up the requester's
    own email (request['requested_by_email']) rather than the agency's
    general contact_email, since the person who asked is who should hear
    back first."""
    to_email = request.get("requested_by_email") or agency.get("contact_email")
    if not settings.smtp_enabled or not to_email:
        return
    subjects = {
        "processing": f"We're processing your refund for invoice #{request['invoice_id']}",
        "refunded": f"Your refund for invoice #{request['invoice_id']} is complete",
        "rejected": f"Your refund request for invoice #{request['invoice_id']} was declined",
        "failed": f"We couldn't process your refund for invoice #{request['invoice_id']}",
        "cancelled": f"Your refund request for invoice #{request['invoice_id']} was cancelled",
    }
    def breakdown_lines() -> str:
        currency = request["invoice_currency"]
        return (
            f"Reason given: {request['reason']}\n\n"
            f"Refund-eligible amount:            {currency} {request['gross_refund_cents'] / 100:.2f}\n"
            f"- Estimated payment processing fee ({_pct_line(request['fee_cents'], request['gross_refund_cents'])}): "
            f"-{currency} {request['fee_cents'] / 100:.2f}\n"
            f"- Plan To Travel service fee ({_pct_line(request['platform_fee_cents'], request['gross_refund_cents'])}): "
            f"-{currency} {request['platform_fee_cents'] / 100:.2f}\n"
            f"= You'll receive:                  {currency} {request['net_refund_cents'] / 100:.2f}\n"
            + (
                f"  (includes {currency} {request['tax_in_net_cents'] / 100:.2f} tax - not an extra deduction, "
                f"just part of the amount above)\n"
                if request.get("tax_in_net_cents") is not None else ""
            )
            + f"\n(All amounts above are tax-inclusive - any sales tax/VAT is already accounted for within these "
            f"figures, never added or deducted separately. This amount was locked in the moment the request was "
            f"made - it's exactly what you'll receive, not subject to change before it's paid out.)\n"
        )

    bodies = {
        "processing": (
            f"{breakdown_lines()}\n"
            f"This typically completes within a few business days on our end; your bank or card issuer may then "
            f"take an additional 5-10 business days to post the funds, which is standard for card refunds. "
            f"{request['credits_clawback']} credits will be removed from your balance once the refund is confirmed "
            f"complete, not before."
        ),
        "refunded": (
            f"{breakdown_lines()}\n"
            f"This has been sent to your original payment method. {request['credits_clawback']} credits have been "
            f"removed from your balance."
            f"{_gateway_confirmation_note_line(request)}"
        ),
        "rejected": request.get("review_note") or "Our team reviewed your request and wasn't able to approve it this time.",
        "failed": "Your payment provider didn't complete this refund. Nothing has changed on your account.",
        "cancelled": "Our team has cancelled this refund request. Nothing has changed on your account.",
    }
    try:
        html = email_templates.refund_status_html(request, agency, status=status)
        await email_gateway.send_email(to_email, subjects[status], bodies[status], html=html)
    except email_gateway.EmailSendError:
        logger.warning("refund status (%s) email failed for request_id=%s", status, request.get("id"), exc_info=True)


async def notify_agency_signup_received(agency: dict) -> None:
    """To the NEW AGENCY'S OWNER — acknowledges a self-service signup while
    it waits for approval (the team's own alert is notify_agency_signup)."""
    if not settings.smtp_enabled or not agency.get("contact_email"):
        return
    text = f"Thanks for signing up, {agency['name']}. Your account is pending approval — we'll email you as soon as it's active."
    try:
        html = email_templates.agency_signup_received_html(agency)
        await email_gateway.send_email(agency["contact_email"], "We've received your Plan To Travel application", text, html=html)
    except email_gateway.EmailSendError:
        logger.warning("agency signup acknowledgement failed for agency_id=%s", agency.get("id"), exc_info=True)


async def notify_agency_approved(agency: dict) -> None:
    """To the agency's owner — the account was approved and is live."""
    if not settings.smtp_enabled or not agency.get("contact_email"):
        return
    text = f"{agency['name']} has been approved on Plan To Travel. Sign in to your dashboard to get started."
    try:
        html = email_templates.agency_approved_html(agency, trial_credits=settings.trial_credits)
        await email_gateway.send_email(agency["contact_email"], f"{agency['name']} is approved — welcome to Plan To Travel", text, html=html)
    except email_gateway.EmailSendError:
        logger.warning("agency approval email failed for agency_id=%s", agency.get("id"), exc_info=True)


async def notify_password_changed(email: str, name: str) -> None:
    """Security notice to a user whose password was just changed."""
    if not settings.smtp_enabled or not email:
        return
    when = datetime.now(timezone.utc).strftime("%d %b %Y at %H:%M UTC")
    text = f"Hi {name}, your Plan To Travel password was changed on {when}. If this wasn't you, reply to this email right away."
    try:
        html = email_templates.password_changed_html(name, when=when)
        await email_gateway.send_email(email, "Your Plan To Travel password was changed", text, html=html)
    except email_gateway.EmailSendError:
        logger.warning("password change notice failed", exc_info=True)


async def send_password_reset(email: str, name: str, reset_url: str, minutes: int) -> bool:
    """The reset link. Returns False when e-mail isn't configured or sending failed (the caller logs it; the
    requester is never told, so the response can't reveal whether an account exists)."""
    if not settings.smtp_enabled or not email:
        return False
    text = (
        f"Hi {name}, use this link to choose a new Plan To Travel password (valid {minutes} minutes, one use): "
        f"{reset_url}\nIf you didn't ask for this, ignore this email."
    )
    try:
        html = email_templates.password_reset_html(name, reset_url=reset_url, minutes=minutes)
        await email_gateway.send_email(email, "Reset your Plan To Travel password", text, html=html)
        return True
    except email_gateway.EmailSendError:
        logger.warning("password reset email failed", exc_info=True)
        return False


async def notify_feedback_received(agency: dict, feedback: dict) -> None:
    """To the agency: a customer left end-of-chat feedback on WhatsApp. Sent whenever email is configured and the agency
    has a notification address; the dashboard shows it live and on the Feedback page regardless."""
    to_email = agency.get("lead_notification_email") or agency.get("contact_email")
    if not settings.smtp_enabled or not to_email:
        return
    rating = feedback.get("rating")
    name = feedback.get("name") or "A customer"
    lines = [f"New feedback for {agency['name']}:", "", f"Customer: {name}"]
    if rating:
        lines.append(f"Rating: {rating}/5")
    if feedback.get("comment"):
        lines.append(f"Comment: {feedback['comment']}")
    url = f"{settings.frontend_base_url.rstrip('/')}/agency/feedback"
    lines += ["", f"See all feedback: {url}"]
    subject = f"{name} left feedback" + (f" ({rating}/5)" if rating else "")
    try:
        html = email_templates.feedback_received_html(agency, feedback, dashboard_url=url)
        await email_gateway.send_email(to_email, subject, "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("feedback email failed for agency_id=%s", agency.get("id"), exc_info=True)


async def notify_agency_booking_needs_action(agency: dict, info: dict) -> None:
    """To the agency: a customer has PAID but a person has to act: the flight could not be ticketed (the fare moved) or
    the hotel needs confirming. Always sent when email is configured: it is money already collected."""
    to_email = agency.get("lead_notification_email") or agency.get("contact_email")
    if not settings.smtp_enabled or not to_email:
        return
    failed = info.get("outcome") == "failed"
    name = info.get("name") or "A customer"
    amount = f"{info.get('currency', '')} {(info.get('amount_cents') or 0) / 100:,.2f}".strip()
    subject = f"Action needed: {name} paid {amount}" + (" but the flight could not be ticketed" if failed else ", confirm their hotel")
    url = f"{settings.frontend_base_url.rstrip('/')}/agency/bookings"
    lines = [
        f"{name} has paid {amount}.",
        "The flight could not be ticketed automatically (the fare changed). Contact them to rebook at the current fare or refund them in full."
        if failed else "Their hotel booking needs an agent to confirm it. Contact them, or send a separate payment link on WhatsApp if one is needed.",
        "", f"See it in your dashboard: {url}",
    ]
    try:
        html = email_templates.booking_needs_action_html(agency, info, dashboard_url=url)
        await email_gateway.send_email(to_email, subject, "\n".join(lines), html=html)
    except email_gateway.EmailSendError:
        logger.warning("booking action email failed for agency_id=%s", agency.get("id"), exc_info=True)


async def notify_customer_refund(refund: dict, event: str, agency: dict) -> bool:
    """To the customer: the state of their refund request. Returns True if an email went out (False when there is no address
    or email is not configured). Deduplication is the caller's job (one claim per request and event)."""
    to_email = refund.get("customer_email") or refund.get("requester_email")
    if not settings.smtp_enabled or not to_email:
        return False
    amount = f"{refund['currency']} {int(refund.get('approved_cents') or refund['requested_cents']) / 100:,.2f}"
    subjects = {
        "requested": "We received your refund request", "under_review": "Your refund request is under review", "needs_info": "More information needed for your refund",
        "rejected": "Your refund request", "processing": "Your refund was approved",
        "succeeded": "Your refund has been issued", "failed": "A problem with your refund",
    }
    text = f"Refund request {refund['public_ref']} ({amount}): {subjects[event]}."
    try:
        html = email_templates.customer_refund_html(refund, event, agency)
        await email_gateway.send_email(to_email, f"{subjects[event]} - {agency['name']}", text, html=html, from_name=agency["name"], reply_to=agency.get("contact_email"))
        return True
    except email_gateway.EmailSendError:
        logger.warning("customer refund email failed for request %s", refund.get("public_ref"), exc_info=True)
        return False


async def notify_agency_refund_update(refund: dict, event: str, agency: dict) -> None:
    """To the agency: a step in its customer's refund request (it follows along; Super Admin decides)."""
    to_email = agency.get("lead_notification_email") or agency.get("contact_email")
    if not settings.smtp_enabled or not to_email:
        return
    url = f"{settings.frontend_base_url.rstrip('/')}/agency/refunds"
    subjects = {
        "requested": "Refund request received by Plan To Travel", "under_review": "Refund request under review", "needs_info": "More information needed on a refund request",
        "rejected": "Refund request declined", "processing": "Refund approved", "succeeded": "Refund completed", "failed": "A refund could not be completed",
    }
    try:
        html = email_templates.refund_update_agency_html(refund, event, agency, dashboard_url=url)
        await email_gateway.send_email(to_email, f"{subjects[event]} ({refund['public_ref']})", f"{subjects[event]}: request {refund['public_ref']}. {url}", html=html)
    except email_gateway.EmailSendError:
        logger.warning("agency refund update email failed for agency_id=%s", agency.get("id"), exc_info=True)


async def notify_admin_refund(refund: dict, event: str, *, note: str | None = None) -> None:
    """To the Super Admin team (SUPER_ADMIN_EMAIL): a new refund to review, an agency reply, or a failed refund."""
    from app.platform import repo

    agency = await repo.get_agency(refund["agency_id"])
    await admin_alerts.customer_refund(refund, event, agency)
    to_email = settings.super_admin_email
    if not settings.smtp_enabled or not to_email:
        return
    url = f"{settings.frontend_base_url.rstrip('/')}/admin/operations"
    subjects = {"requested": "New refund request to review", "agency_responded": "The agency replied on a refund request", "failed": "A refund failed"}
    try:
        html = email_templates.refund_admin_html(refund, event, agency, dashboard_url=url, note=note)
        await email_gateway.send_email(to_email, f"{subjects[event]} ({refund['public_ref']})", f"{subjects[event]}: {refund['public_ref']}. {url}", html=html)
    except email_gateway.EmailSendError:
        logger.warning("admin refund email failed for request %s", refund.get("public_ref"), exc_info=True)


async def notify_admin_booking(booking: dict, event: str) -> None:
    """To the Super Admin team: a booking reached a step worth knowing about (paid, airline/hotel confirmed, failed, needs a person)."""
    await admin_alerts.booking_needs_attention(booking, event)
    to_email = settings.super_admin_email
    if not settings.smtp_enabled or not to_email:
        return
    subjects = {
        "paid": "Booking paid", "supplier_confirmed": "Booking confirmed with the supplier",
        "supplier_failed": "Booking paid but the supplier step failed", "supplier_manual_review": "Paid booking needs confirmation by a person",
    }
    customer = booking.get("customer") or {}
    amount = f"{booking['currency']} {booking['paid_minor'] / 100:,.2f}" if booking.get("paid_minor") else f"{booking['currency']} {booking['total_minor'] / 100:,.2f}"
    text = "\n".join([
        f"{subjects[event]}: {booking['public_ref']}", f"Customer: {customer.get('name') or '-'} ({customer.get('email') or '-'})", f"Product: {booking['product']}",
        f"Amount: {amount}", f"Payment: {booking['payment_status']}, supplier: {booking['supplier_status']}, refund: {booking['refund_status']}",
        f"Payment reference: {booking.get('payment_reference') or '-'}", f"{settings.frontend_base_url.rstrip('/')}/admin/bookings",
    ])
    try:
        await email_gateway.send_email(
            to_email, f"{subjects[event]} ({booking['public_ref']})", text,
            html=email_templates.admin_booking_html(booking, event, amount=amount, admin_url=f"{settings.frontend_base_url.rstrip('/')}/admin/bookings"))
    except email_gateway.EmailSendError:
        logger.warning("admin booking email failed for %s", booking.get("public_ref"), exc_info=True)


async def notify_admin_dispute(context: dict, adjustment: dict) -> None:
    """To the Super Admin team: a cardholder opened a dispute (chargeback) on a booking payment. Needs a person, with the payment provider."""
    await admin_alerts.payment_dispute(context, adjustment)
    to_email = settings.super_admin_email
    if not settings.smtp_enabled or not to_email:
        return
    url = f"{settings.frontend_base_url.rstrip('/')}/admin/operations"
    text = (f"A payment dispute ({adjustment.get('action')}) was opened on transaction {context.get('payment_reference')} for "
            f"{context.get('agency_name')} ({context.get('name')}). Respond to it in the payment provider's dashboard and review the booking: {url}")
    try:
        await email_gateway.send_email(to_email, "Payment dispute needs a response", text, html=email_templates.admin_dispute_html(context, adjustment, admin_url=url))
    except email_gateway.EmailSendError:
        logger.warning("dispute email failed for transaction %s", context.get("payment_reference"), exc_info=True)


async def notify_handoff(agency: dict, summary: dict) -> None:
    """To the agency — a WhatsApp conversation was passed to a person (see
    platform/handoff.py)."""
    to = agency.get("lead_notification_email") or agency.get("contact_email")
    if not settings.smtp_enabled or not to:
        return
    from app.platform import handoff

    name = (summary.get("customer") or {}).get("name") or "A customer"
    try:
        html = email_templates.handoff_html(summary, agency, dashboard_url=f"{settings.frontend_base_url.rstrip('/')}/agency/leads")
        await email_gateway.send_email(to, f"{name} needs a person on WhatsApp", handoff.to_text(summary), html=html)
    except email_gateway.EmailSendError:
        logger.warning("handoff email failed for agency_id=%s", agency.get("id"), exc_info=True)


# --- credits lifecycle (to the agency; always sent, never gated by notify_new_leads) -----------------------

async def _send_agency_email(agency: dict, subject: str, text: str, html: str) -> bool:
    """True if the email went out. Never raises; the caller un-claims the notice on False so the next sweep retries."""
    to_email = agency.get("lead_notification_email") or agency.get("contact_email")
    if not settings.smtp_enabled or not to_email:
        return False
    try:
        await email_gateway.send_email(to_email, subject, text, html=html)
        return True
    except email_gateway.EmailSendError:
        logger.warning("%s email failed for agency_id=%s", subject, agency.get("id"), exc_info=True)
        return False


async def notify_credits_zero(agency: dict, ends_at) -> bool:
    return await _send_agency_email(
        agency, "Your credits are used up — your planner stays online for 30 days",
        f"{agency['name']} has run out of credits. Your planner stays fully online until {ends_at:%d %b %Y}. "
        "After that it is unpublished until you add credits.",
        email_templates.credits_zero_html(agency, ends_at, settings.zero_credit_grace_days),
    )


async def notify_grace_reminder(agency: dict, days_left: int, ends_at) -> bool:
    return await _send_agency_email(
        agency, "Your planner will be unpublished soon",
        f"Add credits before {ends_at:%d %b %Y} or {agency['name']}'s planner will be unpublished ({days_left} day(s) left).",
        email_templates.grace_reminder_html(agency, days_left, ends_at),
    )


async def notify_unpublished(agency: dict) -> bool:
    return await _send_agency_email(
        agency, "Your planner is now unpublished",
        f"{agency['name']}'s planner is offline because credits ran out. Add credits to republish it.",
        email_templates.unpublished_html(agency),
    )


async def notify_credits_low(agency: dict, balance: int) -> bool:
    return await _send_agency_email(
        agency, f"You have {balance} credits left",
        f"{agency['name']} has {balance} credits left. Top up to avoid your planner going offline.",
        email_templates.credits_low_html(agency, balance),
    )


async def notify_missed_activity(agency: dict, counts: dict) -> bool:
    summary = ", ".join(f"{n} x {kind}" for kind, n in counts.items())
    return await _send_agency_email(
        agency, "A customer tried to use your planner while it's offline",
        f"{agency['name']}'s planner is unpublished (credits ran out). Customers tried: {summary}. Add credits to republish.",
        email_templates.missed_activity_html(agency, counts),
    )


async def notify_renewal_due(agency: dict, invoice: dict, ends_at) -> bool:
    return await _send_agency_email(
        agency, "Your plan renewal is ready to pay",
        f"Your plan renews on {ends_at:%d %b %Y}. Pay invoice #{invoice['id']} to add the credits.",
        email_templates.renewal_due_html(agency, invoice, ends_at),
    )
