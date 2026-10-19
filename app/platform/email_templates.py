"""HTML email templates for demo-request notifications (see
notifications.py) — table-based layout with inline styles throughout
(no <style> block, no external stylesheet/image) since that's the only
markup subset that renders consistently across Gmail, Outlook desktop and
mobile mail clients. No hosted logo image: there's no production domain
yet for a URL that would reliably load in every client, and the app's
real logo (components/Logo.tsx) is an inline SVG styled with CSS custom
properties that don't resolve outside a browser anyway — so the "logo" is
a plain color badge + wordmark built from the platform's own fixed brand
color instead, which renders identically everywhere with zero network
dependency."""
import html as _html

_BRAND = "#d6136c"
_BRAND_DARK = "#b00e58"
_ACCENT = "#ff8a3d"
_INK = "#1a1523"
_MUTED = "#6b7280"
_BORDER = "#ececec"
_BG = "#f6f4f7"


def _esc(value: object) -> str:
    return _html.escape(str(value)) if value is not None else ""


def _money(cents: int, currency: str) -> str:
    return f"{currency.upper()} {cents / 100:,.2f}"


def _header() -> str:
    return f"""
    <tr>
      <td style="padding:32px 32px 24px 32px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td style="width:52px;height:52px;border-radius:14px;background:{_BRAND};text-align:center;vertical-align:middle;font:400 24px Arial,Helvetica,sans-serif;color:#ffffff;" align="center">&#9992;&#65039;</td>
            <td style="padding-left:14px;" valign="middle">
              <div style="font:700 19px Arial,Helvetica,sans-serif;color:{_INK};letter-spacing:-0.3px;">Plan To <span style="color:{_BRAND};">Travel</span></div>
              <div style="font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};margin-top:2px;">AI-powered trip planning platform for travel agencies</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr><td style="height:3px;line-height:3px;background:linear-gradient(90deg,{_BRAND},{_ACCENT});font-size:0;">&nbsp;</td></tr>
    """


# Six core capabilities, each shown as an icon + title + one-line
# description — the same shortlist used to pitch the product on the
# /for-agencies marketing page, condensed for an email-safe 2-column grid.
_FEATURES: list[tuple[str, str, str]] = [
    ("&#129302;", "AI Trip Planner", "A multi-step chat assistant that searches flights &amp; hotels and builds full day-by-day itineraries from natural-language requests."),
    ("&#128172;", "WhatsApp Automation", "Captures and qualifies leads straight from WhatsApp, around the clock, and hands them to your team ready to close."),
    ("&#9992;&#65039;", "Live Flight &amp; Hotel Search", "Real-time pricing and availability for flights and hotels, not guesses &mdash; so quotes are accurate the moment a customer asks."),
    ("&#127912;", "Your Own Branding", "Fully white-labeled with your agency's name, colors and domain &mdash; customers experience it as your product, not ours."),
    ("&#128202;", "Agency Dashboard &amp; Analytics", "Every search, lead and booking tracked in one place, so you can see exactly what's converting."),
    ("&#128179;", "Pay-as-you-grow Credits", "Start free with trial credits, then scale on usage-based pricing as traffic grows &mdash; no big upfront commitment."),
]


