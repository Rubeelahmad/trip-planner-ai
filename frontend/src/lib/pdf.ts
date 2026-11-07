/** Client-side PDF export for a trip's flights/hotels/weather/itinerary —
 * generated entirely in the browser (jsPDF), no backend round-trip. Uses
 * vector-drawn icon badges and accent lining throughout instead of raster
 * photos, so it always renders identically with no network dependency. */
import { jsPDF } from "jspdf";
import { flattenStrayTables, looksLikeStructuredItinerary, parseItinerary } from "@/lib/itinerary";
import type { TripData, TripRequestData } from "@/lib/chatApi";
import { formatPrice as formatPriceRaw } from "@/lib/format";

type PriceFormatter = (amount: number | string | null | undefined, currency?: string) => string;

const BRAND: [number, number, number] = [214, 19, 108];
const BRAND_DARK: [number, number, number] = [176, 14, 88];
const ACCENT: [number, number, number] = [255, 138, 61];
const INK: [number, number, number] = [26, 18, 32];
const MUTED: [number, number, number] = [107, 93, 104];
const LINE: [number, number, number] = [235, 222, 229];
const WHITE: [number, number, number] = [255, 255, 255];

type IconType = "flight" | "hotel" | "weather" | "budget" | "itinerary" | "note";

function pickLabels(item: unknown): string[] {
  const labels = (item as { labels?: unknown } | null)?.labels;
  return Array.isArray(labels) ? (labels as string[]) : [];
}

/** jsPDF's built-in fonts only support the WinAnsi/Latin-1 range — a
 * character outside that (emoji, but also plenty of "smart typography"
 * punctuation like a non-breaking hyphen) doesn't just fail to render, it
 * can corrupt the surrounding text into garbage bytes. The itinerary
 * prompt now asks the model to stick to plain ASCII, but this is the
 * safety net: normalize known typographic punctuation to its ASCII
 * equivalent, then hard-drop anything else that isn't printable ASCII or
 * Latin-1 (which still covers accented city/hotel names) — rather than
 * trying to guess exactly which extra codepoints jsPDF's font table
 * happens to support. */
function sanitizePdfText(text: string): string {
  return text
    .replace(/[‐-―−]/g, "-") // hyphen/dash variants
    .replace(/[‘’‚‛]/g, "'") // single-quote variants
    .replace(/[“”„‟]/g, '"') // double-quote variants
    .replace(/…/g, "...") // ellipsis
    .replace(/€/g, "EUR ") // currency symbols outside Latin-1 would otherwise vanish, leaving a bare number
    .replace(/₹/g, "INR ")
    .replace(/₺/g, "TRY ")
    .replace(/₪/g, "ILS ")
    .replace(/₩/g, "KRW ")
    .replace(/฿/g, "THB ")
    .replace(/₫/g, "VND ")
    .replace(/₽/g, "RUB ")
    .replace(/[→⇒]/g, "->") // rightward arrows (e.g. "Islamabad -> Murree")
    .replace(/[  ]/g, " ") // non-breaking / narrow no-break space
    .replace(/[^\t\n\r\x20-\x7E¡-ÿ•°]/gu, "") // drop everything else non-Latin1
    .replace(/[ \t]{2,}/g, " ");
}

/** Markdown-to-plain-text for a section body destined for the PDF (which
 * has no markdown renderer of its own). Table/`<br>` cleanup is shared
 * with the web view via `flattenStrayTables` — idempotent, so this is
 * harmless to apply even to text that already went through it once inside
 * `parseItinerary`. */
function stripMarkdown(text: string): string {
  return sanitizePdfText(
    flattenStrayTables(text)
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/\*(.*?)\*/g, "$1")
      .replace(/_{1,2}(.*?)_{1,2}/g, "$1")
      .replace(/`{1,3}(.*?)`{1,3}/g, "$1")
      .replace(/^\s*[-*]\s+/gm, "• ")
      .replace(/^#{1,6}\s*/gm, "")
      .trim()
  );
}

