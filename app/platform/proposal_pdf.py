"""Renders an AI-drafted trip proposal (see proposals.py) as a PDF — what
gets uploaded and linked from the WhatsApp message an agency sends,
instead of dumping the full proposal text into the chat itself (WhatsApp
strips formatting and a multi-day itinerary reads badly as a wall of
plain text there).

Built with reportlab (pure Python, no system dependencies like Pango/
Cairo) rather than an HTML-to-PDF renderer — the one PDF generator this
backend needs, so a heavier toolchain isn't worth it. Contrast with the
traveler-facing itinerary download, which is generated client-side in the
browser (frontend/... jsPDF) since that one has a live DOM to render from;
a proposal is agency-initiated with no browser in the loop, so it has to
be built server-side instead.

No stock-photo/scenery imagery here — this deployment has no image-search
API configured (Unsplash/Pexels etc.), so the "hero" banner is a drawn
vector treatment (destination name + a pin icon over a tinted band)
rather than a real photo of the destination. Wiring up a real photo would
mean adding an image-provider API key; noted as a follow-up, not silently
faked with a placeholder.
"""
import io
import re

from app.config import settings
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    Flowable,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

_HEADER_H = 30 * mm
_FOOTER_H = 14 * mm
_HERO_H = 34 * mm
_INK = colors.HexColor("#111827")
_MUTED = colors.HexColor("#6b7280")
_WHITE = colors.white

_TIER_ACCENT = {
    "Budget": colors.HexColor("#16a34a"),
    "Comfort": colors.HexColor("#2563eb"),
    "Premium": colors.HexColor("#7c3aed"),
}

# The LLM writes plain prose, but "smart" Unicode punctuation (en/em dash,
# curly quotes, a non-breaking hyphen) falls outside reportlab's base14
# fonts' WinAnsi encoding and silently renders as a hollow "missing glyph"
# box — this is the "hassle[box]free" bug. Normalize to the closest plain-
# ASCII form before any text reaches a Paragraph.
_UNICODE_ASCII = {
    "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "--",
    "‘": "'", "’": "'", "‚": "'",
    "“": '"', "”": '"', "„": '"',
    "…": "...", " ": " ", "•": "-",
}
_UNICODE_ASCII_RE = re.compile("|".join(re.escape(k) for k in _UNICODE_ASCII))


def _normalize(text: str) -> str:
    return _UNICODE_ASCII_RE.sub(lambda m: _UNICODE_ASCII[m.group()], text or "")


def _escape(text: str) -> str:
    text = _normalize(text)
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _tint(color: colors.Color, amount: float = 0.88) -> colors.Color:
    """Lightens a brand color toward white — used for soft section
    backgrounds instead of the raw (often too-saturated-for-body-text)
    brand color."""
    return colors.Color(
        color.red + (1 - color.red) * amount,
        color.green + (1 - color.green) * amount,
        color.blue + (1 - color.blue) * amount,
    )


def _styles(accent: colors.Color):
    base = getSampleStyleSheet()
    return {
        "hero_kicker": ParagraphStyle("HeroKicker", parent=base["Normal"], fontName="Helvetica-Bold", fontSize=9, textColor=_WHITE, spaceAfter=2, alignment=TA_LEFT),
        "hero_title": ParagraphStyle("HeroTitle", parent=base["Title"], fontName="Helvetica-Bold", fontSize=22, textColor=_WHITE, leading=26, alignment=TA_LEFT),
        "pitch": ParagraphStyle("Pitch", parent=base["Normal"], fontSize=10.5, leading=15.5, textColor=_INK, spaceAfter=2),
        "h2": ParagraphStyle("PropH2", parent=base["Heading2"], fontName="Helvetica-Bold", fontSize=13, textColor=_INK, spaceBefore=4, spaceAfter=0),
        "body": ParagraphStyle("PropBody", parent=base["Normal"], fontSize=10, leading=14.5, textColor=_INK, alignment=TA_LEFT),
        "label": ParagraphStyle("PropLabel", parent=base["Normal"], fontSize=8.5, textColor=_MUTED),
        "value": ParagraphStyle("PropValue", parent=base["Normal"], fontSize=10.5, textColor=_INK, fontName="Helvetica-Bold"),
        "price_tag": ParagraphStyle("PriceTag", parent=base["Normal"], fontSize=17, textColor=accent, fontName="Helvetica-Bold"),
        "price_label": ParagraphStyle("PriceLabel", parent=base["Normal"], fontSize=8.5, textColor=_MUTED),
        "day_title": ParagraphStyle("DayTitle", parent=base["Normal"], fontSize=11.5, fontName="Helvetica-Bold", textColor=_INK, spaceBefore=10, spaceAfter=3),
        "footer": ParagraphStyle("Footer", parent=base["Normal"], fontSize=7.5, textColor=_MUTED),
    }


