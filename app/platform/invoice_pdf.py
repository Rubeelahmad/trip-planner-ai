"""Renders a booking invoice or credit note (a snapshot from invoices.py) as a premium, multi-page-safe A4 PDF.

Built with reportlab platypus so a long itinerary or terms block flows onto further pages: the line-item table repeats its
header row on every page, and each page carries the document number and "Page x of y" in the footer. The document is drawn only
from the stored snapshot, never from live data, so a re-download is identical to what was issued."""
import io
import re
from datetime import datetime

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import BaseDocTemplate, Frame, KeepTogether, PageTemplate, Paragraph, Spacer, Table, TableStyle

_INK = colors.HexColor("#111827")
_MUTED = colors.HexColor("#6b7280")
_LINE = colors.HexColor("#e5e7eb")
_SOFT = colors.HexColor("#f8fafc")
_MARGIN = 18 * mm
_BAND = 34 * mm

_UNICODE_ASCII = {"‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "--", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...", "→": "->", "•": "-", " ": " "}
_UNICODE_RE = re.compile("|".join(re.escape(k) for k in _UNICODE_ASCII))
_STATUS = {"issued": ("PAID", "#16a34a"), "partially_refunded": ("PARTLY REFUNDED", "#d97706"), "refunded": ("REFUNDED", "#dc2626"), "void": ("VOID", "#6b7280")}


def _t(value) -> str:
    text = _UNICODE_RE.sub(lambda m: _UNICODE_ASCII[m.group()], "" if value is None else str(value))
    text = text.encode("latin-1", "replace").decode("latin-1")
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _accent(snapshot: dict) -> colors.Color:
    try:
        return colors.HexColor((snapshot.get("seller") or {}).get("brand_color") or "#0f766e")
    except (ValueError, TypeError):
        return colors.HexColor("#0f766e")


def _styles():
    base = getSampleStyleSheet()
    n = base["Normal"]
    return {
        "body": ParagraphStyle("b", parent=n, fontSize=9.5, leading=13.5, textColor=_INK, alignment=TA_LEFT),
        "small": ParagraphStyle("s", parent=n, fontSize=8, leading=11, textColor=_MUTED),
        "label": ParagraphStyle("l", parent=n, fontSize=7.5, leading=10, textColor=_MUTED, fontName="Helvetica-Bold"),
        "bold": ParagraphStyle("bo", parent=n, fontSize=9.5, leading=13.5, textColor=_INK, fontName="Helvetica-Bold"),
        "right": ParagraphStyle("r", parent=n, fontSize=9.5, leading=13.5, textColor=_INK, alignment=TA_RIGHT),
        "right_bold": ParagraphStyle("rb", parent=n, fontSize=9.5, leading=13.5, textColor=_INK, alignment=TA_RIGHT, fontName="Helvetica-Bold"),
        "th": ParagraphStyle("th", parent=n, fontSize=8, leading=11, textColor=colors.white, fontName="Helvetica-Bold"),
        "th_r": ParagraphStyle("thr", parent=n, fontSize=8, leading=11, textColor=colors.white, fontName="Helvetica-Bold", alignment=TA_RIGHT),
        "h2": ParagraphStyle("h2", parent=n, fontSize=10.5, leading=14, textColor=_INK, fontName="Helvetica-Bold", spaceBefore=10, spaceAfter=3),
    }


def _fmt_date(value: str | None) -> str:
    if not value:
        return "-"
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).strftime("%d %b %Y")
    except ValueError:
        return str(value)