function conditionIcon(condition: string): "sun" | "cloud" | "rain" | "storm" | "snow" {
  const c = condition.toLowerCase();
  if (c.includes("thunder")) return "storm";
  if (c.includes("snow")) return "snow";
  if (c.includes("rain") || c.includes("drizzle") || c.includes("shower")) return "rain";
  if (c.includes("clear")) return "sun";
  return "cloud";
}

class PdfBuilder {
  doc: jsPDF;
  y: number;
  readonly marginX = 48;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly contentWidth: number;

  constructor() {
    this.doc = new jsPDF({ unit: "pt", format: "a4" });
    this.pageWidth = this.doc.internal.pageSize.getWidth();
    this.pageHeight = this.doc.internal.pageSize.getHeight();
    this.contentWidth = this.pageWidth - this.marginX * 2;
    this.y = this.marginX;
  }

  ensureSpace(height: number) {
    if (this.y + height > this.pageHeight - 56) {
      this.doc.addPage();
      this.y = this.marginX;
    }
  }

  /** Small colored circle with a simple vector glyph inside — stands in
   * for a photo/icon image without any network dependency or broken-image
   * risk in the exported file. */
  iconBadge(cx: number, cy: number, r: number, type: IconType, color: [number, number, number] = BRAND) {
    this.doc.setFillColor(...color);
    this.doc.circle(cx, cy, r, "F");
    this.doc.setFillColor(...WHITE);
    this.doc.setDrawColor(...WHITE);
    switch (type) {
      case "flight":
        this.doc.triangle(cx - r * 0.5, cy - r * 0.4, cx - r * 0.5, cy + r * 0.4, cx + r * 0.65, cy, "F");
        this.doc.setLineWidth(0.6);
        this.doc.line(cx - r * 0.5, cy, cx - r * 1.05, cy, "S");
        break;
      case "hotel":
        this.doc.roundedRect(cx - r * 0.55, cy - r * 0.4, r * 1.1, r * 0.85, 0.8, 0.8, "F");
        this.doc.setFillColor(...color);
        this.doc.rect(cx - r * 0.3, cy - r * 0.15, r * 0.22, r * 0.22, "F");
        this.doc.rect(cx + r * 0.08, cy - r * 0.15, r * 0.22, r * 0.22, "F");
        break;
      case "weather":
        this.doc.circle(cx, cy, r * 0.45, "F");
        break;
      case "budget":
        this.doc.setTextColor(...WHITE);
        this.doc.setFont("helvetica", "bold");
        this.doc.setFontSize(r * 1.25);
        this.doc.text("$", cx, cy, { align: "center", baseline: "middle" });
        this.doc.setTextColor(...INK);
        break;
      case "itinerary":
        this.doc.roundedRect(cx - r * 0.5, cy - r * 0.55, r, r * 0.3, 0.6, 0.6, "F");
        this.doc.roundedRect(cx - r * 0.5, cy - r * 0.1, r, r * 0.55, 0.6, 0.6, "F");
        break;
      case "note":
        this.doc.circle(cx, cy, r * 0.12, "F");
        this.doc.setLineWidth(1.1);
        this.doc.line(cx, cy - r * 0.05, cx, cy + r * 0.45, "S");
        break;
    }
  }

  /** Numbered day badge for itinerary entries — mirrors the web UI's day
   * circle. */
  dayBadge(cx: number, cy: number, r: number, num: number) {
    this.doc.setFillColor(...BRAND);
    this.doc.circle(cx, cy, r, "F");
    this.doc.setTextColor(...WHITE);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(r * 1.1);
    this.doc.text(String(num), cx, cy, { align: "center", baseline: "middle" });
    this.doc.setTextColor(...INK);
  }

  /** Vertical accent bar down the left of whatever `render` draws — the
   * document's recurring "lining" motif. Safely skipped if the content
   * crossed a page break (start/end no longer on the same page). */
  withAccentBar(color: [number, number, number], render: () => void) {
    const startY = this.y;
    const startPage = this.doc.getCurrentPageInfo().pageNumber;
    render();
    const endPage = this.doc.getCurrentPageInfo().pageNumber;
    if (endPage === startPage && this.y > startY) {
      this.doc.setFillColor(...color);
      this.doc.rect(this.marginX - 14, startY - 12, 2.4, this.y - startY + 2, "F");
    }
  }