# --- tiny vector icons (no external icon font needed) -----------------------

def _draw_plane(c: Canvas, cx: float, cy: float, size: float, color) -> None:
    c.saveState()
    c.setFillColor(color)
    c.translate(cx, cy)
    c.rotate(45)
    s = size
    p = c.beginPath()
    p.moveTo(0, s * 0.55)
    p.lineTo(s * 0.16, -s * 0.15)
    p.lineTo(s * 0.55, -s * 0.05)
    p.lineTo(s * 0.55, -s * 0.22)
    p.lineTo(s * 0.05, -s * 0.55)
    p.lineTo(-s * 0.05, -s * 0.55)
    p.lineTo(-s * 0.05, -s * 0.15)
    p.lineTo(-s * 0.55, -s * 0.22)
    p.lineTo(-s * 0.55, -s * 0.05)
    p.lineTo(-s * 0.16, -s * 0.15)
    p.close()
    c.drawPath(p, fill=1, stroke=0)
    c.restoreState()


def _draw_bed(c: Canvas, cx: float, cy: float, size: float, color) -> None:
    c.saveState()
    c.setFillColor(color)
    c.setStrokeColor(color)
    s = size
    c.setLineWidth(s * 0.09)
    c.line(cx - s * 0.5, cy - s * 0.35, cx - s * 0.5, cy + s * 0.3)
    c.line(cx - s * 0.5, cy - s * 0.05, cx + s * 0.5, cy - s * 0.05)
    c.roundRect(cx - s * 0.5, cy - s * 0.05, s, s * 0.28, s * 0.06, fill=1, stroke=0)
    c.roundRect(cx - s * 0.42, cy + s * 0.02, s * 0.32, s * 0.16, s * 0.04, fill=0, stroke=1)
    c.line(cx - s * 0.5, cy - s * 0.35, cx + s * 0.5, cy - s * 0.35)
    c.restoreState()


def _draw_pin(c: Canvas, cx: float, cy: float, size: float, color) -> None:
    c.saveState()
    c.setFillColor(color)
    s = size
    c.circle(cx, cy + s * 0.15, s * 0.42, fill=1, stroke=0)
    p = c.beginPath()
    p.moveTo(cx - s * 0.32, cy + s * 0.05)
    p.lineTo(cx, cy - s * 0.55)
    p.lineTo(cx + s * 0.32, cy + s * 0.05)
    p.close()
    c.drawPath(p, fill=1, stroke=0)
    c.setFillColor(colors.white)
    c.circle(cx, cy + s * 0.15, s * 0.16, fill=1, stroke=0)
    c.restoreState()


def _icon_badge(kind: str, color) -> "_IconBadge":
    return _IconBadge(kind, color)


