"""HTML email templates (see notifications.py).

Layout rules, because mail clients are hostile: table-based, every style
inline (Outlook ignores most of <style>), with one small <style> block
only for the mobile padding/stacking tweaks that Gmail, Apple Mail and
most phone clients honour and Outlook harmlessly ignores. No external CSS
or web fonts: headings use Georgia, which every client has, to give the
premium serif feel without a network dependency.

Branding: platform emails (to agencies and the Plan To Travel team) use
the Plan To Travel header and footer. Emails a TRAVELER receives on an
agency's behalf (enquiry confirmation, proposals, receipts, follow-ups)
pass `agency=` to `_wrap`, which swaps in that agency's name, logo and
contact details and relegates ours to a small "Powered by" line.

Logo: email clients block SVG and the app's real logo is an inline SVG
using CSS variables, so by default the mark is a brand-coloured badge
built from table cells. Set EMAIL_LOGO_URL to a hosted PNG (recommended
once the production domain exists) and it replaces the badge everywhere.
"""
import html as _html

from app.config import settings

_BRAND = "#d6136c"
_BRAND_DARK = "#b00e58"
_ACCENT = "#ff8a3d"
_INK = "#1a1523"
_MUTED = "#6b7280"
_SOFT = "#9ca3af"
_BORDER = "#ece8ef"
_BG = "#f4f1f6"
_TINT = "#fdf2f7"  # brand-tinted panel background
_SANS = "Arial,Helvetica,sans-serif"
_SERIF = "Georgia,'Times New Roman',serif"

_TONES = {
    "info": (_TINT, _BRAND, _INK),
    "success": ("#ecfdf5", "#059669", "#065f46"),
    "warn": ("#fff7ed", "#ea580c", "#9a3412"),
    "danger": ("#fef2f2", "#dc2626", "#991b1b"),
}


def _esc(value: object) -> str:
    return _html.escape(str(value)) if value is not None else ""


def _money(cents: int, currency: str) -> str:
    return f"{currency.upper()} {cents / 100:,.2f}"


def _base_url() -> str:
    return settings.frontend_base_url.rstrip("/")


# --- building blocks ------------------------------------------------------------

def _logo_badge(name_initials: str = "", *, size: int = 44, image_url: str | None = None) -> str:
    """Square mark: a hosted image if one is configured, else a white tile
    with the brand-coloured glyph/initials (renders identically everywhere)."""
    if image_url:
        return (
            f'<img src="{_esc(image_url)}" width="{size}" height="{size}" alt="" '
            f'style="display:block;width:{size}px;height:{size}px;border-radius:12px;border:0;background:#ffffff;object-fit:contain;">'
        )
    glyph = _esc(name_initials) if name_initials else "&#9992;&#xFE0E;"
    return (
        f'<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td width="{size}" height="{size}" align="center" valign="middle" bgcolor="#ffffff" '
        f'style="width:{size}px;height:{size}px;border-radius:12px;background:#ffffff;font:700 {int(size * 0.42)}px {_SANS};color:{_BRAND};text-align:center;">'
        f'{glyph}</td></tr></table>'
    )


def _initials(name: str) -> str:
    return "".join(p[0].upper() for p in name.split()[:2] if p)


def _header(agency: dict | None, tag: str) -> str:
    """Gradient brand band. Platform emails show our wordmark; traveler-
    facing ones show the agency's own name and logo."""
    if agency:
        name = agency["name"]
        mark = _logo_badge(_initials(name), image_url=agency.get("logo_url"))
        wordmark = f'<div style="font:700 21px {_SERIF};color:#ffffff;letter-spacing:-0.2px;">{_esc(name)}</div>'
        sub = "Your trip, planned with care"
    else:
        mark = _logo_badge(image_url=settings.email_logo_url or None)
        wordmark = (
            f'<div style="font:700 21px {_SERIF};color:#ffffff;letter-spacing:-0.2px;">Plan To <span style="font-style:italic;font-weight:400;">Travel</span></div>'
        )
        sub = "AI travel platform"
    tag_cell = (
        f'<td align="right" valign="middle" class="hide-sm"><span style="display:inline-block;padding:5px 12px;border-radius:999px;'
        f'background:rgba(255,255,255,0.18);font:700 10px {_SANS};letter-spacing:1.2px;text-transform:uppercase;color:#ffffff;">{_esc(tag)}</span></td>'
        if tag else ""
    )
    return f"""
    <tr>
      <td class="px" bgcolor="{_BRAND}" style="padding:26px 36px;background:{_BRAND};background-image:linear-gradient(120deg,{_BRAND} 0%,#e0457b 55%,{_ACCENT} 100%);">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td valign="middle" width="56">{mark}</td>
            <td valign="middle" style="padding-left:14px;">
              {wordmark}
              <div style="font:400 12px {_SANS};color:#ffe3ef;margin-top:3px;">{sub}</div>
            </td>
            {tag_cell}
          </tr>
        </table>
      </td>
    </tr>
    """


def _hero(eyebrow: str, headline: str, lead: str = "") -> str:
    """Title block at the top of every body: small caps label, serif
    headline, one-paragraph lead. `headline`/`lead` are HTML (callers escape)."""
    lead_html = f'<p style="margin:12px 0 0 0;font:400 15px/1.65 {_SANS};color:{_MUTED};">{lead}</p>' if lead else ""
    return f"""
    <div style="font:700 11px {_SANS};letter-spacing:1.6px;text-transform:uppercase;color:{_BRAND};">{_esc(eyebrow)}</div>
    <h1 style="margin:8px 0 0 0;font:400 28px/1.25 {_SERIF};color:{_INK};letter-spacing:-0.3px;">{headline}</h1>
    {lead_html}
    <div style="height:1px;line-height:1px;background:{_BORDER};margin:22px 0 22px 0;font-size:0;">&nbsp;</div>
    """


def _p(text: str, *, muted: bool = False, small: bool = False) -> str:
    size = "13px" if small else "15px"
    color = _MUTED if muted else _INK
    return f'<p style="margin:0 0 14px 0;font:400 {size}/1.65 {_SANS};color:{color};">{text}</p>'


def _button(label: str, url: str, *, variant: str = "primary") -> str:
    """Bulletproof button: the colour sits on the <td> (so it survives
    clients that strip link backgrounds) and the link carries the padding."""
    if variant == "secondary":
        bg, fg, border = "#ffffff", _BRAND, f"2px solid {_BRAND}"
    else:
        bg, fg, border = _BRAND, "#ffffff", f"2px solid {_BRAND}"
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 12px 6px 0;display:inline-table;">
      <tr>
        <td bgcolor="{bg}" style="border-radius:12px;background:{bg};border:{border};" align="center">
          <a href="{_esc(url)}" target="_blank" style="display:inline-block;padding:13px 26px;font:700 14px {_SANS};color:{fg};text-decoration:none;border-radius:10px;">{label} &rarr;</a>
        </td>
      </tr>
    </table>
    """


def _buttons(*items: str) -> str:
    return f'<div style="margin:20px 0 6px 0;">{"".join(items)}</div>'


def _detail_row(label: str, value: str) -> str:
    return f"""
    <tr>
      <td class="stack" style="padding:9px 0;border-bottom:1px solid {_BORDER};font:700 12px {_SANS};letter-spacing:0.4px;text-transform:uppercase;color:{_SOFT};width:132px;vertical-align:top;">{_esc(label)}</td>
      <td class="stack" style="padding:9px 0;border-bottom:1px solid {_BORDER};font:400 14px/1.55 {_SANS};color:{_INK};vertical-align:top;">{value}</td>
    </tr>
    """


def _card(rows: list[str]) -> str:
    """A bordered details panel from `_detail_row` strings."""
    if rows:  # no divider under the final row
        rows = [*rows[:-1], rows[-1].replace(f"border-bottom:1px solid {_BORDER};", "border-bottom:0;")]
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:6px 0 16px 0;background:#ffffff;border:1px solid {_BORDER};border-left:4px solid {_BRAND};border-radius:12px;">
      <tr><td style="padding:6px 20px 6px 20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">{"".join(rows)}</table>
      </td></tr>
    </table>
    """