  sectionHeader(title: string, type: IconType) {
    this.ensureSpace(30);
    const badgeR = 10;
    this.iconBadge(this.marginX + badgeR, this.y + badgeR - 4, badgeR, type);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(13.5);
    this.doc.setTextColor(...INK);
    this.doc.text(sanitizePdfText(title), this.marginX + badgeR * 2 + 8, this.y + badgeR + 1);
    this.y += badgeR * 2 + 6;
    this.doc.setDrawColor(...BRAND);
    this.doc.setLineWidth(1.1);
    this.doc.line(this.marginX, this.y, this.pageWidth - this.marginX, this.y);
    this.y += 14;
  }

  subheading(text: string) {
    if (!text.trim()) return;
    this.ensureSpace(18);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(11);
    this.doc.setTextColor(...INK);
    this.doc.text(sanitizePdfText(text), this.marginX, this.y);
    this.y += 16;
  }

  body(text: string, opts: { muted?: boolean } = {}) {
    const clean = sanitizePdfText(text);
    if (!clean.trim()) return;
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(10);
    this.doc.setTextColor(...(opts.muted ? MUTED : INK));
    const lines: string[] = this.doc.splitTextToSize(clean, this.contentWidth - 14);
    for (const line of lines) {
      this.ensureSpace(14);
      this.doc.text(line, this.marginX, this.y);
      this.y += 14;
    }
  }

  /** A day's card: a light tinted background panel (height computed up
   * front, so the fill can be painted before the text sits on top of it)
   * behind the numbered day badge, title, and body copy. */
  dayPanel(dayNumber: number, title: string, bodyText: string) {
    const clean = sanitizePdfText(bodyText);
    const indent = 26;
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(10);
    const lines: string[] = clean.trim() ? this.doc.splitTextToSize(clean, this.contentWidth - indent - 24) : [];
    const headerH = 26;
    const bodyH = lines.length * 14;
    const panelH = headerH + bodyH + 12;

    this.ensureSpace(panelH + 8);
    const panelY = this.y;
    this.doc.setFillColor(253, 240, 246);
    this.doc.roundedRect(this.marginX - 8, panelY - 6, this.contentWidth + 16, panelH, 8, 8, "F");

    this.dayBadge(this.marginX + 9, panelY + 10, 10, dayNumber);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(11);
    this.doc.setTextColor(...INK);
    this.doc.text(sanitizePdfText(title) || "Plans", this.marginX + indent, panelY + 13);

    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(10);
    this.doc.setTextColor(...INK);
    let ty = panelY + headerH;
    for (const line of lines) {
      this.doc.text(line, this.marginX + indent, ty);
      ty += 14;
    }
    this.y = panelY + panelH + 10;
  }

  /** Small rounded pill, e.g. "Cheapest" / "Fastest" / "Top rated". */
  pill(x: number, y: number, text: string, color: [number, number, number]): number {
    const clean = sanitizePdfText(text);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(7.5);
    const w = this.doc.getTextWidth(clean) + 10;
    this.doc.setFillColor(...color);
    this.doc.roundedRect(x, y - 8, w, 12, 6, 6, "F");
    this.doc.setTextColor(...WHITE);
    this.doc.text(clean, x + w / 2, y - 2, { align: "center" });
    this.doc.setTextColor(...INK);
    return w;
  }

  /** 1–5 rating drawn as filled/outline dots — reliable across the base
   * PDF fonts (no star glyph support to depend on). */
  ratingDots(x: number, y: number, rating: number) {
    const rounded = Math.round(rating);
    for (let i = 0; i < 5; i++) {
      const cx = x + i * 9;
      if (i < rounded) {
        this.doc.setFillColor(...ACCENT);
        this.doc.circle(cx, y, 2.6, "F");
      } else {
        this.doc.setDrawColor(...LINE);
        this.doc.setLineWidth(0.6);
        this.doc.circle(cx, y, 2.6, "S");
      }
    }
  }

  spacer(h = 8) {
    this.y += h;
  }