class _IconBadge(Flowable):
    """A small colored circle with a hand-drawn glyph inside — flight,
    hotel or calendar — used next to section headings in place of an
    external icon font (which would need embedding for reliable PDF
    rendering)."""

    def __init__(self, kind: str, color, diameter: float = 8 * mm):
        super().__init__()
        self.kind = kind
        self.color = color
        self.diameter = diameter
        self.width = diameter
        self.height = diameter

    def draw(self):
        c = self.canv
        d = self.diameter
        c.setFillColor(self.color)
        c.circle(d / 2, d / 2, d / 2, fill=1, stroke=0)
        if self.kind == "flight":
            _draw_plane(c, d / 2, d / 2, d * 0.55, colors.white)
        elif self.kind == "hotel":
            _draw_bed(c, d / 2, d / 2, d * 0.5, colors.white)
        elif self.kind == "calendar":
            c.setStrokeColor(colors.white)
            c.setLineWidth(0.9)
            c.roundRect(d * 0.24, d * 0.22, d * 0.52, d * 0.46, 1, fill=0, stroke=1)
            c.line(d * 0.24, d * 0.4, d * 0.76, d * 0.4)
            c.line(d * 0.36, d * 0.18, d * 0.36, d * 0.3)
            c.line(d * 0.64, d * 0.18, d * 0.64, d * 0.3)


def _section_heading(icon_kind: str, text: str, accent, styles) -> Table:
    badge = _icon_badge(icon_kind, accent)
    label = Paragraph(_escape(text), styles["h2"])
    t = Table([[badge, label]], colWidths=[10 * mm, None])
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (0, 0), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    return t


def _info_card(rows: list[tuple[str, str]], styles, fill) -> Table:
    data = []
    for label, value in rows:
        data.append([Paragraph(_escape(label), styles["label"]), Paragraph(_escape(value), styles["value"])])
    table = Table(data, colWidths=[32 * mm, 128 * mm])
    table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("BACKGROUND", (0, 0), (-1, -1), fill),
        ("ROUNDEDCORNERS", [6, 6, 6, 6]),
    ]))
    return table


def _markdown_to_flowables(text: str, styles, accent) -> list:
    """The itinerary draft is LLM-written Markdown (## headings, - bullets,
    plain prose — see app/agents/itinerary.py's prompt contract). A day
    heading ("## Day N: ...") gets a small numbered circle instead of a
    plain heading; every other "## " section (Getting there / Where to
    stay / Budget) gets a plain bold subheading."""
    flowables = []
    bullet_buffer: list[str] = []

    def inline(raw: str) -> str:
        return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", _escape(raw))

    def flush_bullets():
        for item in bullet_buffer:
            flowables.append(Paragraph(f"&bull;&nbsp;&nbsp;{inline(item)}", styles["body"]))
        if bullet_buffer:
            flowables.append(Spacer(1, 3))
        bullet_buffer.clear()

    day_re = re.compile(r"^Day\s+(\d+)\s*:?\s*(.*)$", re.IGNORECASE)

    for raw_line in (text or "").splitlines():
        line = _normalize(raw_line).strip()
        if not line:
            continue
        if line.startswith("## ") or line.startswith("# "):
            flush_bullets()
            heading = line.lstrip("#").strip()
            m = day_re.match(heading)
            if m:
                num, title = m.group(1), m.group(2)
                label = f"Day {num}" + (f": {title}" if title else "")
                row = Table([[_DayNumberBadge(num, accent), Paragraph(_escape(label), styles["day_title"])]], colWidths=[9 * mm, None])
                row.setStyle(TableStyle([
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ]))
                flowables.append(row)
            else:
                flowables.append(Paragraph(_escape(heading), styles["day_title"]))
        elif line.startswith("- ") or line.startswith("* "):
            bullet_buffer.append(line[2:])
        else:
            flush_bullets()
            flowables.append(Paragraph(inline(line), styles["body"]))
            flowables.append(Spacer(1, 3))
    flush_bullets()
    return flowables


class _DayNumberBadge(Flowable):
    def __init__(self, number: str, color, diameter: float = 7 * mm):
        super().__init__()
        self.number = number
        self.color = color
        self.diameter = diameter
        self.width = diameter
        self.height = diameter

    def draw(self):
        c = self.canv
        d = self.diameter
        c.setFillColor(self.color)
        c.circle(d / 2, d / 2, d / 2, fill=1, stroke=0)
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", d * 0.5)
        c.drawCentredString(d / 2, d / 2 - d * 0.17, str(self.number))