def _feature_grid() -> str:
    cards = []
    for icon, title, desc in _FEATURES:
        cards.append(f"""
        <td width="50%" valign="top" style="padding:0 8px 16px 0;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:{_BG};border-radius:10px;">
            <tr>
              <td style="padding:14px 16px;">
                <div style="font:400 20px Arial,Helvetica,sans-serif;line-height:1;">{icon}</div>
                <div style="font:700 13px Arial,Helvetica,sans-serif;color:{_INK};margin-top:8px;">{title}</div>
                <div style="font:400 12px/1.5 Arial,Helvetica,sans-serif;color:{_MUTED};margin-top:4px;">{desc}</div>
              </td>
            </tr>
          </table>
        </td>
        """)
    # Two cards per row, three rows — plain <table> markup (no flex/grid,
    # which Outlook's Word rendering engine ignores) so columns line up
    # consistently across clients.
    rows = "".join(f"<tr>{cards[i]}{cards[i + 1]}</tr>" for i in range(0, len(cards), 2))
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:14px;">
      {rows}
    </table>
    """


def _footer() -> str:
    return f"""
    <tr>
      <td style="padding:24px 32px 30px 32px;border-top:1px solid {_BORDER};">
        <div style="font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};line-height:1.6;">
          Plan To Travel &mdash; an AI trip planner your travel agency can put on its own website in minutes.<br>
          Questions? Just reply to this email.
        </div>
      </td>
    </tr>
    """


def _wrap(title: str, body_html: str) -> str:
    return f"""<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{_esc(title)}</title>
  </head>
  <body style="margin:0;padding:0;background:{_BG};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{_BG};padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid {_BORDER};">
            {_header()}
            <tr>
              <td style="padding:8px 32px 28px 32px;font:400 14px/1.65 Arial,Helvetica,sans-serif;color:{_INK};">
                {body_html}
              </td>
            </tr>
            {_footer()}
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>"""


def _meet_button(meet_link: str) -> str:
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0;">
      <tr>
        <td style="border-radius:10px;background:{_BRAND};" align="center">
          <a href="{_esc(meet_link)}" target="_blank" style="display:inline-block;padding:12px 24px;font:700 14px Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:10px;">
            Join on Google Meet &rarr;
          </a>
        </td>
      </tr>
    </table>
    <div style="font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};word-break:break-all;">
      Or paste this link in your browser:<br>
      <a href="{_esc(meet_link)}" style="color:{_BRAND};">{_esc(meet_link)}</a>
    </div>
    """


def _pct(part_cents: int, whole_cents: int) -> str:
    """5% / 3.6% rendered without a trailing .0 for whole percentages —
    whole_cents is always gross_refund_cents, which is 0 only for a refund
    request this never actually applies to (quote_refund always has a
    positive gross for any real invoice), so the 0 guard is just
    defensive."""
    if not whole_cents:
        return "0%"
    pct = part_cents / whole_cents * 100
    return f"{pct:.0f}%" if pct == round(pct) else f"{pct:.1f}%"