def _kpi(label: str, value: str, sub: str = "") -> str:
    """One big figure (an amount paid, a total) — the thing a receipt is about."""
    sub_html = f'<div style="font:400 12px {_SANS};color:{_MUTED};margin-top:4px;">{sub}</div>' if sub else ""
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:6px 0 16px 0;background:{_TINT};border-radius:14px;">
      <tr><td align="center" style="padding:22px 16px;">
        <div style="font:700 11px {_SANS};letter-spacing:1.4px;text-transform:uppercase;color:{_BRAND};">{_esc(label)}</div>
        <div style="font:400 34px/1.2 {_SERIF};color:{_INK};margin-top:6px;">{value}</div>
        {sub_html}
      </td></tr>
    </table>
    """


def _callout(html: str, tone: str = "info") -> str:
    bg, bar, fg = _TONES[tone]
    return f"""
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:6px 0 16px 0;background:{bg};border-left:4px solid {bar};border-radius:10px;">
      <tr><td style="padding:14px 18px;font:400 14px/1.6 {_SANS};color:{fg};">{html}</td></tr>
    </table>
    """


def _steps(title: str, items: list[tuple[str, str]]) -> str:
    """Numbered "what happens next" list."""
    rows = []
    for i, (head, desc) in enumerate(items, start=1):
        rows.append(f"""
        <tr>
          <td valign="top" width="40" style="padding:8px 0;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td width="28" height="28" align="center" bgcolor="{_BRAND}" style="width:28px;height:28px;border-radius:14px;background:{_BRAND};font:700 13px {_SANS};color:#ffffff;">{i}</td>
            </tr></table>
          </td>
          <td valign="top" style="padding:8px 0;">
            <div style="font:700 14px {_SANS};color:{_INK};">{head}</div>
            <div style="font:400 13px/1.55 {_SANS};color:{_MUTED};margin-top:2px;">{desc}</div>
          </td>
        </tr>""")
    return f"""
    <div style="margin:22px 0 4px 0;font:700 11px {_SANS};letter-spacing:1.4px;text-transform:uppercase;color:{_SOFT};">{_esc(title)}</div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">{"".join(rows)}</table>
    """


def _signoff(name: str) -> str:
    return f'<p style="margin:26px 0 0 0;font:400 14px/1.6 {_SANS};color:{_INK};">Warm regards,<br><strong>{_esc(name)}</strong></p>'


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
        <td width="50%" valign="top" class="stack" style="padding:0 8px 12px 0;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:{_BG};border-radius:12px;">
            <tr>
              <td style="padding:14px 16px;">
                <div style="font:400 20px {_SANS};line-height:1;">{icon}</div>
                <div style="font:700 13px {_SANS};color:{_INK};margin-top:8px;">{title}</div>
                <div style="font:400 12px/1.5 {_SANS};color:{_MUTED};margin-top:4px;">{desc}</div>
              </td>
            </tr>
          </table>
        </td>
        """)
    # Two cards per row — plain <table> markup (no flex/grid, which
    # Outlook's Word rendering engine ignores).
    rows = "".join(f"<tr>{cards[i]}{cards[i + 1]}</tr>" for i in range(0, len(cards), 2))
    return f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:10px;">{rows}</table>'


# --- footer + shell -------------------------------------------------------------

def _footer(agency: dict | None, reason: str) -> str:
    base = _base_url()
    link = f"font:400 12px {_SANS};color:{_MUTED};text-decoration:none;"
    if agency:
        contact = []
        if agency.get("contact_email"):
            contact.append(f'<a href="mailto:{_esc(agency["contact_email"])}" style="color:{_BRAND};text-decoration:none;">{_esc(agency["contact_email"])}</a>')
        if agency.get("contact_phone"):
            contact.append(_esc(agency["contact_phone"]))
        if agency.get("website"):
            site = str(agency["website"])
            contact.append(f'<a href="{_esc(site)}" style="color:{_BRAND};text-decoration:none;">{_esc(site.replace("https://", "").replace("http://", "").rstrip("/"))}</a>')
        contact_html = (
            f'<div style="font:400 13px/1.8 {_SANS};color:{_MUTED};margin-top:6px;">{" &nbsp;&middot;&nbsp; ".join(contact)}</div>' if contact else ""
        )
        return f"""
        <tr>
          <td class="px" style="padding:28px 36px 12px 36px;border-top:1px solid {_BORDER};background:#faf8fb;">
            <div style="font:700 15px {_SERIF};color:{_INK};">{_esc(agency["name"])}</div>
            {contact_html}
            <div style="font:400 12px/1.6 {_SANS};color:{_SOFT};margin-top:14px;">{_esc(reason)}</div>
          </td>
        </tr>
        <tr>
          <td class="px" style="padding:12px 36px 26px 36px;background:#faf8fb;">
            <div style="font:400 11px {_SANS};color:{_SOFT};">Powered by <a href="{base}/for-agencies" style="color:{_MUTED};text-decoration:none;font-weight:700;">Plan To Travel</a></div>
          </td>
        </tr>
        """

    support = settings.email_support_email or settings.smtp_from_email
    support_html = (
        f'<a href="mailto:{_esc(support)}" style="color:{_BRAND};text-decoration:none;">{_esc(support)}</a>' if support else ""
    )
    return f"""
    <tr>
      <td class="px" style="padding:28px 36px 8px 36px;border-top:1px solid {_BORDER};background:#faf8fb;">
        <div style="font:700 15px {_SERIF};color:{_INK};">Plan To <span style="font-style:italic;font-weight:400;color:{_BRAND};">Travel</span></div>
        <div style="font:400 12px/1.6 {_SANS};color:{_MUTED};margin-top:4px;">The AI travel platform for travellers and agencies.</div>
        <div style="margin-top:14px;font:400 12px {_SANS};">
          <a href="{base}" style="{link}">Home</a> &nbsp;&middot;&nbsp;
          <a href="{base}/for-agencies" style="{link}">For agencies</a> &nbsp;&middot;&nbsp;
          <a href="{base}/privacy" style="{link}">Privacy</a> &nbsp;&middot;&nbsp;
          <a href="{base}/refund-policy" style="{link}">Refund policy</a>
        </div>
        {f'<div style="font:400 12px {_SANS};color:{_MUTED};margin-top:10px;">Need help? {support_html}</div>' if support_html else ""}
      </td>
    </tr>
    <tr>
      <td class="px" style="padding:10px 36px 26px 36px;background:#faf8fb;">
        <div style="font:400 11px/1.6 {_SANS};color:{_SOFT};">{_esc(reason)}</div>
        <div style="font:400 11px/1.6 {_SANS};color:{_SOFT};margin-top:6px;">{_esc(settings.email_company_address)}</div>
      </td>
    </tr>
    """


_RESPONSIVE_CSS = """
@media only screen and (max-width:620px){
  .px{padding-left:20px !important;padding-right:20px !important;}
  .stack{display:block !important;width:100% !important;box-sizing:border-box;}
  .hide-sm{display:none !important;}
}
"""


def _wrap(
    title: str,
    body_html: str,
    *,
    agency: dict | None = None,
    preheader: str = "",
    tag: str = "",
    reason: str = "You're receiving this email because of activity on your Plan To Travel account.",
) -> str:
    """The full email document. `agency` switches to traveler-facing
    branding (that agency's header/footer); `preheader` is the grey
    preview line shown next to the subject in inboxes."""
    pre = (
        f'<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px;">{_esc(preheader)}'
        + "&zwnj;&nbsp;" * 30 + "</div>"
        if preheader else ""
    )
    return f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="color-scheme" content="light only">
    <meta name="supported-color-schemes" content="light only">
    <title>{_esc(title)}</title>
    <style>{_RESPONSIVE_CSS}</style>
  </head>
  <body style="margin:0;padding:0;background:{_BG};-webkit-text-size-adjust:100%;">
    {pre}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{_BG};padding:28px 12px;">
      <tr>
        <td align="center">
          <!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid {_BORDER};box-shadow:0 6px 24px rgba(26,21,35,0.06);">
            {_header(agency, tag)}
            <tr>
              <td class="px" style="padding:34px 36px 30px 36px;font:400 15px/1.65 {_SANS};color:{_INK};word-wrap:break-word;overflow-wrap:break-word;">
                {body_html}
              </td>
            </tr>
            {_footer(agency, reason)}
          </table>
          <!--[if mso]></td></tr></table><![endif]-->
        </td>
      </tr>
    </table>
  </body>