  rule() {
    this.ensureSpace(14);
    this.doc.setDrawColor(...LINE);
    this.doc.setLineWidth(0.75);
    this.doc.line(this.marginX, this.y, this.pageWidth - this.marginX, this.y);
    this.y += 14;
  }

  /** Draws the footer + page number on every page. Call once, last. */
  paintFooters(brandName: string, contact: string, prepared: string) {
    const pageCount = this.doc.getNumberOfPages();
    for (let p = 1; p <= pageCount; p++) {
      this.doc.setPage(p);
      this.doc.setDrawColor(...BRAND);
      this.doc.setLineWidth(1);
      this.doc.line(this.marginX, this.pageHeight - 50, this.pageWidth - this.marginX, this.pageHeight - 50);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8.5);
      this.doc.setTextColor(...INK);
      this.doc.text(sanitizePdfText(brandName), this.marginX, this.pageHeight - 36);
      this.doc.setFont("helvetica", "normal");
      this.doc.setTextColor(...MUTED);
      if (contact) this.doc.text(sanitizePdfText(contact), this.marginX, this.pageHeight - 25);
      this.doc.setFontSize(7.5);
      this.doc.text(`Prepared ${prepared}. Prices are indicative and subject to availability until booked.`, this.marginX, this.pageHeight - 14);
      this.doc.setFontSize(8.5);
      this.doc.text(`Page ${p} of ${pageCount}`, this.pageWidth - this.marginX, this.pageHeight - 36, { align: "right" });
    }
  }

  /** A row of labelled facts in one soft panel ("Trip at a glance"). */
  glance(cells: { label: string; value: string }[]) {
    const h = 48;
    this.ensureSpace(h + 14);
    const y = this.y;
    this.doc.setFillColor(253, 240, 246);
    this.doc.roundedRect(this.marginX - 8, y - 6, this.contentWidth + 16, h, 8, 8, "F");
    const colW = (this.contentWidth + 16) / cells.length;
    cells.forEach((cell, i) => {
      const x = this.marginX - 8 + i * colW + 14;
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(7.5);
      this.doc.setTextColor(...MUTED);
      this.doc.text(cell.label.toUpperCase(), x, y + 8);
      this.doc.setFontSize(10);
      this.doc.setTextColor(...INK);
      const value = sanitizePdfText(cell.value);
      this.doc.text(this.doc.splitTextToSize(value, colW - 20)[0] ?? "", x, y + 26);
    });
    this.y = y + h + 12;
  }

  /** The cost summary: one row per picked item, a muted line for a skipped one, and a total only when it can be added honestly. */
  costTable(rows: { label: string; value: string; muted?: boolean }[], total: string | null) {
    this.ensureSpace(rows.length * 22 + (total ? 34 : 14));
    for (const row of rows) {
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(10.5);
      this.doc.setTextColor(...(row.muted ? MUTED : INK));
      this.doc.text(sanitizePdfText(row.label), this.marginX, this.y);
      this.doc.setFont("helvetica", row.muted ? "italic" : "bold");
      this.doc.text(sanitizePdfText(row.value), this.pageWidth - this.marginX, this.y, { align: "right" });
      this.y += 8;
      this.doc.setDrawColor(...LINE);
      this.doc.setLineWidth(0.5);
      this.doc.line(this.marginX, this.y, this.pageWidth - this.marginX, this.y);
      this.y += 14;
    }
    if (total) {
      this.doc.setFillColor(...BRAND);
      this.doc.roundedRect(this.marginX - 8, this.y - 12, this.contentWidth + 16, 26, 6, 6, "F");
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(11.5);
      this.doc.setTextColor(...WHITE);
      this.doc.text("Estimated total", this.marginX + 4, this.y + 5);
      this.doc.text(sanitizePdfText(total), this.pageWidth - this.marginX - 4, this.y + 5, { align: "right" });
      this.doc.setTextColor(...INK);
      this.y += 30;
    }
  }

  /** Weather-condition glyph, shape-differentiated (not just recolored) so
   * sun/cloud/rain/snow/storm read distinctly even in grayscale print. */
  weatherIcon(cx: number, cy: number, r: number, kind: "sun" | "cloud" | "rain" | "storm" | "snow", color: [number, number, number]) {
    this.doc.setFillColor(...color);
    this.doc.circle(cx, cy, r, "F");
    this.doc.setDrawColor(...WHITE);
    this.doc.setFillColor(...WHITE);
    if (kind === "sun") {
      this.doc.circle(cx, cy, r * 0.42, "F");
      this.doc.setLineWidth(0.9);
      for (let i = 0; i < 8; i++) {
        const angle = (Math.PI / 4) * i;
        const x1 = cx + Math.cos(angle) * r * 0.6;
        const y1 = cy + Math.sin(angle) * r * 0.6;
        const x2 = cx + Math.cos(angle) * r * 0.82;
        const y2 = cy + Math.sin(angle) * r * 0.82;
        this.doc.line(x1, y1, x2, y2, "S");
      }
      return;
    }
    // cloud / rain / storm / snow all share a puff-cloud base
    this.doc.circle(cx - r * 0.22, cy + r * 0.05, r * 0.32, "F");
    this.doc.circle(cx + r * 0.15, cy - r * 0.05, r * 0.38, "F");
    this.doc.roundedRect(cx - r * 0.45, cy + r * 0.02, r * 0.9, r * 0.32, r * 0.15, r * 0.15, "F");
    if (kind === "rain" || kind === "storm") {
      this.doc.setLineWidth(1);
      this.doc.line(cx - r * 0.2, cy + r * 0.5, cx - r * 0.32, cy + r * 0.75, "S");
      this.doc.line(cx + r * 0.15, cy + r * 0.5, cx + r * 0.03, cy + r * 0.75, "S");
    }
    if (kind === "snow") {
      this.doc.circle(cx - r * 0.2, cy + r * 0.62, 0.9, "F");
      this.doc.circle(cx + r * 0.15, cy + r * 0.62, 0.9, "F");
    }
    if (kind === "storm") {
      this.doc.setFillColor(...ACCENT);
      this.doc.triangle(cx + r * 0.02, cy + r * 0.5, cx - r * 0.12, cy + r * 0.8, cx + r * 0.05, cy + r * 0.7, "F");
    }
  }
}