def _refund_breakdown_table(request: dict) -> str:
    """The exact fee math behind a refund, laid out the same way for both
    the 'processing' and 'refunded' emails — so an agency can see precisely
    why the amount they're getting is less than what they originally paid:
    gross eligible amount, minus the gateway's own processing fee, minus
    Plan To Travel's separate service fee, equals what actually moves.
    These three numbers always sum exactly to net_refund_cents (fixed the
    moment the refund was approved) — see refunds.py's module docstring
    for why that's fixed before the gateway even confirms anything."""
    gross = request["gross_refund_cents"]
    fee = request["fee_cents"]
    platform_fee = request["platform_fee_cents"]
    net = request["net_refund_cents"]
    tax_in_net = request.get("tax_in_net_cents")
    currency = request["invoice_currency"]
    row = lambda label, amount, bold=False: f"""
      <tr>
        <td style="padding:6px 0;font:{'700' if bold else '400'} 13px Arial,Helvetica,sans-serif;color:{_INK if bold else _MUTED};{'border-top:1px solid ' + _BORDER + ';padding-top:10px;' if bold else ''}">{label}</td>
        <td style="padding:6px 0;text-align:right;font:{'700' if bold else '400'} 13px Arial,Helvetica,sans-serif;color:{_INK};{'border-top:1px solid ' + _BORDER + ';padding-top:10px;' if bold else ''}">{amount}</td>
      </tr>
    """
    tax_note = (
        f"""<p style="margin:2px 0 0 0;text-align:right;font:400 11px Arial,Helvetica,sans-serif;color:{_MUTED};">
          (includes {_money(tax_in_net, currency)} tax &mdash; not an extra deduction, just part of the amount above)
        </p>"""
        if tax_in_net is not None else ""
    )
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:12px 0;">
      {row("Refund-eligible amount", _money(gross, currency))}
      {row(f"&minus; Estimated payment processing fee ({_pct(fee, gross)})", f"&minus;{_money(fee, currency)}")}
      {row(f"&minus; Plan To Travel service fee ({_pct(platform_fee, gross)})", f"&minus;{_money(platform_fee, currency)}")}
      {row("You'll receive", _money(net, currency), bold=True)}
    </table>
    {tax_note}
    <p style="margin:0 0 12px 0;font:400 11px Arial,Helvetica,sans-serif;color:{_MUTED};">
      All amounts above are tax-inclusive &mdash; any sales tax/VAT is already accounted for within these figures, never added or deducted separately. This amount was locked in the moment the request was made &mdash; it's exactly what you'll receive, not subject to change before it's paid out.
    </p>
    """


def _gateway_confirmation_note(request: dict) -> str:
    """A purely informational line for the 'refunded' email, shown only
    once the gateway has actually confirmed the refund and we've recorded
    what it really kept for itself (request['actual_gateway_fee_cents'] —
    see repo.finalize_refund / paddle_gateway.get_adjustment_details /
    stripe_gateway.get_original_charge_fee_cents). Deliberately NOT folded
    into _refund_breakdown_table's math: that table's numbers are fixed at
    approval time from our own flat-rate ESTIMATE and already sum exactly
    to net_refund_cents — mixing in this separately-timed, separately-
    sourced actual figure would make the breakdown look inconsistent
    rather than more transparent. This note exists purely to show the
    agency we're not hiding anything about the gateway's real cut, without
    implying their refund amount (already fixed and already sent) changes
    because of it."""
    fee_cents = request.get("actual_gateway_fee_cents")
    if fee_cents is None:
        return ""
    currency = request["invoice_currency"]
    reference = request.get("gateway_refund_id")
    ref_line = f" (reference: {_esc(reference)})" if reference else ""
    return f"""
    <p style="margin:10px 0 0 0;padding:10px 12px;background:{_BG};border-radius:8px;font:400 12px/1.6 Arial,Helvetica,sans-serif;color:{_MUTED};">
      For full transparency: our payment provider has confirmed it retained {_money(fee_cents, currency)} of its own
      processing fee on this specific refund{ref_line}. This is shown for your records only &mdash; it doesn't change
      the amount above, which was already calculated and sent.
    </p>
    """


def _detail_row(label: str, value: str) -> str:
    return f"""
    <tr>
      <td style="padding:6px 0;font:700 13px Arial,Helvetica,sans-serif;color:{_MUTED};width:120px;vertical-align:top;">{_esc(label)}</td>
      <td style="padding:6px 0;font:400 14px Arial,Helvetica,sans-serif;color:{_INK};vertical-align:top;">{value}</td>
    </tr>
    """


def admin_notification_html(request: dict, preferred_label: str | None, meet_link: str | None, event_link: str | None) -> str:
    """To the platform team (settings.resolved_demo_notify_email) — the
    full lead details plus, when Google Calendar automation is configured,
    the ready-made Meet link (no manual calendar click needed)."""
    rows = [
        _detail_row("Name", _esc(request["name"])),
        _detail_row("Email", f'<a href="mailto:{_esc(request["email"])}" style="color:{_BRAND};">{_esc(request["email"])}</a>'),
        _detail_row("Phone", _esc(request["phone"])),
    ]
    if request.get("agency_name"):
        rows.append(_detail_row("Agency", _esc(request["agency_name"])))
    if preferred_label:
        rows.append(_detail_row("Requested time", _esc(preferred_label)))
    else:
        slots = ", ".join(request.get("preferred_slots") or []) or "Not specified"
        rows.append(_detail_row("Preferred slots", _esc(slots)))
    if request.get("notes"):
        rows.append(_detail_row("Notes", _esc(request["notes"])))

    meet_section = ""
    if meet_link:
        meet_section = f"""
        <p style="margin:18px 0 6px 0;font:700 14px Arial,Helvetica,sans-serif;color:{_INK};">
          A Google Calendar event was created automatically and {_esc(request["name"])} has already been invited.
        </p>
        {_meet_button(meet_link)}
        """
        if event_link:
            meet_section += f'<div style="margin-top:4px;"><a href="{_esc(event_link)}" style="font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">View event in Google Calendar &rarr;</a></div>'
    elif preferred_label:
        meet_section = f"""
        <p style="margin:18px 0 0 0;font:400 13px Arial,Helvetica,sans-serif;color:{_MUTED};">
          Google Calendar automation isn't configured yet, so no Meet link was generated automatically &mdash;
          create the call manually for {_esc(preferred_label)} and invite {_esc(request["email"])}.
        </p>
        """

    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">New demo request</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">Someone asked for a walkthrough of Plan To Travel.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    {meet_section}
    <p style="margin:26px 0 0 0;font:700 13px Arial,Helvetica,sans-serif;color:{_MUTED};text-transform:uppercase;letter-spacing:0.4px;">What they'll see on the call</p>
    {_feature_grid()}
    """
    return _wrap("New demo request", body)