</html>"""


# --- shared helpers used by several templates -----------------------------------

def _meet_button(meet_link: str) -> str:
    return (
        _buttons(_button("Join on Google Meet", meet_link))
        + f'<div style="font:400 12px {_SANS};color:{_MUTED};word-break:break-all;">Or paste this link in your browser:<br>'
        f'<a href="{_esc(meet_link)}" style="color:{_BRAND};">{_esc(meet_link)}</a></div>'
    )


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

    def row(label: str, amount: str, bold: bool = False) -> str:
        top = f"border-top:2px solid {_INK};padding-top:12px;" if bold else f"border-bottom:1px solid {_BORDER};"
        weight = "700" if bold else "400"
        size = "16px" if bold else "13px"
        color = _INK if bold else _MUTED
        return f"""
      <tr>
        <td style="padding:9px 0;{top}font:{weight} {size} {_SANS};color:{color};">{label}</td>
        <td align="right" style="padding:9px 0;{top}font:{weight} {size} {_SANS};color:{_INK};white-space:nowrap;">{amount}</td>
      </tr>"""

    tax_note = (
        f'<p style="margin:2px 0 0 0;text-align:right;font:400 11px {_SANS};color:{_MUTED};">'
        f"(includes {_money(tax_in_net, currency)} tax &mdash; not an extra deduction, just part of the amount above)</p>"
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
    <p style="margin:6px 0 12px 0;font:400 11px/1.6 {_SANS};color:{_MUTED};">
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
    return _callout(
        f"For full transparency: our payment provider has confirmed it retained {_money(fee_cents, currency)} of its own "
        f"processing fee on this specific refund{ref_line}. This is shown for your records only &mdash; it doesn't change "
        f"the amount above, which was already calculated and sent.",
        "info",
    )


def _mailto(email: str) -> str:
    return f'<a href="mailto:{_esc(email)}" style="color:{_BRAND};text-decoration:none;">{_esc(email)}</a>'


def _wa_link(phone: str) -> str | None:
    digits = "".join(ch for ch in str(phone) if ch.isdigit())
    return f"https://wa.me/{digits}" if len(digits) >= 8 else None


def _reply_note(agency: dict | None = None) -> str:
    who = _esc(agency["name"]) if agency else "our team"
    return _p(f"Questions? Just reply to this email and {who} will get back to you.", muted=True, small=True)


_TRAVELER_REASON = "You're receiving this email because you made a request through this travel agency's trip planner."
_AGENCY_REASON = "You're receiving this email because you have an agency account on Plan To Travel."
_TEAM_REASON = "You're receiving this internal notification as a Plan To Travel administrator."


# --- demo requests --------------------------------------------------------------

def admin_notification_html(request: dict, preferred_label: str | None, meet_link: str | None, event_link: str | None) -> str:
    """To the platform team (settings.resolved_demo_notify_email) — the
    full lead details plus, when Google Calendar automation is configured,
    the ready-made Meet link (no manual calendar click needed)."""
    rows = [
        _detail_row("Name", _esc(request["name"])),
        _detail_row("Email", _mailto(request["email"])),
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
        rows.append(_detail_row("Notes", _esc(request["notes"]).replace("\n", "<br>")))

    meet_section = ""
    if meet_link:
        meet_section = _callout(
            f"A Google Calendar event was created automatically and {_esc(request['name'])} has already been invited.", "success"
        ) + _meet_button(meet_link)
        if event_link:
            meet_section += f'<div style="margin-top:8px;"><a href="{_esc(event_link)}" style="font:400 12px {_SANS};color:{_MUTED};">View event in Google Calendar &rarr;</a></div>'
    elif preferred_label:
        meet_section = _callout(
            f"Google Calendar automation isn't configured yet, so no Meet link was generated automatically &mdash; "
            f"create the call manually for {_esc(preferred_label)} and invite {_esc(request['email'])}.",
            "warn",
        )

    body = (
        _hero("Demo request", "New demo request", "Someone asked for a walkthrough of Plan To Travel.")
        + _card(rows)
        + meet_section
        + f'<div style="margin:26px 0 0 0;font:700 11px {_SANS};letter-spacing:1.4px;text-transform:uppercase;color:{_SOFT};">What they\'ll see on the call</div>'
        + _feature_grid()
    )
    return _wrap("New demo request", body, tag="Internal", preheader=f"{request['name']} requested a Plan To Travel demo", reason=_TEAM_REASON)


def requester_confirmation_html(request: dict, preferred_label: str | None, meet_link: str | None) -> str:
    """To the person who requested the demo — sets expectations and, when
    the Meet link was already auto-generated, hands it to them immediately
    instead of making them wait for a human to send a calendar invite."""
    first_name = _esc(str(request["name"]).split()[0]) if request.get("name") else "there"

    if meet_link and preferred_label:
        middle = (
            _callout(f"You're booked for <strong>{_esc(preferred_label)}</strong>. Your Google Meet link is below, and Google will also send a calendar invite.", "success")
            + _meet_button(meet_link)
        )
    elif preferred_label:
        middle = _callout(
            f"You asked for <strong>{_esc(preferred_label)}</strong> &mdash; we'll confirm shortly with a Google Meet calendar invite for that time.", "info"
        )
    else:
        middle = _callout("Our team will reach out shortly to find a time that works for you.", "info")

    body = (
        _hero("Demo request received", f"Thanks, {first_name}!", "We've got your demo request for Plan To Travel.")
        + middle
        + _steps("What happens next", [
            ("We confirm your time", "You'll get a calendar invite with the video link."),
            ("A 30-minute walkthrough", "We show the planner, WhatsApp automation and the agency dashboard on your own use case."),
            ("Try it with your brand", "Set up your agency, embed the planner and start with free trial credits."),
        ])
        + f'<p style="margin:26px 0 6px 0;font:700 15px {_SANS};color:{_INK};">What is Plan To Travel?</p>'
        + _p(
            "An AI-powered platform that travel agencies embed on their own website and WhatsApp number. Instead of a static contact form, "
            "your customers chat with an assistant that searches real flights and hotels, builds a complete day-by-day itinerary, "
            "and hands qualified, ready-to-book leads straight to your team &mdash; all under your own branding."
        )
        + _feature_grid()
        + _signoff("The Plan To Travel team")
    )
    return _wrap(
        "We've got your demo request", body, tag="Demo", preheader="Your demo request is in — here's what happens next.",
        reason="You're receiving this email because you requested a Plan To Travel demo.",
    )


_LEAD_SOURCE_LABELS = {
    "plan_download": "AI planner (PDF download)",
    "package_enquiry": "Package enquiry",
    "whatsapp": "WhatsApp",
    "flight_booking": "Flight booking request",
    "hotel_booking": "Hotel booking request",
}


# --- traveler-facing (sent on an agency's behalf) -------------------------------

def enquiry_confirmation_html(lead: dict, agency: dict, *, package_title: str) -> str:
    """To the traveler — confirms their package enquiry went through (see
    notifications.notify_enquiry_confirmation)."""
    name = _esc(str(lead.get("name") or "there").split()[0])
    body = (
        _hero("Enquiry received", f"Thanks, {name}!", f"We've got your enquiry about <strong>{_esc(package_title)}</strong>.")
        + _card([_detail_row("Package", _esc(package_title)), _detail_row("Handled by", _esc(agency["name"]))])
        + _steps("What happens next", [
            ("We review your request", f"{_esc(agency['name'])} checks availability and prices for your dates."),
            ("A travel specialist gets in touch", "Usually by email, phone or WhatsApp, with options tailored to you."),
            ("You decide", "No obligation — ask for changes until it's exactly right."),
        ])
        + _reply_note(agency)
    )
    return _wrap(
        f"We've got your enquiry — {agency['name']}", body, agency=agency, tag="Enquiry",
        preheader=f"{agency['name']} has your enquiry about {package_title}.", reason=_TRAVELER_REASON,
    )


def booking_payment_confirmation_html(lead: dict, agency: dict, *, booking_reference: str | None, amount: str | None, outcome: str = "booked",
                                      platform_ref: str | None = None, invoice_number: str | None = None, manage_url: str | None = None,
                                      invoice_url: str | None = None) -> str:
    """To the traveler — a payment receipt for a flight/hotel booking (see
    notifications.notify_booking_payment_confirmation). The wording follows what really happened: this email used to say
    "your booking is confirmed" the moment the payment cleared, even when the airline ticket could not be issued."""
    rows = []
    if booking_reference:
        rows.append(_detail_row("Booking reference", f'<strong style="letter-spacing:1px;">{_esc(booking_reference)}</strong>'))
    if platform_ref:
        rows.append(_detail_row("Order number", _esc(platform_ref)))
    if invoice_number:
        rows.append(_detail_row("Invoice", _esc(invoice_number)))
    rows.append(_detail_row("Booked with", _esc(agency["name"])))
    name = _esc(str(lead.get("name") or "").split()[0]) if lead.get("name") else ""
    thanks = f"{('Thank you, ' + name + '. ') if name else ''}"
    lead_text, callout, kind = {
        "booked": (f"{thanks}Your booking with <strong>{_esc(agency['name'])}</strong> is confirmed.",
                   "Keep your booking reference handy &mdash; you'll need it for check-in, changes or any questions about your trip.", "info"),
        "failed": (f"{thanks}We've received your payment to <strong>{_esc(agency['name'])}</strong>, but we could not issue your flight ticket automatically because the airline's fare changed.",
                   "This is not a confirmed booking yet. An agent will contact you to rebook at the current fare or refund you in full. You do not need to pay again.", "warn"),
        "awaiting_agent": (f"{thanks}We've received your payment to <strong>{_esc(agency['name'])}</strong>.",
                           "Your booking is not confirmed yet: an agent will contact you shortly to confirm it. If a separate payment is needed we will send you a secure payment link.", "info"),
    }[outcome]
    body = (
        _hero("Payment receipt", "Payment received", lead_text)
        + (_kpi("Amount paid", _esc(amount)) if amount else "")
        + _card(rows)
        + _callout(callout, kind)
        + (_buttons(_button("Manage my booking", manage_url), *([_button("Invoice and refunds", invoice_url, variant="secondary")] if invoice_url else [])) if manage_url else "")
        + (_p("To view, change or cancel your booking, open <strong>Manage my booking</strong> and enter your booking reference and this email address. "
              "We will send you a one-time code &mdash; no account or password needed.", muted=True, small=True) if manage_url else "")
        + _reply_note(agency)
    )
    return _wrap(
        f"Payment received — {agency['name']}", body, agency=agency, tag="Receipt",
        preheader=f"Payment confirmed{(' — ref ' + booking_reference) if booking_reference else ''}.", reason=_TRAVELER_REASON,
    )


def proposal_sent_html(lead: dict, agency: dict, *, proposals: list[dict]) -> str:
    """To the traveler — a copy of the proposal(s) an agency sent over
    WhatsApp (see notifications.notify_proposal_sent)."""
    cards = ""
    for p in proposals:
        cards += f"""
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 14px 0;border:1px solid {_BORDER};border-radius:14px;">
          <tr>
            <td style="padding:18px 20px;">
              <div style="font:700 11px {_SANS};letter-spacing:1.4px;text-transform:uppercase;color:{_BRAND};">{_esc(p['label'])}</div>
              <div style="margin-top:4px;font:400 20px/1.3 {_SERIF};color:{_INK};">{_esc(p['title'])}</div>
              <div style="margin-top:6px;font:700 16px {_SANS};color:{_INK};">{_esc(p['currency'])} {p['total_price']:,.2f}</div>
              {_buttons(_button("View proposal", p["pdf_url"]))}
            </td>
          </tr>
        </table>
        """
    many = len(proposals) != 1
    title = "Your trip proposals" if many else "Your trip proposal"
    body = (
        _hero("Trip proposal", title, f"{_esc(agency['name'])} put together {'these options' if many else 'this option'} for you.")
        + cards
        + _reply_note(agency)
    )
    return _wrap(
        f"{title} from {agency['name']}", body, agency=agency, tag="Proposal",
        preheader=f"{agency['name']} sent you {'trip options' if many else 'a trip option'} to review.", reason=_TRAVELER_REASON,
    )


def itinerary_ready_html(lead: dict, agency: dict, *, pdf_url: str) -> str:
    """To the traveler — a durable link to their itinerary PDF (see
    notifications.notify_itinerary_ready)."""
    body = (
        _hero("Your itinerary", "Your itinerary is ready", f"{_esc(agency['name'])} planned this trip for you &mdash; keep this link for your records.")
        + _buttons(_button("View your itinerary", pdf_url))
        + _callout("Tip: save the PDF to your phone so you can open it offline while travelling.", "info")
        + _reply_note(agency)
    )
    return _wrap(
        f"Your itinerary from {agency['name']}", body, agency=agency, tag="Itinerary",
        preheader="Your day-by-day itinerary is ready to view.", reason=_TRAVELER_REASON,
    )


def plan_email_html(name: str, agency: dict, *, destination: str, dates: str, travellers: str, pdf_url: str | None) -> str:
    """To the traveller who pressed "Email plan": their itinerary, attached as a PDF, with the trip in one glance and a link as a backup
    (see notifications.send_plan_email)."""
    facts = "".join(
        _detail_row(label, _esc(value))
        for label, value in (("Destination", destination), ("Dates", dates), ("Travellers", travellers))
        if value
    )
    table = f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px 0;">{facts}</table>' if facts else ""
    link = _buttons(_button("Open your itinerary online", pdf_url)) if pdf_url else ""
    body = (
        _hero("Your trip plan", f"Your plan for {_esc(destination)}" if destination else "Your trip plan",
              f"Hi {_esc(name)}, your itinerary from {_esc(agency['name'])} is attached to this email as a PDF.")
        + table
        + link
        + _callout("Save the PDF to your phone so you can open it offline while you travel. Prices are indicative until the trip is booked.", "info")
        + _reply_note(agency)
    )
    return _wrap(
        f"Your trip plan from {agency['name']}", body, agency=agency, tag="Itinerary",
        preheader="Your itinerary is attached as a PDF.", reason=_TRAVELER_REASON,
    )


def booking_code_html(code: str, minutes: int, booking: dict) -> str:
    """To the customer: the one-time code that proves they own the booking e-mail (see customer_portal.send_code)."""
    body = (
        _hero("Manage my booking", "Your verification code", f"Use this code to manage booking {_esc(booking['public_ref'])}. It works once and expires in {minutes} minutes.")
        + f'<div style="margin:6px 0 22px 0;font:700 34px/1.1 {_SANS};letter-spacing:10px;color:{_BRAND};">{_esc(code)}</div>'
        + _callout("<strong>Did not ask for this?</strong> You can ignore this email. Nobody can manage your booking without this code.", "info")
    )
    return _wrap("Your booking verification code", body, tag="Security", preheader=f"Your code is {code}", reason=_TRAVELER_REASON)


def custom_proposal_shared_html(proposal: dict, agency: dict, *, share_url: str) -> str:
    """To the traveler — an agency-authored custom proposal (see
    notifications/routers/agency.py's send_custom_proposal_email),
    distinct from the AI-generated tier proposals' own email. Links to
    the public share page rather than attaching/linking a PDF directly,
    since that page also offers the PDF download alongside the live
    content."""
    dest = f" &mdash; {_esc(proposal['destination'])}" if proposal.get("destination") else ""
    price = _kpi("Proposal total", f"{_esc(proposal['currency'])} {float(proposal['price']):,.2f}") if proposal.get("price") is not None else ""
    body = (
        _hero("Trip proposal", _esc(proposal["title"]), f"{_esc(agency['name'])} put together a trip proposal for you{dest}.")
        + price
        + _buttons(_button("View your proposal", share_url))
        + _reply_note(agency)
    )
    return _wrap(
        f"Your trip proposal from {agency['name']}", body, agency=agency, tag="Proposal",
        preheader=f"{agency['name']} sent you a proposal: {proposal['title']}", reason=_TRAVELER_REASON,
    )


def trip_plan_shared_html(plan: dict, agency: dict, *, share_url: str) -> str:
    """To the traveler — an agency-authored or AI-drafted trip plan (see
    routers/agency.py's send_trip_plan_email), mirroring
    custom_proposal_shared_html above."""
    dest = f" &mdash; {_esc(plan['destination'])}" if plan.get("destination") else ""
    price = (
        _kpi("Estimated total", f"{_esc(plan['currency'])} {float(plan['total_price']):,.2f}") if plan.get("total_price") is not None else ""
    )
    body = (
        _hero("Trip plan", _esc(plan["title"]), f"{_esc(agency['name'])} put together a trip plan for you{dest}.")
        + price
        + _buttons(_button("View your trip plan", share_url))
        + _reply_note(agency)
    )
    return _wrap(
        f"Your trip plan from {agency['name']}", body, agency=agency, tag="Trip plan",
        preheader=f"{agency['name']} sent you a trip plan: {plan['title']}", reason=_TRAVELER_REASON,
    )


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
    headline = f"Still thinking about {_esc(destination)}?" if destination else "Still planning your trip?"
    body = (
        _hero("Pick up where you left off", headline, f"{_esc(agency['name'])} noticed you were planning a trip &mdash; your plan is saved, so you can continue in a click.")
        + _buttons(_button("Continue planning", continue_url))
        + _reply_note(agency)
    )
    return _wrap(
        f"Still planning your trip? — {agency['name']}", body, agency=agency, tag="Your trip",
        preheader="Your trip plan is saved — continue anytime.", reason=_TRAVELER_REASON,
    )


# --- agency-facing (platform -> agency) -----------------------------------------

def new_lead_notification_html(lead: dict, agency: dict, *, dashboard_url: str | None) -> str:
    """To the agency itself (lead_notification_email, falling back to
    contact_email) — fired once per brand-new lead (see
    notifications.notify_new_lead) so an agency not actively watching
    WhatsApp or the dashboard still finds out right away."""
    rows = [_detail_row("Name", _esc(lead["name"]))]
    if lead.get("email"):
        rows.append(_detail_row("Email", _mailto(lead["email"])))
    if lead.get("phone"):
        rows.append(_detail_row("Phone", _esc(lead["phone"])))
    rows.append(_detail_row("Source", _esc(_LEAD_SOURCE_LABELS.get(lead.get("source"), lead.get("source") or "Unknown"))))
    if lead.get("notes"):
        rows.append(_detail_row("Details", _esc(lead["notes"]).replace("\n", "<br>")))

    actions = []
    if dashboard_url:
        actions.append(_button("Open in dashboard", dashboard_url))
    if lead.get("email"):
        actions.append(_button("Reply by email", f"mailto:{lead['email']}", variant="secondary"))
    wa = _wa_link(lead["phone"]) if lead.get("phone") else None
    if wa:
        actions.append(_button("WhatsApp", wa, variant="secondary"))

    body = (
        _hero("New lead", f"New lead for {_esc(agency['name'])}", "Someone just reached out through your Plan To Travel planner &mdash; the sooner you reply, the better the chance of winning the booking.")
        + _card(rows)
        + (_buttons(*actions) if actions else "")
        + _p("You're receiving this because lead email notifications are turned on in your dashboard's Settings page &mdash; you can turn them off or change where they're sent any time.", muted=True, small=True)
    )
    return _wrap(f"New lead for {agency['name']}", body, tag="New lead", preheader=f"{lead['name']} just reached out.", reason=_AGENCY_REASON)


def feedback_received_html(agency: dict, feedback: dict, *, dashboard_url: str | None) -> str:
    """To the agency itself: a customer rated their WhatsApp experience (see notifications.notify_feedback_received)."""
    rating = feedback.get("rating")
    stars = ("&#9733;" * rating + "&#9734;" * (5 - rating)) if isinstance(rating, int) and 1 <= rating <= 5 else None
    rows = [_detail_row("Customer", _esc(feedback.get("name") or "A customer"))]
    if stars:
        rows.append(_detail_row("Rating", f"{stars} ({rating}/5)"))
    if feedback.get("comment"):
        rows.append(_detail_row("Comment", _esc(feedback["comment"]).replace("\n", "<br>")))
    if feedback.get("trip_ref"):
        rows.append(_detail_row("Trip", _esc(feedback["trip_ref"])))
    if feedback.get("phone"):
        rows.append(_detail_row("WhatsApp", _esc(feedback["phone"])))
    actions = [_button("See all feedback", dashboard_url)] if dashboard_url else []
    body = (
        _hero("Customer feedback", f"New feedback for {_esc(agency['name'])}", "A customer finished planning a trip with your planner on WhatsApp and left their thoughts.")
        + _card(rows)
        + (_buttons(*actions) if actions else "")
    )
    return _wrap(f"New feedback for {agency['name']}", body, tag="Feedback", preheader="A customer left feedback.", reason=_AGENCY_REASON)


def booking_needs_action_html(agency: dict, info: dict, *, dashboard_url: str | None) -> str:
    """To the agency: a customer paid and a person must act (see notifications.notify_agency_booking_needs_action)."""
    failed = info.get("outcome") == "failed"
    amount = _money(int(info.get("amount_cents") or 0), info.get("currency") or "USD")
    rows = [_detail_row("Customer", _esc(info.get("name") or "A customer")), _detail_row("Paid", amount)]
    if info.get("booking_reference"):
        rows.append(_detail_row("Booking reference", _esc(info["booking_reference"])))
    callout = (
        "The payment cleared but the flight could not be ticketed automatically (the airline's fare changed). Contact the customer to rebook at the current fare or refund them in full."
        if failed else
        "The payment cleared. A person now needs to confirm the hotel with the customer; send a separate payment link on WhatsApp if one is needed."
    )
    body = (
        _hero("Action needed", f"{_esc(info.get('name') or 'A customer')} has paid", "Money has been collected for this booking.")
        + _callout(callout, "danger" if failed else "warn")
        + _card(rows)
        + (_buttons(_button("Open bookings", dashboard_url)) if dashboard_url else "")
    )
    return _wrap("Action needed on a paid booking", body, tag="Booking", preheader="A customer paid and needs a follow-up.", reason=_AGENCY_REASON)


def refund_update_agency_html(refund: dict, event: str, agency: dict, *, dashboard_url: str | None) -> str:
    """To the agency: where its customer's refund request stands. The agency follows along and can add information; the
    decision is the Super Admin's."""
    amount = _money(int(refund.get("approved_cents") or refund["requested_cents"]), refund["currency"])
    who = _esc(refund.get("customer_name") or "your customer")
    headline, lead_text = {
        "requested": ("Refund request received by Plan To Travel", f"{who} asked for {amount}. Our team is on it and the customer has been told to expect an update within {settings.refund_review_hours} hours."),
        "under_review": ("Refund request under review", f"Our team started reviewing the {amount} request from {who}."),
        "needs_info": ("We need more information", f"Our team asked for more information about the {amount} request. Please reply from your dashboard."),
        "rejected": ("Refund request declined", f"Our team declined the {amount} request from {who}. The customer has been told why."),
        "processing": ("Refund approved", f"The {amount} refund was approved and is being sent to the customer's original payment method."),
        "succeeded": ("Refund completed", f"The {amount} refund was issued to the customer's original payment method. A credit note was added to the invoice."),
        "failed": ("Refund problem", f"The {amount} refund could not be completed. Our team is looking into it; no action is needed from you."),
    }[event]
    rows = [_detail_row("Customer", _esc(refund.get("customer_name") or "A customer")), _detail_row("Request", _esc(refund["public_ref"])), _detail_row("Amount", amount)]
    if refund.get("decision_note") and event in ("needs_info", "rejected"):
        rows.append(_detail_row("Note", _esc(refund["decision_note"]).replace("\n", "<br>")))
    body = _hero("Refund", headline, lead_text) + _card(rows) + (_buttons(_button("Open refund requests", dashboard_url)) if dashboard_url else "")
    return _wrap(headline, body, agency=agency, tag="Refund", preheader=headline, reason=_AGENCY_REASON)


def refund_admin_html(refund: dict, event: str, agency: dict | None, *, dashboard_url: str | None, note: str | None = None) -> str:
    """To the Super Admin team: a request to review, an agency reply, or a refund that failed."""
    amount = _money(int(refund.get("approved_cents") or refund["requested_cents"]), refund["currency"])
    headline, lead_text = {
        "requested": ("New refund request to review", f"{_esc(refund.get('customer_name') or 'A customer')} asked for {amount}. The customer was promised an update within {settings.refund_review_hours} hours."),
        "agency_responded": ("The agency replied on a refund request", "The agency added information. The request is waiting for your review."),
        "failed": ("A refund failed", f"The {amount} refund could not be completed and needs a person to look at it."),
    }[event]
    rows = [_detail_row("Agency", _esc((agency or {}).get("name") or "")), _detail_row("Customer", _esc(refund.get("customer_name") or "")),
            _detail_row("Request", _esc(refund["public_ref"])), _detail_row("Amount", amount), _detail_row("Reason", _esc(refund["reason"]).replace("\n", "<br>"))]
    if note:
        rows.append(_detail_row("Agency reply", _esc(note).replace("\n", "<br>")))
    if event == "failed" and refund.get("failure_reason"):
        rows.append(_detail_row("Failure", _esc(refund["failure_reason"])))
    body = _hero("Refund", headline, lead_text) + _card(rows) + (_buttons(_button("Open the refund queue", dashboard_url)) if dashboard_url else "")
    return _wrap(headline, body, tag="Refund", preheader=headline, reason="You receive this as a Plan To Travel administrator.")


def customer_refund_html(refund: dict, event: str, agency: dict) -> str:
    """To the customer: where their refund request stands (see booking_refunds._notify_customer). Wording is exact about
    what has and has not happened: a request is not a refund, and a refund is only 'sent' once the provider confirms it."""
    amount = _money(int(refund.get("approved_cents") or refund["requested_cents"]), refund["currency"])
    hours = settings.refund_review_hours
    headline, lead_text, kind = {
        "requested": ("We've received your refund request", f"Your request for {amount} has been received by the <strong>Plan To Travel</strong> team. Nothing has been refunded yet. We will update you within {hours} hours.", "info"),
        "under_review": ("Your refund request is under review", f"Our team is reviewing your request for {amount}. We will update you within {hours} hours.", "info"),
        "needs_info": ("More information needed", "Our team needs a little more information before it can decide on your refund request.", "warn"),
        "rejected": ("Your refund request was not approved", f"Our team reviewed your request for {amount} and could not approve it.", "warn"),
        "processing": ("Your refund has been approved", f"Your refund of {amount} was approved. It is being sent to your original payment method and is not complete until your payment provider confirms it.", "info"),
        "succeeded": ("Your refund has been issued", f"A refund of {amount} was issued to your original payment method. Banks and card issuers usually take 5 to 10 business days to show it.", "info"),
        "failed": ("There was a problem with your refund", f"We could not complete your refund of {amount}. Our team has been told and will contact you. You do not need to do anything.", "warn"),
    }[event]
    rows = [_detail_row("Request", _esc(refund["public_ref"])), _detail_row("Amount", amount)]
    if refund.get("decision_note") and event in ("needs_info", "rejected"):
        rows.append(_detail_row("Note from our team", _esc(refund["decision_note"]).replace("\n", "<br>")))
    body = _hero("Refund", headline, lead_text) + _card(rows) + _callout("Quote your request number if you contact us.", kind) + _reply_note(agency)
    return _wrap(headline, body, agency=agency, tag="Refund", preheader=headline, reason=_TRAVELER_REASON)


def price_alert_lead_html(alert: dict, agency: dict, *, what: str) -> str:
    """To the agency itself — a traveler asked to be notified if a trip
    gets cheaper; a prospect-interest signal worth a direct follow-up,
    same spirit as new_lead_notification_html but for a different capture
    point (see notifications.notify_price_alert_lead)."""
    rows = [_detail_row("Looking for", _esc(what)), _detail_row("Email", _mailto(alert["email"]))]
    if alert.get("phone"):
        rows.append(_detail_row("Phone", _esc(alert["phone"])))
    actions = [_button("Reply by email", f"mailto:{alert['email']}")]
    wa = _wa_link(alert["phone"]) if alert.get("phone") else None
    if wa:
        actions.append(_button("WhatsApp", wa, variant="secondary"))
    body = (
        _hero("Price alert", f"New price-alert lead for {_esc(agency['name'])}", "A traveler on your planner asked to be notified if their trip gets cheaper &mdash; a warm prospect worth a direct follow-up.")
        + _card(rows)
        + _buttons(*actions)
        + _p("You're receiving this because lead email notifications are turned on in your dashboard's Settings page &mdash; you can turn them off or change where they're sent any time.", muted=True, small=True)
    )
    return _wrap(f"New price-alert lead for {agency['name']}", body, tag="Price alert", preheader=f"A traveler is watching: {what}", reason=_AGENCY_REASON)


def invoice_paid_html(invoice: dict, agency: dict) -> str:
    """To the agency — a receipt confirming their own plan/credit-pack
    payment went through (see notifications.notify_invoice_paid). Not a
    lead notification — always sent, never gated by notify_new_leads."""
    rows = [_detail_row("Invoice", f'#{invoice["id"]} &mdash; {_esc(invoice["description"])}')]
    if invoice.get("plan_name"):
        rows.append(_detail_row("Plan", _esc(invoice["plan_name"])))
    if invoice.get("credits"):
        rows.append(_detail_row("Credits added", f'<strong>+{_esc(invoice["credits"])}</strong>'))
    if invoice.get("payment_gateway"):
        rows.append(_detail_row("Paid via", _esc(str(invoice["payment_gateway"]).capitalize())))
    body = (
        _hero("Payment receipt", "Payment received", f"Thank you &mdash; we've received your payment and updated {_esc(agency['name'])}'s account.")
        + _kpi("Amount paid", _money(invoice["amount_cents"], invoice["currency"]))
        + _card(rows)
        + _buttons(_button("View billing", f"{_base_url()}/agency/billing"))
        + _p("Questions about this? Just reply to this email.", muted=True, small=True)
    )
    return _wrap("Payment received", body, tag="Receipt", preheader=f"We received {_money(invoice['amount_cents'], invoice['currency'])}.", reason=_AGENCY_REASON)


def agency_signup_received_html(agency: dict) -> str:
    """To the new agency's owner — acknowledges the signup while it waits
    for approval, so they aren't left wondering whether it worked."""
    body = (
        _hero("Application received", f"Welcome, {_esc(agency['name'])}", "Thanks for signing up for Plan To Travel. Your account is waiting for a quick review by our team.")
        + _callout("Your account is <strong>pending approval</strong>. You'll get another email as soon as it's active &mdash; usually within one business day.", "info")
        + _steps("What happens next", [
            ("We review your agency", "A quick check that everything looks right."),
            ("Your account goes live", "You'll receive trial credits to try the AI planner."),
            ("Embed it on your site", "Copy one snippet, add your branding and start capturing leads."),
        ])
        + _p("Need to change something on your application? Just reply to this email.", muted=True, small=True)
        + _signoff("The Plan To Travel team")
    )
    return _wrap("We've received your application", body, tag="Welcome", preheader="Your agency application is in review.", reason=_AGENCY_REASON)


def agency_approved_html(agency: dict, *, trial_credits: int | None = None) -> str:
    """To the agency owner — the account was approved and is live."""
    credits_line = f" We've added <strong>{trial_credits} free trial credits</strong> so you can start straight away." if trial_credits else ""
    body = (
        _hero("You're approved", f"{_esc(agency['name'])} is live", f"Your Plan To Travel account has been approved.{credits_line}")
        + _buttons(_button("Open your dashboard", f"{_base_url()}/agency"))
        + _steps("Get set up in minutes", [
            ("Add your branding", "Logo, colours and contact details under Embed &amp; branding."),
            ("Embed the planner", "Paste one snippet on your website, or share your planner link."),
            ("Connect WhatsApp (optional)", "Capture and qualify leads around the clock."),
        ])
        + _p("We're here if you need a hand &mdash; just reply to this email.", muted=True, small=True)
        + _signoff("The Plan To Travel team")
    )
    return _wrap("Your agency account is approved", body, tag="Approved", preheader="Your agency is live on Plan To Travel.", reason=_AGENCY_REASON)


def password_changed_html(name: str, *, when: str) -> str:
    """Security notice after a password change — if it wasn't them, they
    need to know immediately."""
    body = (
        _hero("Security notice", "Your password was changed", f"Hi {_esc(name)}, the password on your Plan To Travel account was changed on {_esc(when)}.")
        + _callout("If this was you, there's nothing more to do.", "success")
        + _callout("<strong>If it wasn't you</strong>, reply to this email right away so we can secure your account.", "danger")
    )
    return _wrap("Your password was changed", body, tag="Security", preheader="Your Plan To Travel password was changed.", reason=_AGENCY_REASON)


def password_reset_html(name: str, *, reset_url: str, minutes: int) -> str:
    """The "forgot password" e-mail: one button, an expiry, and a plain "ignore this if it wasn't you"."""
    body = (
        _hero("Security", "Reset your password", f"Hi {_esc(name)}, we received a request to reset the password on your Plan To Travel account.")
        + _buttons(_button("Choose a new password", reset_url))
        + _p(f"This link works once and expires in {minutes} minutes.", muted=True, small=True)
        + _callout("<strong>If you didn't ask for this</strong>, you can ignore this email. Your password stays the same.", "info")
    )
    return _wrap("Reset your password", body, tag="Security", preheader="Use this link to choose a new Plan To Travel password.", reason=_AGENCY_REASON)


# --- platform-team notifications ------------------------------------------------

def handoff_html(summary: dict, agency: dict, *, dashboard_url: str | None = None) -> str:
    """To the agency — a WhatsApp conversation was passed to a person, with
    everything needed to pick it up without scrolling back."""
    c, t = summary["customer"], summary["trip"]
    rows = [_detail_row("Customer", _esc(c.get("name") or "Unknown")), _detail_row("WhatsApp", _esc(c.get("phone") or ""))]
    if c.get("email"):
        rows.append(_detail_row("Email", _mailto(c["email"])))
    if t.get("destination"):
        route = f"{_esc(t.get('origin') or '?')} &rarr; {_esc(t['destination'])}"
        rows.append(_detail_row(f"Trip {t.get('reference') or ''}".strip(), f"{route}<br>{_esc(t.get('dates') or 'dates not set')}" + (f" &middot; {_esc(t['travellers'])}" if t.get("travellers") else "")))
    for key, label in (("flight", "Flight"), ("hotel", "Hotel"), ("version", "Version")):
        if t.get(key):
            rows.append(_detail_row(label, _esc(t[key])))
    if summary.get("open_question"):
        rows.append(_detail_row("Waiting on", _esc(summary["open_question"])))
    checks = "".join(_callout(_esc(n), "warn") for n in t.get("check") or [])
    recent = "".join(
        f'<div style="margin:0 0 6px 0;font:400 13px/1.55 {_SANS};color:{_INK if m["role"] == "user" else _MUTED};">'
        f'<strong>{"Customer" if m["role"] == "user" else "Assistant"}:</strong> {_esc(m["text"])}</div>'
        for m in (summary.get("recent_messages") or [])[-6:]
    )
    actions = []
    if dashboard_url:
        actions.append(_button("Open the conversation", dashboard_url))
    wa = _wa_link(c.get("phone") or "")
    if wa:
        actions.append(_button("WhatsApp the customer", wa, variant="secondary"))
    body = (
        _hero("Needs a person", f"{_esc(c.get('name') or 'A customer')} needs you", _esc(summary["why"]))
        + _callout(f"<strong>Next step:</strong> {_esc(summary['recommended_action'])}", "info")
        + _card(rows)
        + checks
        + (f'<div style="margin:18px 0 8px 0;font:700 11px {_SANS};letter-spacing:1.4px;text-transform:uppercase;color:{_SOFT};">Latest messages</div>{recent}' if recent else "")
        + (_buttons(*actions) if actions else "")
    )
    return _wrap(
        f"{c.get('name') or 'A customer'} needs a person", body, tag="Handoff",
        preheader=summary["why"], reason=_AGENCY_REASON,
    )


def refund_requested_admin_html(request: dict, agency: dict, *, large: bool = False) -> str:
    """To the platform team — a new refund request needs a decision.
    `large` (see notifications._LARGE_REFUND_THRESHOLD_CENTS) just adds a
    visible flag so these sort to the top of a crowded inbox."""
    rows = [
        _detail_row("Agency", _esc(agency["name"])),
        _detail_row("Invoice", f'#{request["invoice_id"]} &mdash; {_esc(request["invoice_description"])}'),
        _detail_row("Net refund", _money(request["net_refund_cents"], request["invoice_currency"])),
        _detail_row("Credits clawback", _esc(request["credits_clawback"])),
        _detail_row("Reason", _esc(request["reason"]).replace("\n", "<br>")),
    ]
    flag = _callout("<strong>Large refund</strong> &mdash; review promptly.", "warn") if large else ""
    body = (
        _hero("Refund request", "New refund request", f"{_esc(agency['name'])} is asking to refund invoice #{request['invoice_id']}.")
        + flag
        + _card(rows)
        + _buttons(_button("Review in Refunds", f"{_base_url()}/admin/refunds"))
    )
    return _wrap("New refund request", body, tag="Internal", preheader=f"{agency['name']} requested a refund.", reason=_TEAM_REASON)


def whatsapp_setup_requested_admin_html(request: dict) -> str:
    """To the platform team — an agency asked for its WhatsApp number to
    be connected (see notifications.notify_whatsapp_setup_requested)."""
    rows = [_detail_row("Agency", _esc(request["agency_name"]))]
    if request.get("note"):
        rows.append(_detail_row("Note", _esc(request["note"]).replace("\n", "<br>")))
    body = (
        _hero("WhatsApp", "WhatsApp setup requested", f"{_esc(request['agency_name'])} asked to have their WhatsApp number connected.")
        + _card(rows)
        + _buttons(_button("Open agencies", f"{_base_url()}/admin/agencies"))
    )
    return _wrap("WhatsApp setup requested", body, tag="Internal", preheader=f"{request['agency_name']} wants WhatsApp connected.", reason=_TEAM_REASON)


def agency_signup_admin_html(agency: dict) -> str:
    """To the platform team — a brand-new agency self-registered and is
    awaiting approval (see notifications.notify_agency_signup)."""
    rows = [_detail_row("Agency", _esc(agency["name"])), _detail_row("Contact", _mailto(agency["contact_email"]))]
    if agency.get("contact_phone"):
        rows.append(_detail_row("Phone", _esc(agency["contact_phone"])))
    if agency.get("website"):
        rows.append(_detail_row("Website", _esc(agency["website"])))
    body = (
        _hero("New signup", "New agency signup", f"{_esc(agency['name'])} just signed up and is waiting in &ldquo;pending&rdquo; for approval.")
        + _card(rows)
        + _buttons(_button("Review agencies", f"{_base_url()}/admin/agencies"))
    )
    return _wrap("New agency signup", body, tag="Internal", preheader=f"{agency['name']} is awaiting approval.", reason=_TEAM_REASON)


def package_submitted_admin_html(package: dict, agency: dict) -> str:
    """To the platform team — a package entered the 'pending' review queue
    (see notifications.notify_package_submitted)."""
    rows = [
        _detail_row("Agency", _esc(agency["name"])),
        _detail_row("Package", f'{_esc(package["title"])} &mdash; {_esc(package["destination"])}'),
    ]
    if package.get("duration_days"):
        rows.append(_detail_row("Duration", f'{_esc(package["duration_days"])} days'))
    body = (
        _hero("Package review", "Package awaiting review", f"{_esc(agency['name'])} submitted a package for review.")
        + _card(rows)
        + _buttons(_button("Review packages", f"{_base_url()}/admin/packages"))
    )
    return _wrap("Package awaiting review", body, tag="Internal", preheader=f"{agency['name']} submitted a package.", reason=_TEAM_REASON)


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
    body = (
        _hero("Urgent", "Booking failed after payment")
        + _callout(
            "A traveler's card was charged, but the real flight order could not be created. "
            "This needs manual follow-up right away &mdash; either retry the booking or refund the traveler.",
            "danger",
        )
        + _card(rows)
        + _buttons(_button("Open bookings", f"{_base_url()}/admin/bookings"))
    )
    return _wrap("Booking failed after payment", body, tag="Urgent", preheader="A paid booking could not be fulfilled.", reason=_TEAM_REASON)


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
        body = (
            _hero("Refund", title, intro)
            + _refund_breakdown_table(request)
            + _p(outro)
            + gateway_note
            + _p("Questions about this? Just reply to this email.", muted=True, small=True)
        )
        return _wrap(title, body, tag="Refund", preheader=title, reason=_AGENCY_REASON)

    terminal_copy = {
        "rejected": (
            f"Your refund request for invoice #{request['invoice_id']} was declined",
            _esc(request["review_note"]) if request.get("review_note") else "Our team reviewed your request and wasn't able to approve it this time.",
            "warn",
        ),
        "failed": (
            f"We couldn't process your refund for invoice #{request['invoice_id']}",
            "Your payment provider didn't complete this refund. Nothing has changed on your account "
            "&mdash; no credits were removed and your invoice is still marked paid. Our team will follow up shortly.",
            "danger",
        ),
        "cancelled": (
            f"Your refund request for invoice #{request['invoice_id']} was cancelled",
            "Our team has cancelled this refund request. Nothing has changed on your account "
            "&mdash; no credits were removed and your invoice is still marked paid. Contact us if you have questions.",
            "info",
        ),
    }
    title, extra, tone = terminal_copy[status]
    body = (
        _hero("Refund", title)
        + _callout(extra, tone)
        + _p("Questions about this? Just reply to this email.", muted=True, small=True)
    )
    return _wrap(title, body, tag="Refund", preheader=title, reason=_AGENCY_REASON)


# --- credits lifecycle (to the agency) ---------------------------------------------------------

def _date_label(value) -> str:
    return value.strftime("%d %b %Y") if hasattr(value, "strftime") else _esc(value)


def credits_zero_html(agency: dict, ends_at, grace_days: int) -> str:
    body = (
        _hero("Credits used up", f"{_esc(agency['name'])} has run out of credits",
              f"Your planner stays fully online for {grace_days} days, so customers can still search, enquire and book.")
        + _callout(f"If credits aren't added by <strong>{_date_label(ends_at)}</strong>, your planner will be <strong>unpublished</strong>: "
                   "its page will still open, but searches, plans, enquiries and bookings will stop, and customers will be sent to Plan To Travel instead.", "warn")
        + _buttons(_button("Add credits", f"{_base_url()}/agency/billing"))
        + _p("Credits are used for AI trip plans, plan downloads, new leads, proposals and confirmed bookings. Adding any plan or credit pack brings everything back immediately.", muted=True, small=True)
    )
    return _wrap("Your credits are used up", body, tag="Credits", preheader=f"Your planner stays online until {_date_label(ends_at)}.", reason=_AGENCY_REASON)


def grace_reminder_html(agency: dict, days_left: int, ends_at) -> str:
    label = "tomorrow" if days_left <= 1 else f"in {days_left} days"
    body = (
        _hero("Reminder", f"Your planner will be unpublished {label}",
              f"{_esc(agency['name'])} has had no credits since the grace period began.")
        + _callout(f"Add credits before <strong>{_date_label(ends_at)}</strong> to keep your website online. After that, searches, plans, "
                   "enquiries and bookings stop and customers are sent to Plan To Travel.", "danger" if days_left <= 1 else "warn")
        + _buttons(_button("Add credits now", f"{_base_url()}/agency/billing"))
    )
    return _wrap("Your planner will be unpublished", body, tag="Credits", preheader=f"Unpublished {label} unless credits are added.", reason=_AGENCY_REASON)


def unpublished_html(agency: dict) -> str:
    body = (
        _hero("Planner unpublished", f"{_esc(agency['name'])}'s planner is now offline",
              "The 30-day grace period after your credits ran out has ended.")
        + _callout("Your planner page still opens, but searches, plans, enquiries and bookings are switched off. Customers who try are pointed to "
                   "Plan To Travel and any booking they make there belongs to Plan To Travel, not to you.", "danger")
        + _buttons(_button("Add credits and republish", f"{_base_url()}/agency/billing"))
        + _p("Adding credits republishes your planner immediately. We'll tell you whenever a customer tries to use it while it's offline.", muted=True, small=True)
    )
    return _wrap("Your planner is unpublished", body, tag="Credits", preheader="Add credits to republish.", reason=_AGENCY_REASON)


def credits_low_html(agency: dict, balance: int) -> str:
    body = (
        _hero("Low credits", f"Only {_esc(balance)} credits left",
              f"{_esc(agency['name'])} is running low. Top up before it reaches zero.")
        + _callout("At zero credits your planner stays online for 30 days, then is unpublished. A top-up avoids both.", "info")
        + _buttons(_button("Add credits", f"{_base_url()}/agency/billing"))
    )
    return _wrap("You're running low on credits", body, tag="Credits", preheader=f"{balance} credits left.", reason=_AGENCY_REASON)


_MISSED_LABELS = {
    "search": "searched for flights or hotels", "plan": "asked the AI to plan a trip", "enquiry": "sent an enquiry",
    "booking": "tried to book", "download": "tried to download a trip plan", "message": "sent a WhatsApp message",
    "redirected": "was sent on to Plan To Travel",
}


def missed_activity_html(agency: dict, counts: dict) -> str:
    rows = [_detail_row(_MISSED_LABELS.get(kind, kind).capitalize(), f"<strong>{_esc(n)}</strong>") for kind, n in counts.items()]
    body = (
        _hero("Customers are knocking", "Someone tried to use your planner while it's offline",
              f"{_esc(agency['name'])}'s planner is unpublished because its credits ran out.")
        + _card(rows)
        + _callout("Bookings customers wanted to make were sent to Plan To Travel and are not yours. Add credits to republish and keep these customers.", "warn")
        + _buttons(_button("Add credits and republish", f"{_base_url()}/agency/billing"))
        + _p("WhatsApp messages are saved in your inbox. Customer details for web visitors aren't kept while the planner is offline.", muted=True, small=True)
    )
    return _wrap("A customer tried to use your planner", body, tag="Activity", preheader="Your planner is offline: add credits to republish.", reason=_AGENCY_REASON)


def renewal_due_html(agency: dict, invoice: dict, ends_at) -> str:
    body = (
        _hero("Renewal", f"Your {_esc(invoice.get('plan_name') or 'plan')} renews on {_date_label(ends_at)}",
              "We've prepared your renewal invoice so credits arrive on time.")
        + _kpi("Amount due", _money(invoice["amount_cents"], invoice["currency"]), f"{_esc(invoice.get('credits') or 0)} credits included")
        + _buttons(_button("Pay and renew", f"{_base_url()}/agency/billing"))
        + _p("Paying extends your plan and adds the plan's credits straight away.", muted=True, small=True)
    )
    return _wrap("Your plan renewal is ready", body, tag="Billing", preheader="Pay to renew and add credits.", reason=_AGENCY_REASON)

# --- internal and traveller notices that used to go out as plain text -------------------------------------------------

def _nl2br(value: object) -> str:
    return _esc(value).replace("\n", "<br>")


def contact_message_html(message: dict, *, admin_url: str) -> str:
    """To the team: a Contact Us form was submitted (see notifications.notify_contact_message). Replies go to the visitor."""
    rows = [_detail_row("Name", _esc(message["name"])), _detail_row("Email", _mailto(message["email"]))]
    for label, key in (("Company", "company"), ("Phone", "phone"), ("Business type", "business_type"), ("Interest", "interest")):
        if message.get(key):
            rows.append(_detail_row(label, _esc(message[key])))
    quote = (
        f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:6px 0 16px 0;background:{_TINT};border-radius:12px;">'
        f'<tr><td style="padding:18px 20px;font:400 15px/1.65 {_SANS};color:{_INK};">{_nl2br(message["message"])}</td></tr></table>'
    )
    body = (
        _hero("Contact Us", "New message from the website", f"{_esc(message['name'])} wrote to us through the Contact Us page.")
        + _card(rows)
        + f'<div style="font:700 11px {_SANS};letter-spacing:1.4px;text-transform:uppercase;color:{_SOFT};">Message</div>'
        + quote
        + _buttons(_button("Reply by email", f"mailto:{message['email']}"), _button("Open in dashboard", admin_url, variant="secondary"))
        + _p(f"Saved as contact message #{_esc(message['id'])}. Simply replying to this email also reaches the sender.", muted=True, small=True)
    )
    return _wrap("New Contact Us message", body, tag="Internal", preheader=f"{message['name']}: {str(message['message'])[:90]}", reason=_TEAM_REASON)


def price_alert_confirmation_html(alert: dict, *, what: str) -> str:
    """To the traveller: the receipt for "tell me if this gets cheaper" (see notifications.notify_price_alert_confirmation)."""
    rows = [_detail_row("Watching", _esc(what)), _detail_row("We will email", _esc(alert["email"]))]
    body = (
        _hero("Price alert", "You're on the list", f"We'll email you if the price for <strong>{_esc(what)}</strong> drops.")
        + _card(rows)
        + _callout("Nothing more to do &mdash; keep an eye on your inbox. Prices can also go up, so book when you are ready.", "info")
        + _buttons(_button("Back to Plan To Travel", _base_url()))
    )
    return _wrap("Price alert set", body, tag="Price alert", preheader=f"We'll email you if {what} gets cheaper.",
                 reason="You're receiving this email because you asked to be notified about a price on Plan To Travel.")


_ADMIN_BOOKING_EVENTS = {
    "paid": ("Booking paid", "A traveller's payment was received.", "info"),
    "supplier_confirmed": ("Booking confirmed with the supplier", "The airline or hotel confirmed this booking. Nothing to do.", "success"),
    "supplier_failed": ("Booking paid, supplier step failed", "The traveller has paid, but the airline or hotel did not confirm. The customer has been told; a person must rebook or refund.", "danger"),
    "supplier_manual_review": ("Paid booking needs a person", "The payment cleared but the booking could not be confirmed automatically. Check it and confirm with the supplier.", "warn"),
}


def admin_booking_html(booking: dict, event: str, *, amount: str, admin_url: str) -> str:
    """To the Super Admin team: a booking reached a step worth knowing about (see notifications.notify_admin_booking)."""
    headline, lead_text, tone = _ADMIN_BOOKING_EVENTS[event]
    customer = booking.get("customer") or {}
    rows = [
        _detail_row("Reference", f'<strong style="letter-spacing:1px;">{_esc(booking["public_ref"])}</strong>'),
        _detail_row("Customer", f"{_esc(customer.get('name') or '-')}<br>{_mailto(customer['email']) if customer.get('email') else '-'}"),
        _detail_row("Product", _esc(str(booking["product"]).title())),
        _detail_row("Payment", _esc(booking["payment_status"])),
        _detail_row("Supplier", _esc(booking["supplier_status"])),
        _detail_row("Refund", _esc(booking["refund_status"])),
    ]
    if booking.get("payment_reference"):
        rows.append(_detail_row("Payment ref", f'<span style="font-family:monospace;font-size:12px;">{_esc(booking["payment_reference"])}</span>'))
    body = (
        _hero("Booking", _esc(headline), _esc(lead_text))
        + _kpi("Amount", _esc(amount))
        + _card(rows)
        + (_callout("This booking needs a person. Open it in the dashboard to act.", tone) if tone in ("danger", "warn") else "")
        + _buttons(_button("Open bookings", admin_url))
    )
    return _wrap(f"{headline} ({booking['public_ref']})", body, tag="Internal", preheader=f"{headline} - {booking['public_ref']} - {amount}", reason=_TEAM_REASON)


def admin_dispute_html(context: dict, adjustment: dict, *, admin_url: str) -> str:
    """To the Super Admin team: a cardholder opened a dispute (chargeback) on a booking payment (see notifications.notify_admin_dispute)."""
    rows = [
        _detail_row("Transaction", f'<span style="font-family:monospace;font-size:12px;">{_esc(context.get("payment_reference"))}</span>'),
        _detail_row("Dispute event", _esc(adjustment.get("action"))),
        _detail_row("Agency", _esc(context.get("agency_name"))),
        _detail_row("Customer", _esc(context.get("name"))),
    ]
    body = (
        _hero("Payment dispute", "A payment was disputed", "A cardholder questioned this payment with their bank. There is a deadline to respond.")
        + _card(rows)
        + _callout("Respond in the payment provider's dashboard with the booking, invoice and e-ticket as evidence, then review the booking here.", "danger")
        + _buttons(_button("Open operations", admin_url))
    )
    return _wrap("Payment dispute needs a response", body, tag="Internal", preheader="A cardholder disputed a booking payment.", reason=_TEAM_REASON)