function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function buildTripPdf({
  tripRequest,
  data,
  itinerary,
  travelerName,
  formatPrice = formatPriceRaw,
  brand,
}: {
  tripRequest?: TripRequestData | null;
  data?: TripData | null;
  itinerary?: string | null;
  travelerName?: string | null;
  /** Defaults to the plain, unconverted formatter — pass useFormatPrice()'s
   * return value from the calling component to show prices in the
   * agency's display currency instead (see lib/useFormatPrice.ts). */
  formatPrice?: PriceFormatter;
  /** Whose plan this is: the agency's name and contact details on an agency site, Plan To Travel on the main site. */
  brand?: { name?: string | null; contact?: string[] };
}): jsPDF {
  const pdf = new PdfBuilder();
  const brandName = sanitizePdfText(brand?.name || "Plan To Travel");
  const contactLine = (brand?.contact ?? []).map((c) => sanitizePdfText(c)).filter(Boolean).join("   |   ");
  const prepared = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const destination = sanitizePdfText(tripRequest?.destination || "Your trip");
  const safeTravelerName = travelerName ? sanitizePdfText(travelerName) : null;

  // --- Cover band -----------------------------------------------------
  const bandHeight = safeTravelerName ? 104 : 88;
  pdf.doc.setFillColor(...BRAND);
  pdf.doc.rect(0, 0, pdf.pageWidth, bandHeight, "F");
  pdf.doc.setFillColor(...BRAND_DARK);
  pdf.doc.rect(0, bandHeight - 4, pdf.pageWidth, 4, "F");

  // Logo mark: a small pin-in-blob glyph echoing the app's own icon.
  const logoX = pdf.marginX + 11;
  const logoY = 30;
  pdf.doc.setFillColor(...WHITE);
  pdf.doc.circle(logoX, logoY, 11, "F");
  pdf.doc.setFillColor(...BRAND);
  pdf.doc.triangle(logoX - 4, logoY - 6, logoX - 4, logoY + 6, logoX + 6, logoY, "F");
  pdf.doc.setFillColor(...ACCENT);
  pdf.doc.circle(logoX + 8, logoY - 8, 1.6, "F");

  pdf.doc.setTextColor(...WHITE);
  pdf.doc.setFont("helvetica", "bold");
  pdf.doc.setFontSize(9.5);
  pdf.doc.text(brandName.toUpperCase().slice(0, 40), logoX + 18, logoY - 2);
  pdf.doc.setFont("helvetica", "normal");
  pdf.doc.setFontSize(7.5);
  pdf.doc.text("Personal trip plan", logoX + 18, logoY + 9);

  pdf.doc.setFont("helvetica", "bold");
  pdf.doc.setFontSize(21);
  pdf.doc.text(`Trip to ${destination}`, pdf.marginX, 62);

  pdf.doc.setFont("helvetica", "normal");
  pdf.doc.setFontSize(10);
  const subtitle = [
    tripRequest?.start_date && tripRequest?.end_date
      ? `${tripRequest.start_date} - ${tripRequest.end_date}`
      : null,
    tripRequest?.adults ? `${tripRequest.adults} traveler(s)` : null,
  ]
    .filter(Boolean)
    .join("      ");
  if (subtitle) pdf.doc.text(subtitle, pdf.marginX, 78);
  if (safeTravelerName) {
    pdf.doc.setFont("helvetica", "italic");
    pdf.doc.setFontSize(9.5);
    pdf.doc.text(`Prepared for ${safeTravelerName}`, pdf.marginX, 94);
  }

  pdf.doc.setTextColor(...INK);
  pdf.y = bandHeight + 26;

  // Trip at a glance: the facts and (only when it can be added honestly) the estimated total.
  const pickedFlight = data?.selected_flight ?? null;
  const pickedHotel = data?.selected_hotel ?? null;
  const picked = [pickedFlight, pickedHotel]
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .map((x) => ({ amount: Number(x.price), currency: x.currency || "USD" }))
    .filter((a) => Number.isFinite(a.amount));
  const sameCurrency = picked.length > 0 && picked.every((a) => a.currency === picked[0].currency);
  const totalLabel = sameCurrency ? formatPrice(picked.reduce((sum, a) => sum + a.amount, 0), picked[0].currency) : null;
  const nights =
    tripRequest?.start_date && tripRequest?.end_date
      ? Math.max(0, Math.round((new Date(tripRequest.end_date).getTime() - new Date(tripRequest.start_date).getTime()) / 86_400_000))
      : null;
  const dayFmt = (iso: string, year = false) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) });
  const rangeLabel =
    tripRequest?.start_date && tripRequest?.end_date
      ? `${dayFmt(tripRequest.start_date)} - ${dayFmt(tripRequest.end_date, true)}${nights ? ` (${nights}n)` : ""}`
      : "To be confirmed";
  pdf.glance([
    { label: "Destination", value: destination },
    { label: "Dates", value: rangeLabel },
    { label: "Travellers", value: tripRequest?.adults ? `${tripRequest.adults} adult${tripRequest.adults === 1 ? "" : "s"}` : "-" },
    { label: "Estimated total", value: totalLabel ? sanitizePdfText(totalLabel) : picked.length ? "See cost summary" : "Not priced" },
  ]);

  // --- Flights ----------------------------------------------------------
  // Only the flight the traveler picked: a skipped flight must not reappear here as a list of options with prices.
  const offers = data?.selected_flight ? [data.selected_flight] : [];
  if (offers.length > 0) {
    pdf.sectionHeader("Your flight", "flight");
    pdf.withAccentBar(BRAND, () => {
      offers.slice(0, 6).forEach((offer) => {
        const labels = pickLabels(offer);
        const amount = Number(offer.price);
        const priceLabel = sanitizePdfText(
          Number.isNaN(amount) ? `${offer.currency} ${offer.price}` : formatPrice(amount, offer.currency)
        );
        pdf.doc.setFont("helvetica", "bold");
        pdf.doc.setFontSize(13);
        pdf.doc.setTextColor(...INK);
        pdf.doc.text(priceLabel, pdf.marginX, pdf.y);
        let px = pdf.marginX + pdf.doc.getTextWidth(priceLabel) + 10;
        labels.forEach((label) => {
          px += pdf.pill(px, pdf.y, label, label === "Cheapest" ? [22, 163, 74] : ACCENT) + 5;
        });
        pdf.y += 10;
        pdf.body(offer.itineraries.length > 1 ? "Round-trip" : "One-way", { muted: true });
        offer.itineraries.forEach((itin) => {
          itin.segments.forEach((seg) => {
            pdf.body(`${seg.from} -> ${seg.to}   ${seg.carrier}${seg.flight_number}   ${formatClockTime(seg.departure)}`, {
              muted: true,
            });
          });
        });
        pdf.spacer(10);
      });
    });
    pdf.rule();
  }

  // --- Hotels -------------------------------------------------------------
  // Only the hotel the traveler picked (see the flights note above).
  const hotels = data?.selected_hotel ? [data.selected_hotel] : [];
  if (hotels.length > 0) {
    pdf.sectionHeader("Your hotel", "hotel");
    pdf.withAccentBar(BRAND, () => {
      hotels.slice(0, 8).forEach((hotel) => {
        const labels = pickLabels(hotel);
        const hotelName = sanitizePdfText(hotel.name);
        pdf.doc.setFont("helvetica", "bold");
        pdf.doc.setFontSize(11.5);
        pdf.doc.setTextColor(...INK);
        pdf.doc.text(hotelName, pdf.marginX, pdf.y);
        let px = pdf.marginX + pdf.doc.getTextWidth(hotelName) + 10;
        labels.forEach((label) => {
          px += pdf.pill(px, pdf.y, label, label === "Cheapest" ? [22, 163, 74] : ACCENT) + 5;
        });
        pdf.y += 12;
        const rating = hotel.rating ? parseFloat(hotel.rating) : null;
        if (rating && !Number.isNaN(rating)) {
          pdf.ratingDots(pdf.marginX, pdf.y - 3, rating);
          pdf.y += 10;
        }
        const hotelAmount = hotel.price ? Number(hotel.price) : null;
        const hotelPriceLabel =
          hotelAmount !== null && !Number.isNaN(hotelAmount)
            ? formatPrice(hotelAmount, hotel.currency || "USD")
            : hotel.price
              ? `${hotel.currency ?? ""} ${hotel.price}`.trim()
              : null;
        const line = [hotel.room_type, hotelPriceLabel].filter(Boolean).join("   ");
        pdf.body(line, { muted: true });
        pdf.spacer(10);
      });
    });
    pdf.rule();
  }

  // --- Cost summary: only what the traveller picked; a skipped flight or hotel adds nothing ----------------------------------------
  const wantsFlights = tripRequest?.wants_flights !== false;
  const wantsHotels = tripRequest?.wants_hotels !== false;
  const costRows: { label: string; value: string; muted?: boolean }[] = [];
  const money = (x: { price?: string | number | null; currency?: string | null }) => {
    const amount = Number(x.price);
    return Number.isNaN(amount) ? `${x.currency ?? ""} ${x.price ?? ""}`.trim() : formatPrice(amount, x.currency || "USD");
  };
  if (pickedFlight) costRows.push({ label: "Flight", value: money(pickedFlight) });
  else if (wantsFlights) costRows.push({ label: "Flight", value: "Skipped - not included", muted: true });
  if (pickedHotel) costRows.push({ label: "Hotel", value: money(pickedHotel) });
  else if (wantsHotels) costRows.push({ label: "Hotel", value: "Skipped - not included", muted: true });
  if (costRows.length > 0) {
    pdf.sectionHeader("Cost summary", "budget");
    pdf.costTable(costRows, picked.length > 0 ? totalLabel : null);
    if (picked.length > 1 && !sameCurrency) {
      pdf.body("The flight and hotel are priced in different currencies, so no combined total is shown.", { muted: true });
    }
    pdf.rule();
  }

  // --- Weather --------------------------------------------------------
  const days = data?.weather?.days ?? [];
  if (days.length > 0) {
    pdf.sectionHeader(data?.weather?.preview ? "Nearest forecast preview" : "Weather forecast", "weather");
    if (data?.weather?.note) {
      pdf.body(data.weather.note, { muted: true });
      pdf.spacer(6);
    }
    const cardW = 84;
    const cardH = 62;
    const gap = 8;
    const perRow = Math.max(1, Math.floor((pdf.contentWidth + gap) / (cardW + gap)));
    days.forEach((day, i) => {
      const col = i % perRow;
      if (col === 0) pdf.ensureSpace(cardH + 10);
      const x = pdf.marginX + col * (cardW + gap);
      const y = pdf.y;
      pdf.doc.setDrawColor(...LINE);
      pdf.doc.setLineWidth(0.75);
      pdf.doc.roundedRect(x, y, cardW, cardH, 5, 5, "S");

      pdf.doc.setFont("helvetica", "bold");
      pdf.doc.setFontSize(8.5);
      pdf.doc.setTextColor(...MUTED);
      const weekday = new Date(day.date).toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
      pdf.doc.text(weekday, x + cardW / 2, y + 13, { align: "center" });

      const icon = conditionIcon(day.condition);
      const iconColor: [number, number, number] = icon === "sun" ? ACCENT : icon === "rain" || icon === "storm" ? BRAND : [148, 163, 184];
      pdf.weatherIcon(x + cardW / 2, y + 27, 9, icon, iconColor);

      pdf.doc.setFont("helvetica", "bold");
      pdf.doc.setFontSize(10.5);
      pdf.doc.setTextColor(...INK);
      pdf.doc.text(`${Math.round(day.temp_max_c)}° / ${Math.round(day.temp_min_c)}°`, x + cardW / 2, y + 46, {
        align: "center",
      });

      pdf.doc.setFont("helvetica", "normal");
      pdf.doc.setFontSize(7);
      pdf.doc.setTextColor(...MUTED);
      const condensedCondition = day.condition.length > 14 ? day.condition.slice(0, 13) + "…" : day.condition;
      pdf.doc.text(condensedCondition, x + cardW / 2, y + 56, { align: "center" });

      if (col === perRow - 1 || i === days.length - 1) {
        pdf.y = y + cardH + 10;
      }
    });
    pdf.doc.setTextColor(...INK);
    pdf.rule();
  }

  // --- Itinerary --------------------------------------------------------
  if (itinerary && itinerary.trim()) {
    pdf.sectionHeader("Itinerary", "itinerary");
    const sections = parseItinerary(itinerary);
    if (looksLikeStructuredItinerary(sections)) {
      sections.forEach((s) => {
        if (s.kind === "intro") {
          pdf.body(stripMarkdown(s.body));
          pdf.spacer(6);
          return;
        }
        if (s.kind === "day" && s.dayNumber) {
          const title = (s.title ?? "").replace(/^day\s*\d+\s*[:\-–]?\s*/i, "") || "Plans";
          pdf.dayPanel(s.dayNumber, title, stripMarkdown(s.body));
          return;
        }
        pdf.subheading(s.title ?? "");
        pdf.withAccentBar(BRAND, () => pdf.body(stripMarkdown(s.body)));
        pdf.spacer(8);
      });
    } else {
      pdf.body(stripMarkdown(itinerary));
    }
  }

  pdf.paintFooters(brandName, contactLine, prepared);
  return pdf.doc;
}

/** Triggers the browser download and returns the same PDF as a Blob, so a
 * caller can also upload it to file storage (see publicApi.uploadItineraryPdf)
 * without generating it twice. */
export function downloadTripPdf(args: Parameters<typeof buildTripPdf>[0]): Blob {
  const doc = buildTripPdf(args);
  doc.save(`${tripPdfFilename(args.tripRequest)}`);
  return doc.output("blob");
}

export function tripPdfFilename(tripRequest?: TripRequestData | null): string {
  const slug = tripRequest?.destination?.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "trip";
  return `${slug}-itinerary.pdf`;
}

/** The same PDF as a Blob without downloading it, for "Email plan". */
export function tripPdfBlob(args: Parameters<typeof buildTripPdf>[0]): Blob {
  return buildTripPdf(args).output("blob");
}