def requester_confirmation_html(request: dict, preferred_label: str | None, meet_link: str | None) -> str:
    """To the person who requested the demo — sets expectations and, when
    the Meet link was already auto-generated, hands it to them immediately
    instead of making them wait for a human to send a calendar invite."""
    first_name = _esc(str(request["name"]).split()[0]) if request.get("name") else "there"

    if meet_link and preferred_label:
        middle = f"""
        <p style="margin:0 0 4px 0;">You're all set for <strong>{_esc(preferred_label)}</strong> &mdash; your Google Meet link is ready below, and you'll also get a separate calendar invite from Google.</p>
        {_meet_button(meet_link)}
        """
    elif preferred_label:
        middle = f"""
        <p style="margin:0 0 4px 0;">You asked for <strong>{_esc(preferred_label)}</strong> &mdash; we'll confirm shortly with a Google Meet calendar invite for that time.</p>
        """
    else:
        middle = """
        <p style="margin:0 0 4px 0;">Our team will reach out shortly to find a time that works for you.</p>
        """

    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Thanks, {first_name}! 🎉</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">We've got your demo request for Plan To Travel.</p>
    {middle}
    <p style="margin:26px 0 0 0;font:700 15px Arial,Helvetica,sans-serif;color:{_INK};">What is Plan To Travel?</p>
    <p style="margin:6px 0 0 0;color:{_INK};">
      Plan To Travel is an AI-powered platform that travel agencies embed directly on their own
      website and WhatsApp number. Instead of a static contact form, your customers chat with an
      AI assistant that searches real flights and hotels, builds a complete day-by-day itinerary,
      and hands qualified, ready-to-book leads straight to your team &mdash; all under your own
      agency's branding.
    </p>
    <p style="margin:18px 0 0 0;font:700 13px Arial,Helvetica,sans-serif;color:{_MUTED};text-transform:uppercase;letter-spacing:0.4px;">What's included</p>
    {_feature_grid()}
    <p style="margin:24px 0 0 0;">Talk soon,<br><strong>The Plan To Travel team</strong></p>
    """
    return _wrap("We've got your demo request", body)


_LEAD_SOURCE_LABELS = {
    "plan_download": "AI planner (PDF download)",
    "package_enquiry": "Package enquiry",
    "whatsapp": "WhatsApp",
    "flight_booking": "Flight booking request",
    "hotel_booking": "Hotel booking request",
}


def enquiry_confirmation_html(lead: dict, agency: dict, *, package_title: str) -> str:
    """To the traveler — confirms their package enquiry went through (see
    notifications.notify_enquiry_confirmation)."""
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Thanks, {_esc(lead['name'])}! 🎉</h1>
    <p style="margin:0 0 4px 0;color:{_INK};">We've got your enquiry about <strong>{_esc(package_title)}</strong>.</p>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(agency["name"])} will be in touch shortly &mdash; just reply to this email if you have any questions in the meantime.</p>
    """
    return _wrap(f"We've got your enquiry — {agency['name']}", body)


def booking_payment_confirmation_html(lead: dict, agency: dict, *, booking_reference: str | None, amount: str | None) -> str:
    """To the traveler — a payment receipt for a flight/hotel booking (see
    notifications.notify_booking_payment_confirmation)."""
    rows = []
    if amount:
        rows.append(_detail_row("Amount paid", _esc(amount)))
    if booking_reference:
        rows.append(_detail_row("Booking reference", _esc(booking_reference)))
    table = (
        f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:14px 0;">{"".join(rows)}</table>'
        if rows else ""
    )
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Payment received ✅</h1>
    <p style="margin:0 0 4px 0;color:{_INK};">Your booking with <strong>{_esc(agency["name"])}</strong> is confirmed.</p>
    {table}
    <p style="margin:18px 0 0 0;font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Questions about your booking? Just reply to this email.
    </p>
    """
    return _wrap(f"Payment received — {agency['name']}", body)


def proposal_sent_html(lead: dict, agency: dict, *, proposals: list[dict]) -> str:
    """To the traveler — a copy of the proposal(s) an agency sent over
    WhatsApp (see notifications.notify_proposal_sent)."""
    cards = ""
    for p in proposals:
        cards += f"""
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 12px 0;border:1px solid {_BORDER};border-radius:10px;">
          <tr>
            <td style="padding:14px 16px;">
              <div style="font:700 13px Arial,Helvetica,sans-serif;color:{_BRAND};text-transform:uppercase;letter-spacing:0.4px;">{_esc(p['label'])}</div>
              <div style="margin-top:2px;font:700 15px Arial,Helvetica,sans-serif;color:{_INK};">{_esc(p['title'])}</div>
              <div style="margin-top:4px;font:400 14px Arial,Helvetica,sans-serif;color:{_MUTED};">{_esc(p['currency'])} {p['total_price']:,.2f}</div>
              <div style="margin-top:10px;">
                <a href="{_esc(p['pdf_url'])}" target="_blank" style="display:inline-block;padding:9px 18px;font:700 13px Arial,Helvetica,sans-serif;color:#ffffff;background:{_BRAND};text-decoration:none;border-radius:8px;">
                  View proposal &rarr;
                </a>
              </div>
            </td>
          </tr>
        </table>
        """
    title = "Your trip proposal" if len(proposals) == 1 else "Your trip proposals"
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">{title}</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(agency["name"])} put together {"this option" if len(proposals) == 1 else "these options"} for you &mdash; just reply to this email if you have questions.</p>
    {cards}
    """
    return _wrap(f"{title} from {agency['name']}", body)