# --- page chrome (header band + footer), painted once per page --------------

def _make_page_painter(
    *, agency_name: str, contact_line: str, accent, logo_reader: ImageReader | None, planner_url: str | None,
):
    def _paint(c: Canvas, doc) -> None:
        page_w, page_h = A4
        # Header band
        c.setFillColor(accent)
        c.rect(0, page_h - _HEADER_H, page_w, _HEADER_H, fill=1, stroke=0)
        text_x = 20 * mm
        if logo_reader is not None:
            try:
                iw, ih = logo_reader.getSize()
                target_h = 14 * mm
                target_w = target_h * (iw / ih) if ih else target_h
                c.drawImage(
                    logo_reader, 20 * mm, page_h - _HEADER_H / 2 - target_h / 2,
                    width=target_w, height=target_h, mask="auto", preserveAspectRatio=True,
                )
                text_x = 20 * mm + target_w + 6 * mm
            except Exception:  # noqa: BLE001 — a bad/corrupt logo image must never break PDF generation
                pass
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 14)
        c.drawString(text_x, page_h - _HEADER_H / 2 + 2 * mm, _normalize(agency_name))
        c.setFont("Helvetica", 8.5)
        contact_y = page_h - _HEADER_H / 2 - 4 * mm
        c.drawString(text_x, contact_y, _normalize(contact_line))

        if planner_url:
            # Clickable in any PDF viewer — the whole point of putting this
            # in a proposal is that the traveler can tap straight through
            # to this agency's own AI planner to keep going, not just read
            # a URL they'd have to retype.
            link_y = contact_y - 5 * mm
            c.setFillColor(colors.white)
            c.setFont("Helvetica-Bold", 8.5)
            label = "Continue planning online ->"
            c.drawString(text_x, link_y, label)
            label_w = c.stringWidth(label, "Helvetica-Bold", 8.5)
            c.linkURL(planner_url, (text_x, link_y - 1 * mm, text_x + label_w + 2 * mm, link_y + 4 * mm), relative=0)

        # Footer
        c.setFillColor(_MUTED)
        c.setFont("Helvetica", 7.5)
        c.drawString(20 * mm, 10 * mm, _normalize(f"{agency_name} - trip proposal"))
        c.drawRightString(page_w - 20 * mm, 10 * mm, f"Page {doc.page}")
        c.setStrokeColor(colors.HexColor("#e5e7eb"))
        c.setLineWidth(0.5)
        c.line(20 * mm, 13 * mm, page_w - 20 * mm, 13 * mm)

    return _paint


