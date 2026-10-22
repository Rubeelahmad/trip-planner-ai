"use client";

/**
 * Shared bits for the Bookings / Invoices tables: status wording and tones, money and date helpers, invoice-link helpers.
 * All user-visible wording for these tables lives in this file and in the three table/drawer components (English only for
 * now, kept in one place per component so it can be moved into the translation files later).
 *
 * Payment, supplier and refund are three SEPARATE statuses and are never merged into one badge.
 */
import { Badge, type BadgeTone } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { tripDateRange } from "@/components/agency/insights/shared";
import { API_BASE_URL } from "@/lib/api";
import {
  bookingsApi,
  type BookingProduct,
  type BookingRefundStatus,
  type BookingRow,
  type BookingTableChannel,
  type InvoiceLink,
  type InvoiceStatus,
  type PaymentStatus,
  type SupplierStatus,
} from "@/lib/bookingsApi";
import type { CustomerRefundStatus } from "@/lib/b2bApi";
import { formatMoney } from "@/lib/format";
import { financeApi } from "@/lib/financeApi";
import { useApi } from "@/lib/useApi";

export type BookingsMode = "agency" | "admin";
type Meta = { label: string; tone: BadgeTone };

export const PAYMENT_META: Record<PaymentStatus, Meta> = {
  awaiting_payment: { label: "Awaiting payment", tone: "neutral" },
  processing: { label: "Payment processing", tone: "info" },
  succeeded: { label: "Paid", tone: "success" },
  failed: { label: "Payment failed", tone: "danger" },
  expired: { label: "Payment expired", tone: "neutral" },
};

export const SUPPLIER_META: Record<SupplierStatus, Meta> = {
  pending: { label: "Supplier pending", tone: "neutral" },
  confirmed: { label: "Confirmed", tone: "success" },
  failed: { label: "Supplier failed", tone: "danger" },
  on_hold: { label: "On hold", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  manual_review: { label: "Manual review", tone: "warning" },
};

export const REFUND_META: Record<BookingRefundStatus, Meta> = {
  none: { label: "No refund", tone: "neutral" },
  requested: { label: "Refund requested", tone: "warning" },
  under_review: { label: "Refund under review", tone: "warning" },
  approved: { label: "Refund approved", tone: "info" },
  processing: { label: "Refunding", tone: "info" },
  partially_refunded: { label: "Partially refunded", tone: "brand" },
  refunded: { label: "Refunded", tone: "brand" },
  rejected: { label: "Refund rejected", tone: "neutral" },
  failed: { label: "Refund failed", tone: "danger" },
};

export const REFUND_REQUEST_META: Record<CustomerRefundStatus, Meta> = {
  requested: { label: "Requested", tone: "warning" },
  under_review: { label: "Under review", tone: "warning" },
  needs_info: { label: "Needs information", tone: "info" },
  approved: { label: "Approved", tone: "info" },
  processing: { label: "Refunding", tone: "info" },
  succeeded: { label: "Refunded", tone: "success" },
  rejected: { label: "Rejected", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export const INVOICE_STATUS_META: Record<InvoiceStatus, Meta> = {
  issued: { label: "Issued", tone: "success" },
  partially_refunded: { label: "Partially refunded", tone: "warning" },
  refunded: { label: "Refunded", tone: "brand" },
  void: { label: "Void", tone: "neutral" },
};

export const PRODUCT_LABEL: Record<BookingProduct, string> = { flight: "Flight", hotel: "Hotel", combined: "Flight + hotel" };
export const CHANNEL_LABEL: Record<BookingTableChannel, string> = {
  main_site: "Main website",
  agency_site: "Agency website",
  whatsapp: "WhatsApp",
  dashboard: "Dashboard",
};

export function PaymentBadge({ status }: { status: PaymentStatus }) {
  const m = PAYMENT_META[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={m.tone}>{m.label}</Badge>;
}
export function SupplierBadge({ status }: { status: SupplierStatus }) {
  const m = SUPPLIER_META[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={m.tone}>{m.label}</Badge>;
}
export function RefundBadge({ status }: { status: BookingRefundStatus }) {
  if (status === "none") return <span className="text-xs text-muted">No refund</span>;
  const m = REFUND_META[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={m.tone}>{m.label}</Badge>;
}
export function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  const m = INVOICE_STATUS_META[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

// --- formatting ------------------------------------------------------------------------------------

export const money = (minor: number | null | undefined, currency: string) => formatMoney(minor ?? 0, currency || "USD");

/** 150 -> "1.5%", 200 -> "2%". */
export function bpsLabel(bps: number | null | undefined): string {
  const n = (bps ?? 0) / 100;
  return `${Number.isInteger(n) ? n : n.toFixed(2).replace(/0+$/, "")}%`;
}

const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

/** What the booking is for and when, read from the free-form `details` the backend stores per product. */
export function travelSummary(b: Pick<BookingRow, "product" | "details">): { title: string; dates: string | null } {
  const d = b.details ?? {};
  const route = text(d.origin) && text(d.destination) ? `${text(d.origin)} → ${text(d.destination)}` : "";
  const stay = [text(d.hotel_name), text(d.city)].filter(Boolean).join(" · ");
  const flightDates = tripDateRange(text(d.departure_date) || null, text(d.return_date) || null);
  const stayDates = tripDateRange(text(d.check_in) || null, text(d.check_out) || null);
  const title = [route, stay].filter(Boolean).join("  |  ") || PRODUCT_LABEL[b.product] || "—";
  const dates = [flightDates, stayDates].filter(Boolean).join("  |  ");
  return { title, dates: dates || null };
}

// --- invoice links -----------------------------------------------------------------------------------

export const mintInvoiceLink = (mode: BookingsMode, invoiceId: number): Promise<InvoiceLink> =>
  mode === "admin" ? bookingsApi.adminInvoiceLink(invoiceId) : bookingsApi.agencyInvoiceLink(invoiceId);

/** The backend returns a path, or an absolute URL when PUBLIC_API_BASE_URL is configured: accept both. */
export const invoiceUrl = (link: InvoiceLink): string => (/^https?:\/\//i.test(link.url) ? link.url : `${API_BASE_URL}${link.url}`);

/** Opens the invoice PDF in a new tab. The tab is opened synchronously (inside the click) so popup blockers allow it,
 * then pointed at the signed link once it has been minted; it is closed again if minting fails. */
export async function openInvoiceInNewTab(mode: BookingsMode, invoiceId: number): Promise<void> {
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  try {
    const url = invoiceUrl(await mintInvoiceLink(mode, invoiceId));
    if (tab) tab.location.href = url;
    else window.open(url, "_blank", "noopener");
  } catch (e) {
    tab?.close();
    toast.error(e instanceof Error ? e.message : "Couldn't open the invoice. Please try again.");
  }
}

// --- agency filter options (Super Admin) ---------------------------------------------------------------

/** Agencies for the admin filter dropdown. A no-op (resolves to an empty list) in agency mode. */
export function useAgencyOptions(mode: BookingsMode) {
  const res = useApi(async () => (mode === "admin" ? (await financeApi.agencies()).agencies.map((a) => ({ id: a.id, name: a.name })) : []), [mode]);
  return res.data ?? [];
}