def itinerary_ready_html(lead: dict, agency: dict, *, pdf_url: str) -> str:
    """To the traveler — a durable link to their itinerary PDF (see
    notifications.notify_itinerary_ready)."""
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Your itinerary is ready</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(agency["name"])} planned this trip for you &mdash; here's a link to keep for your records.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px 0;">
      <tr>
        <td style="border-radius:10px;background:{_BRAND};" align="center">
          <a href="{_esc(pdf_url)}" target="_blank" style="display:inline-block;padding:11px 22px;font:700 13px Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:10px;">
            View your itinerary &rarr;
          </a>
        </td>
      </tr>
    </table>
    """
    return _wrap(f"Your itinerary from {agency['name']}", body)


def custom_proposal_shared_html(proposal: dict, agency: dict, *, share_url: str) -> str:
    """To the traveler — an agency-authored custom proposal (see
    notifications/routers/agency.py's send_custom_proposal_email),
    distinct from the AI-generated tier proposals' own email. Links to
    the public share page rather than attaching/linking a PDF directly,
    since that page also offers the PDF download alongside the live
    content."""
    price_line = ""
    if proposal.get("price") is not None:
        price_line = f'<p style="margin:0 0 18px 0;font:700 15px Arial,Helvetica,sans-serif;color:{_INK};">{_esc(proposal["currency"])} {float(proposal["price"]):,.2f}</p>'
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">{_esc(proposal["title"])}</h1>
    <p style="margin:0 0 10px 0;color:{_MUTED};">{_esc(agency["name"])} put together a trip proposal for you{f' — {_esc(proposal["destination"])}' if proposal.get("destination") else ""}.</p>
    {price_line}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px 0;">
      <tr>
        <td style="border-radius:10px;background:{_BRAND};" align="center">
          <a href="{_esc(share_url)}" target="_blank" style="display:inline-block;padding:11px 22px;font:700 13px Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:10px;">
            View your proposal &rarr;
          </a>
        </td>
      </tr>
    </table>
    """
    return _wrap(f"Your trip proposal from {agency['name']}", body)


def trip_plan_shared_html(plan: dict, agency: dict, *, share_url: str) -> str:
    """To the traveler — an agency-authored or AI-drafted trip plan (see
    routers/agency.py's send_trip_plan_email), mirroring
    custom_proposal_shared_html above."""
    price_line = ""
    if plan.get("total_price") is not None:
        price_line = f'<p style="margin:0 0 18px 0;font:700 15px Arial,Helvetica,sans-serif;color:{_INK};">{_esc(plan["currency"])} {float(plan["total_price"]):,.2f} estimated total</p>'
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">{_esc(plan["title"])}</h1>
    <p style="margin:0 0 10px 0;color:{_MUTED};">{_esc(agency["name"])} put together a trip plan for you{f' — {_esc(plan["destination"])}' if plan.get("destination") else ""}.</p>
    {price_line}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px 0;">
      <tr>
        <td style="border-radius:10px;background:{_BRAND};" align="center">
          <a href="{_esc(share_url)}" target="_blank" style="display:inline-block;padding:11px 22px;font:700 13px Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:10px;">
            View your trip plan &rarr;
          </a>
        </td>
      </tr>
    </table>
    """
    return _wrap(f"Your trip plan from {agency['name']}", body)


def trip_search_followup_html(trip_search: dict, agency: dict, *, continue_url: str) -> str:
    """To the traveler — a nudge about a trip they were planning (or
    finished planning) on the agency's own website widget, sent from the
    "Generated via website" tab's follow-up action (routers/agency.py's
    send_trip_search_followup). `continue_url` is the agency's own
    planner link (same `?agency=<public_key>` pattern as every other
    "continue planning" link) so the traveler picks the conversation back
    up — there's no PDF/share link for an in-progress search the way a
    finished trip plan or custom proposal has one."""
    destination = (trip_search.get("trip_request") or {}).get("destination")
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Still thinking about your trip{f' to {_esc(destination)}' if destination else ""}?</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(agency["name"])} noticed you were planning a trip and wanted to check in — pick up right where you left off, or ask us anything.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px 0;">
      <tr>
        <td style="border-radius:10px;background:{_BRAND};" align="center">
          <a href="{_esc(continue_url)}" target="_blank" style="display:inline-block;padding:11px 22px;font:700 13px Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:10px;">
            Continue planning &rarr;
          </a>
        </td>
      </tr>
    </table>
    """
    return _wrap(f"Still planning your trip? — {agency['name']}", body)