def build_proposal_pdf(
    *, agency: dict, destination: str, proposal: dict, logo_bytes: bytes | None = None,
) -> bytes:
    """Returns PDF bytes for one priced proposal tier (see
    proposals.generate_proposals for the dict shape: label, title, pitch,
    total_price, currency, flight, hotel, itinerary_text). `agency` is the
    full agency row (name, brand_color, contact_email, contact_phone,
    website) so the header/footer can show real branding and contact
    details; `logo_bytes` is pre-fetched by the caller (see
    storage.fetch_bytes) since this function stays synchronous."""
    accent = _TIER_ACCENT.get(proposal.get("label", ""), colors.HexColor(agency.get("brand_color") or "#2563eb"))
    brand = colors.HexColor(agency.get("brand_color") or "#2563eb")
    styles = _styles(accent)

    contact_bits = [b for b in (agency.get("contact_phone"), agency.get("contact_email"), agency.get("website")) if b]
    contact_line = "  ·  ".join(contact_bits)
    planner_url = (
        f"{settings.frontend_base_url.rstrip('/')}/?agency={agency['public_key']}"
        if agency.get("public_key") else None
    )

    logo_reader = None
    if logo_bytes:
        try:
            logo_reader = ImageReader(io.BytesIO(logo_bytes))
        except Exception:  # noqa: BLE001 — a corrupt/unsupported logo file must never block sending the proposal
            logo_reader = None

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        topMargin=_HEADER_H + 8 * mm, bottomMargin=_FOOTER_H + 6 * mm,
        leftMargin=20 * mm, rightMargin=20 * mm,
        title=f"{proposal.get('title', 'Trip Proposal')} — {destination}",
    )

    flow = []

    # Hero: tinted band with destination + tier title + pitch, price at right.
    hero_left = [
        Paragraph(_escape(f"{proposal.get('label', '')} PROPOSAL")),
    ]
    hero_kicker = Paragraph(_escape(f"{proposal.get('label', '').upper()} PROPOSAL · {destination}"), styles["hero_kicker"])
    hero_title = Paragraph(_escape(proposal.get("title", "Your Trip")), styles["hero_title"])
    hero_price = Paragraph(f"{_escape(proposal.get('currency', ''))} {proposal.get('total_price', 0):,.2f}", styles["price_tag"])
    hero_price_label = Paragraph("Total - flight + hotel", ParagraphStyle("HeroPriceLabel", parent=styles["price_label"], textColor=colors.white, alignment=TA_CENTER))

    hero_table = Table(
        [[[hero_kicker, hero_title], [hero_price, hero_price_label]]],
        colWidths=[118 * mm, 42 * mm],
    )
    hero_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), accent),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ALIGN", (1, 0), (1, 0), "CENTER"),
        ("LEFTPADDING", (0, 0), (0, 0), 8 * mm),
        ("RIGHTPADDING", (1, 0), (1, 0), 6 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 8 * mm),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8 * mm),
    ]))
    flow.append(hero_table)
    flow.append(Spacer(1, 4 * mm))
    flow.append(Paragraph(_escape(proposal.get("pitch", "")), styles["pitch"]))
    flow.append(Spacer(1, 6 * mm))

    tint = _tint(brand)

    flight = proposal.get("flight") or {}
    if flight:
        flow.append(_section_heading("flight", "Flight", accent, styles))
        flow.append(Spacer(1, 2 * mm))
        rows = [
            ("Airline", str(flight.get("airline") or flight.get("carrier") or "—")),
            ("Price", f"{flight.get('currency', '')} {flight.get('price', '?')}"),
        ]
        if flight.get("departure_time"):
            rows.append(("Departs", str(flight["departure_time"])))
        if flight.get("arrival_time"):
            rows.append(("Arrives", str(flight["arrival_time"])))
        flow.append(_info_card(rows, styles, tint))
        flow.append(Spacer(1, 5 * mm))

    hotel = proposal.get("hotel") or {}
    if hotel:
        flow.append(_section_heading("hotel", "Hotel", accent, styles))
        flow.append(Spacer(1, 2 * mm))
        rows = [
            ("Name", str(hotel.get("name") or "—")),
            ("Price", f"{hotel.get('currency', '')} {hotel.get('price', '?')}"),
        ]
        if hotel.get("rating"):
            rows.append(("Rating", f"{hotel['rating']} / 5"))
        flow.append(_info_card(rows, styles, tint))
        flow.append(Spacer(1, 5 * mm))

    itinerary_text = proposal.get("itinerary_text")
    if itinerary_text:
        flow.append(_section_heading("calendar", "Day-by-day plan", accent, styles))
        flow.append(Spacer(1, 2 * mm))
        flow.extend(_markdown_to_flowables(itinerary_text, styles, accent))

    painter = _make_page_painter(
        agency_name=agency.get("name") or "Your Travel Agency", contact_line=contact_line,
        accent=brand, logo_reader=logo_reader, planner_url=planner_url,
    )
    doc.build(flow, onFirstPage=painter, onLaterPages=painter)
    return buf.getvalue()