def render_invoice(invoice: dict) -> bytes:
    snap = invoice["snapshot"]
    is_credit = invoice["kind"] == "credit_note"
    accent = _accent(snap)
    st = _styles()
    number = invoice["invoice_number"]
    issued = invoice["issued_at"].strftime("%d %b %Y") if hasattr(invoice["issued_at"], "strftime") else _fmt_date(invoice["issued_at"])
    title = "CREDIT NOTE" if is_credit else "TAX INVOICE"
    label, stamp_hex = ("CREDIT NOTE", "#dc2626") if is_credit else _STATUS.get(invoice.get("status"), _STATUS["issued"])
    seller, customer, booking, payment = snap.get("seller") or {}, snap.get("customer") or {}, snap.get("booking") or {}, snap.get("payment") or {}

    def on_page(canvas: Canvas, doc) -> None:
        canvas.saveState()
        w, h = A4
        canvas.setFillColor(accent)
        canvas.rect(0, h - _BAND, w, _BAND, stroke=0, fill=1)
        canvas.setFillColor(colors.white)
        canvas.setFont("Helvetica-Bold", 17)
        canvas.drawString(_MARGIN, h - 15 * mm, _t(seller.get("name") or "Plan To Travel").replace("&amp;", "&"))
        canvas.setFont("Helvetica", 8.5)
        canvas.drawString(_MARGIN, h - 21 * mm, "Booked through Plan To Travel")
        canvas.setFont("Helvetica-Bold", 19)
        canvas.drawRightString(w - _MARGIN, h - 15 * mm, title)
        canvas.setFont("Helvetica", 9)
        canvas.drawRightString(w - _MARGIN, h - 21 * mm, number)
        canvas.setStrokeColor(_LINE)
        canvas.line(_MARGIN, 16 * mm, w - _MARGIN, 16 * mm)
        canvas.setFillColor(_MUTED)
        canvas.setFont("Helvetica", 7.5)
        canvas.drawString(_MARGIN, 11 * mm, f"{number}  |  Booking {booking.get('reference', '-')}  |  {issued}")
        canvas.restoreState()

    buf = io.BytesIO()
    doc = BaseDocTemplate(buf, pagesize=A4, leftMargin=_MARGIN, rightMargin=_MARGIN, topMargin=_BAND + 8 * mm, bottomMargin=22 * mm,
                          title=f"{title.title()} {number}", author=_t(seller.get("name") or "Plan To Travel"))
    frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="f", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([PageTemplate(id="p", frames=[frame], onPage=on_page)])
    width = doc.width

    P = lambda text, style="body": Paragraph(_t(text) if not str(text).startswith("<") else str(text), st[style])
    story: list = []

    # who / when / status
    left = [P("BILLED TO", "label"), P(customer.get("name") or "-", "bold"), P(customer.get("email") or "", "body"), P(customer.get("phone") or "", "body")]
    right = [P("ISSUED", "label"), P(issued, "bold"), Spacer(1, 3), P("BOOKING REFERENCE", "label"), P(booking.get("reference") or "-", "bold")]
    stamp = Table([[Paragraph(f'<font color="{stamp_hex}"><b>{_t(label)}</b></font>', ParagraphStyle("st", parent=st["body"], alignment=TA_RIGHT, fontSize=12))]], colWidths=[width * 0.3])
    stamp.setStyle(TableStyle([("RIGHTPADDING", (0, 0), (-1, -1), 0), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    head = Table([[left, right, stamp]], colWidths=[width * 0.4, width * 0.3, width * 0.3])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("LEFTPADDING", (0, 0), (0, 0), 0), ("RIGHTPADDING", (2, 0), (2, 0), 0)]))
    story += [head, Spacer(1, 4)]

    # the booking
    details = booking.get("details") or {}
    rows = [[P("PRODUCT", "label"), P((booking.get("product") or "").title() or "-", "body"), P("SUPPLIER REFERENCE", "label"), P(booking.get("supplier_reference") or "Pending confirmation", "body")]]
    if details.get("origin") or details.get("destination"):
        rows.append([P("ROUTE", "label"), P(f"{details.get('origin', '-')} to {details.get('destination', '-')}", "body"),
                     P("TRAVEL DATES", "label"), P(" - ".join(x for x in (details.get("departure_date"), details.get("return_date")) if x) or "-", "body")])
    if details.get("hotel_name"):
        rows.append([P("HOTEL", "label"), P(f"{details.get('hotel_name')}, {details.get('city', '')}".strip(", "), "body"),
                     P("STAY", "label"), P(" - ".join(x for x in (details.get("check_in"), details.get("check_out")) if x) or "-", "body")])
    info = Table(rows, colWidths=[width * 0.16, width * 0.34, width * 0.2, width * 0.3])
    info.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), _SOFT), ("BOX", (0, 0), (-1, -1), 0.5, _LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                              ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5), ("LEFTPADDING", (0, 0), (-1, -1), 7)]))
    story += [info, Spacer(1, 10)]

    # line items (the header repeats on every page)
    table_rows = [[P("Description", "th"), P("Rate", "th_r"), P("Amount", "th_r")]]
    for line in snap.get("lines") or []:
        rate = f"{line['rate_bps'] / 100:g}%" if line.get("rate_bps") else ""
        table_rows.append([P(line["description"]), P(rate, "right"), P(line["amount"], "right")])
    items = Table(table_rows, colWidths=[width * 0.62, width * 0.14, width * 0.24], repeatRows=1)
    items.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), accent), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LINEBELOW", (0, 1), (-1, -1), 0.4, _LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6), ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _SOFT]),
    ]))
    story.append(items)

    total_label = "Total refunded" if is_credit else "Total paid"
    total = Table([[P(total_label, "bold"), P(snap.get("total") or "-", "right_bold")]], colWidths=[width * 0.62, width * 0.38])
    total.setStyle(TableStyle([("LINEABOVE", (0, 0), (-1, 0), 1, accent), ("TOPPADDING", (0, 0), (-1, -1), 8), ("BACKGROUND", (0, 0), (-1, -1), colors.white)]))
    story += [Spacer(1, 4), total]

    # payment / refund facts
    story.append(P("Payment details", "h2"))
    facts = [[P("PAYMENT PROVIDER", "label"), P(payment.get("provider") or "-", "body"), P("TRANSACTION", "label"), P(payment.get("transaction_id") or "-", "body")]]
    if is_credit:
        facts.append([P("CREDITS INVOICE", "label"), P(snap.get("credits_invoice") or "-", "body"), P("REFUND REFERENCE", "label"), P(snap.get("refund_reference") or "-", "body")])
        facts.append([P("REFUNDED TO", "label"), P(payment.get("refunded_to") or "-", "body"), P("PROVIDER REFUND", "label"), P(payment.get("refund_id") or "Pending", "body")])
    else:
        facts.append([P("PAID", "label"), P(payment.get("paid") or "-", "body"), P("PAID ON", "label"), P(_fmt_date(payment.get("paid_at")), "body")])
    ft = Table(facts, colWidths=[width * 0.2, width * 0.3, width * 0.2, width * 0.3])
    ft.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    story.append(KeepTogether([ft]))

    # terms
    story.append(P("Cancellation and refund terms", "h2"))
    story.append(P(snap.get("terms") or "", "small"))
    contact = " | ".join(x for x in (seller.get("email"), seller.get("phone"), seller.get("website")) if x)
    if contact:
        story += [Spacer(1, 6), P(f"Questions about this document: {contact}", "small")]

    doc.build(story, canvasmaker=_numbered_canvas())
    return buf.getvalue()


def _numbered_canvas():
    """A canvas that knows the final page count, so every footer can say 'Page x of y'."""
    class NumberedCanvas(Canvas):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._saved: list[dict] = []

        def showPage(self):
            self._saved.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._saved)
            for state in self._saved:
                self.__dict__.update(state)
                self._fill_total(total)
                super().showPage()
            super().save()

        def _fill_total(self, total: int) -> None:
            self.setFillColor(_MUTED)
            self.setFont("Helvetica", 7.5)
            self.drawRightString(A4[0] - _MARGIN, 11 * mm, f"Page {self._pageNumber} of {total}")

    return NumberedCanvas