def new_lead_notification_html(lead: dict, agency: dict, *, dashboard_url: str | None) -> str:
    """To the agency itself (lead_notification_email, falling back to
    contact_email) — fired once per brand-new lead (see
    notifications.notify_new_lead) so an agency not actively watching
    WhatsApp or the dashboard still finds out right away."""
    rows = [_detail_row("Name", _esc(lead["name"]))]
    if lead.get("email"):
        rows.append(_detail_row("Email", f'<a href="mailto:{_esc(lead["email"])}" style="color:{_BRAND};">{_esc(lead["email"])}</a>'))
    if lead.get("phone"):
        rows.append(_detail_row("Phone", _esc(lead["phone"])))
    rows.append(_detail_row("Source", _esc(_LEAD_SOURCE_LABELS.get(lead.get("source"), lead.get("source") or "Unknown"))))
    if lead.get("notes"):
        rows.append(_detail_row("Details", _esc(lead["notes"]).replace("\n", "<br>")))

    dashboard_section = ""
    if dashboard_url:
        dashboard_section = f"""
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0 0;">
          <tr>
            <td style="border-radius:10px;background:{_BRAND};" align="center">
              <a href="{_esc(dashboard_url)}" target="_blank" style="display:inline-block;padding:11px 22px;font:700 13px Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:10px;">
                View in your dashboard &rarr;
              </a>
            </td>
          </tr>
        </table>
        """

    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">New lead for {_esc(agency["name"])} &#127881;</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">Someone just reached out through your Plan To Travel planner.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    {dashboard_section}
    <p style="margin:22px 0 0 0;font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">
      You're receiving this because lead email notifications are turned on in your dashboard's Settings page &mdash; you can turn them off or change where they're sent any time.
    </p>
    """
    return _wrap(f"New lead for {agency['name']}", body)


def price_alert_lead_html(alert: dict, agency: dict, *, what: str) -> str:
    """To the agency itself — a traveler asked to be notified if a trip
    gets cheaper; a prospect-interest signal worth a direct follow-up,
    same spirit as new_lead_notification_html but for a different capture
    point (see notifications.notify_price_alert_lead)."""
    rows = [
        _detail_row("Looking for", _esc(what)),
        _detail_row("Email", f'<a href="mailto:{_esc(alert["email"])}" style="color:{_BRAND};">{_esc(alert["email"])}</a>'),
    ]
    if alert.get("phone"):
        rows.append(_detail_row("Phone", _esc(alert["phone"])))
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">New price-alert lead for {_esc(agency["name"])}</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">A traveler on your planner asked to be notified if their trip gets cheaper &mdash; worth a direct follow-up.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    <p style="margin:22px 0 0 0;font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">
      You're receiving this because lead email notifications are turned on in your dashboard's Settings page &mdash; you can turn them off or change where they're sent any time.
    </p>
    """
    return _wrap(f"New price-alert lead for {agency['name']}", body)


