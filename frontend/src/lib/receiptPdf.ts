import type { ReceiptData } from "@/lib/paymentResult";

const PINK: [number, number, number] = [233, 24, 90];
const INK: [number, number, number] = [28, 36, 49];
const MUTED: [number, number, number] = [107, 114, 128];
const LINE: [number, number, number] = [229, 231, 235];

/** jsPDF's built-in fonts only cover Latin-1; anything else would corrupt the text, so it is dropped. */
const safe = (s: string) => s.replace(/[^\x20-\x7e -ÿ]/g, "").trim();

/** A simple one-page receipt, generated in the browser (jsPDF is loaded only when someone asks for it). This is the
 * platform's own record of the purchase; the payment provider emails its own official receipt as well. */
export async function downloadReceiptPdf(r: ReceiptData): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const w = doc.internal.pageSize.getWidth();
  const m = 48;

  doc.setFillColor(...PINK);
  doc.rect(0, 0, w, 6, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.setTextColor(...INK);
  doc.text("Plan to ", m, 64);
  const planW = doc.getTextWidth("Plan to ");
  doc.setTextColor(...PINK);
  doc.text("Travel", m + planW, 64);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...MUTED);
  doc.text("PAYMENT RECEIPT", w - m, 56, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(safe(`No. ${r.receiptNo}`), w - m, 72, { align: "right" });

  doc.setDrawColor(...LINE);
  doc.line(m, 92, w - m, 92);

  let y = 124;
  const row = (label: string, value: string, bold = false) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text(label.toUpperCase(), m, y);
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(bold ? 14 : 11);
    doc.setTextColor(...INK);
    const lines = doc.splitTextToSize(safe(value) || "-", w - m * 2 - 150) as string[];
    doc.text(lines, m + 150, y);
    y += Math.max(26, lines.length * 16 + 10);
  };

  row("Date", r.date);
  row("Billed to", r.billedTo);
  row("Description", r.description);
  if (r.credits) row("Credits added", String(r.credits));
  if (r.reference) row("Reference", r.reference);
  row("Status", r.status);
  doc.line(m, y - 6, w - m, y - 6);
  y += 14;
  row("Amount paid", r.amount, true);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED);
  const note = "This receipt is a record of your purchase. Our payment provider, Paddle.com, is the merchant of record and has emailed its own tax invoice to you. Keep that email for your accounting.";
  doc.text(doc.splitTextToSize(note, w - m * 2) as string[], m, doc.internal.pageSize.getHeight() - 64);

  doc.save(`receipt-${safe(r.receiptNo).replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "payment"}.pdf`);
}