def invoice_paid_html(invoice: dict, agency: dict) -> str:
    """To the agency — a receipt confirming their own plan/credit-pack
    payment went through (see notifications.notify_invoice_paid). Not a
    lead notification — always sent, never gated by notify_new_leads."""
    rows = [
        _detail_row("Invoice", f'#{invoice["id"]} &mdash; {_esc(invoice["description"])}'),
        _detail_row("Amount", _money(invoice["amount_cents"], invoice["currency"])),
    ]
    if invoice.get("plan_name"):
        rows.append(_detail_row("Plan", _esc(invoice["plan_name"])))
    if invoice.get("credits"):
        rows.append(_detail_row("Credits added", str(invoice["credits"])))
    if invoice.get("payment_gateway"):
        rows.append(_detail_row("Paid via", _esc(invoice["payment_gateway"].capitalize())))
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Payment received</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">Thanks &mdash; we've received your payment and your account has been updated.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    <p style="margin:18px 0 0 0;font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Questions about this? Just reply to this email.
    </p>
    """
    return _wrap("Payment received", body)


def refund_requested_admin_html(request: dict, agency: dict, *, large: bool = False) -> str:
    """To the platform team — a new refund request needs a decision.
    `large` (see notifications._LARGE_REFUND_THRESHOLD_CENTS) just adds a
    visible flag so these sort to the top of a crowded inbox."""
    rows = [
        _detail_row("Agency", _esc(agency["name"])),
        _detail_row("Invoice", f'#{request["invoice_id"]} &mdash; {_esc(request["invoice_description"])}'),
        _detail_row("Requested net refund", _money(request["net_refund_cents"], request["invoice_currency"])),
        _detail_row("Credits clawback", str(request["credits_clawback"])),
        _detail_row("Reason", _esc(request["reason"]).replace("\n", "<br>")),
    ]
    flag = (
        f'<p style="margin:0 0 14px 0;padding:8px 12px;background:#fff4e5;border-radius:8px;font:700 13px Arial,Helvetica,sans-serif;color:#92400e;">⚠️ Large refund — review promptly</p>'
        if large else ""
    )
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">New refund request</h1>
    <p style="margin:0 0 14px 0;color:{_MUTED};">{_esc(agency["name"])} is asking to refund invoice #{request["invoice_id"]}.</p>
    {flag}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    <p style="margin:18px 0 0 0;font:400 13px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Review and approve or reject it from Refunds in your Super Admin dashboard.
    </p>
    """
    return _wrap("New refund request", body)


def whatsapp_setup_requested_admin_html(request: dict) -> str:
    """To the platform team — an agency asked for its WhatsApp number to
    be connected (see notifications.notify_whatsapp_setup_requested)."""
    rows = [_detail_row("Agency", _esc(request["agency_name"]))]
    if request.get("note"):
        rows.append(_detail_row("Note", _esc(request["note"]).replace("\n", "<br>")))
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">WhatsApp setup requested</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(request["agency_name"])} asked to have their WhatsApp number connected.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    <p style="margin:18px 0 0 0;font:400 13px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Connect it from Agencies &rarr; this agency &rarr; WhatsApp in your Super Admin dashboard.
    </p>
    """
    return _wrap("WhatsApp setup requested", body)


def agency_signup_admin_html(agency: dict) -> str:
    """To the platform team — a brand-new agency self-registered and is
    awaiting approval (see notifications.notify_agency_signup)."""
    rows = [
        _detail_row("Agency", _esc(agency["name"])),
        _detail_row("Contact", f'<a href="mailto:{_esc(agency["contact_email"])}" style="color:{_BRAND};">{_esc(agency["contact_email"])}</a>'),
    ]
    if agency.get("contact_phone"):
        rows.append(_detail_row("Phone", _esc(agency["contact_phone"])))
    if agency.get("website"):
        rows.append(_detail_row("Website", _esc(agency["website"])))
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">New agency signup</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(agency["name"])} just signed up and is sitting in &ldquo;pending&rdquo; status, awaiting approval.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    <p style="margin:18px 0 0 0;font:400 13px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Review and approve it from Agencies in your Super Admin dashboard.
    </p>
    """
    return _wrap("New agency signup", body)


def package_submitted_admin_html(package: dict, agency: dict) -> str:
    """To the platform team — a package entered the 'pending' review queue
    (see notifications.notify_package_submitted)."""
    rows = [
        _detail_row("Agency", _esc(agency["name"])),
        _detail_row("Package", f'{_esc(package["title"])} &mdash; {_esc(package["destination"])}'),
    ]
    if package.get("duration_days"):
        rows.append(_detail_row("Duration", f'{package["duration_days"]} days'))
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">Package awaiting review</h1>
    <p style="margin:0 0 18px 0;color:{_MUTED};">{_esc(agency["name"])} submitted a package for review.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    <p style="margin:18px 0 0 0;font:400 13px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Review, approve, or reject it from Packages in your Super Admin dashboard.
    </p>
    """
    return _wrap("Package awaiting review", body)


def booking_fulfillment_failed_admin_html(order_request: dict, agency_name: str, *, error: str) -> str:
    """To the platform team — a traveler was charged but the real Duffel
    order failed to create (see
    notifications.notify_booking_fulfillment_failed) — the single most
    urgent email in the product."""
    rows = [
        _detail_row("Agency", _esc(agency_name)),
        _detail_row("Amount charged", _money(int(round(float(order_request["total_amount"]) * 100)), order_request["currency"])),
        _detail_row("Error", _esc(error)),
    ]
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:#b91c1c;">⚠️ Booking failed after payment</h1>
    <p style="margin:0 0 14px 0;color:{_INK};">A traveler's card was charged, but the real flight order could not be created. This needs manual follow-up right away — either retry the booking or refund the traveler.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
      {"".join(rows)}
    </table>
    """
    return _wrap("Booking failed after payment", body)


def refund_status_html(request: dict, agency: dict, *, status: str) -> str:
    """To the agency — one template for every status an agency actually
    needs to hear about (processing/refunded/rejected/failed); the copy
    branches on `status` since each means something different to them.
    'processing' and 'refunded' both get the full fee breakdown table
    (_refund_breakdown_table) plus the agency's own stated reason, so
    there's never any ambiguity about why the amount is less than what
    they originally paid, or when the rest actually lands."""
    why = _esc(request["reason"])
    copy = {
        "processing": (
            f"We're processing your refund for invoice #{request['invoice_id']}",
            f"You asked us to refund this invoice because: &ldquo;{why}&rdquo; &mdash; we've approved that request and "
            f"started the refund with our payment provider. Here's exactly how the amount was calculated:",
            f"This typically completes within a few business days on our end; your bank or card issuer may then take "
            f"an additional 5&ndash;10 business days to post the funds to your statement, which is standard for card "
            f"refunds and outside our control. {request['credits_clawback']} credits will be removed from your balance "
            f"once the refund is confirmed complete &mdash; not before.",
        ),
        "refunded": (
            f"Your refund for invoice #{request['invoice_id']} is complete",
            f"You asked us to refund this invoice because: &ldquo;{why}&rdquo; &mdash; our payment provider has now "
            f"confirmed the refund went through. Here's exactly how the amount was calculated:",
            f"This has been sent to your original payment method. Your bank or card issuer may take a few more "
            f"business days to post it to your statement. {request['credits_clawback']} credits have been removed "
            f"from your balance.",
        ),
    }
    if status in copy:
        title, intro, outro = copy[status]
        gateway_note = _gateway_confirmation_note(request) if status == "refunded" else ""
        body = f"""
        <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">{title}</h1>
        <p style="margin:0 0 4px 0;color:{_INK};">{intro}</p>
        {_refund_breakdown_table(request)}
        <p style="margin:12px 0 0 0;color:{_INK};">{outro}</p>
        {gateway_note}
        <p style="margin:18px 0 0 0;font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">
          Questions about this? Just reply to this email.
        </p>
        """
        return _wrap(title, body)

    terminal_copy = {
        "rejected": (
            f"Your refund request for invoice #{request['invoice_id']} was declined",
            _esc(request["review_note"]) if request.get("review_note") else "Our team reviewed your request and wasn't able to approve it this time.",
        ),
        "failed": (
            f"We couldn't process your refund for invoice #{request['invoice_id']}",
            "Your payment provider didn't complete this refund. Nothing has changed on your account "
            "&mdash; no credits were removed and your invoice is still marked paid. Our team will follow up shortly.",
        ),
        "cancelled": (
            f"Your refund request for invoice #{request['invoice_id']} was cancelled",
            "Our team has cancelled this refund request. Nothing has changed on your account "
            "&mdash; no credits were removed and your invoice is still marked paid. Contact us if you have questions.",
        ),
    }
    title, extra = terminal_copy[status]
    body = f"""
    <h1 style="margin:0 0 4px 0;font:700 19px Arial,Helvetica,sans-serif;color:{_INK};">{title}</h1>
    <p style="margin:0 0 18px 0;color:{_INK};">{extra}</p>
    <p style="margin:18px 0 0 0;font:400 12px Arial,Helvetica,sans-serif;color:{_MUTED};">
      Questions about this? Just reply to this email.
    </p>
    """
    return _wrap(title, body)
