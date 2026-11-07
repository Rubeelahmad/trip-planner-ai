// Bookings, invoices / credit notes, commissions, refund policy: the client for app/platform/routers/bookings.py and
// commissions.py. Money is integer minor units (cents) everywhere: format with formatMoney(minor, currency) from lib/format.
import { authJson, json, publicJson, qs, type CustomerRefund } from "./b2bApi";

export type PaymentStatus = "awaiting_payment" | "processing" | "succeeded" | "failed" | "expired";
export type SupplierStatus = "pending" | "confirmed" | "failed" | "on_hold" | "cancelled" | "manual_review";
export type BookingRefundStatus =
  | "none" | "requested" | "under_review" | "approved" | "processing" | "partially_refunded" | "refunded" | "rejected" | "failed";
export type BookingProduct = "flight" | "hotel" | "combined";
export type BookingTableChannel = "main_site" | "agency_site" | "whatsapp" | "dashboard";
export type BookingSort = "created" | "total" | "paid" | "ref" | "customer" | "payment" | "supplier" | "refund";

export interface BookingRow {
  id: number;
  public_ref: string;            // "PTT-AB3X9KQ2"
  agency_id: number;
  agency_name: string;
  channel: BookingTableChannel;
  product: BookingProduct;
  currency: string;
  customer: { name: string | null; email: string | null; phone: string | null };
  /** Flight: origin, destination, departure_date, return_date, passengers. Hotel: hotel_name, city, check_in, check_out, adults. */
  details: Record<string, string | number | null | undefined>;
  supplier_reference: string | null;
  payment_status: PaymentStatus;
  supplier_status: SupplierStatus;
  refund_status: BookingRefundStatus;
  supplier_minor: number;
  agency_commission_bps: number;     // AGY-C %
  agency_commission_minor: number;
  platform_commission_bps: number;   // PLT-C %
  platform_commission_minor: number;
  /** What the agency owes Plan To Travel for this booking (not part of the traveller's total); 0 on bookings priced before the platform-fee model. */
  booked_by?: "customer" | "agency_staff";   // agency_staff: placed by the agency's own signed-in staff, so no agency markup
  calc_version: string;                // pricing version: 5 = the traveller pays the platform fee and the agency markup
  platform_fee_bps: number;
  platform_fee_minor: number;
  platform_fee_base_minor: number;
  tax_bps: number;
  tax_minor: number;
  payment_fee_minor: number;
  total_minor: number;               // what the customer was charged
  paid_minor: number;                // what has actually been collected
  refunded_minor: number;
  payment_reference: string | null;
  invoice_id: number | null;
  invoice_number: string | null;
  invoice_status: InvoiceStatus | null;
  credit_notes: number;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  payment_provider: string | null;
  policy_id: number | null;
  supplier: "duffel" | "duffel_stays" | "duffel+duffel_stays";
  /** What the booking earned the agency / was reversed by refunds: ledger figures, not cash. */
  agency_earned_minor: number;
  commission_reversed_minor: number;
  settlement_status: "none" | "unsettled" | "in_settlement" | "settled";
  /** The quote's snapshot: policy, commission base, quote times, offer reference, validation. */
  /** Super Admin only. */
  pricing?: Record<string, unknown>;
  /** Super Admin responses only: */
  is_platform_owned?: boolean;
  net_revenue_minor?: number;        // the platform's own revenue on this booking after refunds
  platform_earned_minor?: number;
  supplier_commission_estimated_minor?: number | null;   // hotel supplier commission, estimated: never counted as cash
  supplier_commission_actual_minor?: number | null;      // confirmed by the supplier
  outstanding_minor?: number;        // charged but not collected yet
}

export type InvoiceStatus = "issued" | "partially_refunded" | "refunded" | "void";

export interface InvoiceRow {
  id: number;
  invoice_number: string;            // "INV-2026-000001" or "CN-2026-000001"
  kind: "invoice" | "credit_note";
  status: InvoiceStatus;
  currency: string;
  total_minor: number;
  issued_at: string;
  booking_id: number;
  booking_ref: string;
  agency_id: number;
  agency_name: string;
  payment_reference: string | null;
  customer: { name: string | null; email: string | null; phone: string | null };
  product: BookingProduct;
  related_invoice_id: number | null;
  related_invoice_number: string | null;
}

export interface BookingQuery {
  q?: string;
  payment_status?: PaymentStatus | "";
  supplier_status?: SupplierStatus | "";
  refund_status?: BookingRefundStatus | "";
  product?: BookingProduct | "";
  channel?: BookingTableChannel | "";
  settlement_status?: "none" | "unsettled" | "in_settlement" | "settled" | "";
  supplier?: "duffel" | "duffel_stays" | "";
  date_from?: string;                // YYYY-MM-DD
  date_to?: string;
  sort?: BookingSort;
  descending?: boolean;
  limit?: number;
  offset?: number;
  agency_id?: number;                // Super Admin only
}

export interface BookingDetail {
  booking: BookingRow;
  invoices: { id: number; invoice_number: string; kind: "invoice" | "credit_note"; status: InvoiceStatus; total_minor: number; currency: string; issued_at: string }[];
  refunds: CustomerRefund[];
  timeline: { id: number; event: string; actor_type: string; actor_id: number | null; detail: Record<string, unknown>; created_at: string; refund: string }[];
}

/** A short-lived signed link: open `API_BASE_URL + url` in a new tab (it expires in `expires_in_seconds`). */
export interface InvoiceLink {
  url: string;
  expires_in_seconds: number;
  invoice_number: string;
}

export interface MyBooking {
  reference: string;
  product: BookingProduct;
  currency: string;
  total_minor: number;
  paid_minor: number;
  refunded_minor: number;
  payment_status: PaymentStatus;
  supplier_status: SupplierStatus;
  refund_status: BookingRefundStatus;
  supplier_reference: string | null;
  details: Record<string, string | number | null | undefined>;
  created_at: string;
  invoices: { id: number; number: string; kind: "invoice" | "credit_note"; status: InvoiceStatus; issued_at: string }[];
  refunds: { reference: string; status: string; requested_cents: number; approved_cents: number | null; requested_at: string; review_due_at: string | null; note: string | null }[];
  can_request_refund: boolean;
}

export interface RefundPolicy {
  version: string;
  review_hours: number;
  summary: string;
  sections: { title: string; body: string }[];
}

const bookingQs = (p: BookingQuery) => qs({ ...p, descending: p.descending === undefined ? undefined : String(p.descending) });

export const bookingsApi = {
  // agency dashboard
  agencyBookings: (p: BookingQuery = {}) => authJson<{ total: number; items: BookingRow[] }>(`/api/agency/bookings-table${bookingQs(p)}`),
  agencyBooking: (id: number) => authJson<BookingDetail>(`/api/agency/bookings-table/${id}`),
  agencyInvoices: (p: { q?: string; kind?: "invoice" | "credit_note" | ""; status?: InvoiceStatus | ""; limit?: number; offset?: number } = {}) =>
    authJson<{ total: number; items: InvoiceRow[] }>(`/api/agency/booking-invoices${qs(p)}`),
  agencyInvoiceLink: (id: number) => authJson<InvoiceLink>(`/api/agency/booking-invoices/${id}/link`, { method: "POST" }),
  // super admin
  adminBookings: (p: BookingQuery = {}) => authJson<{ total: number; items: BookingRow[] }>(`/api/admin/bookings-table${bookingQs(p)}`),
  adminBooking: (id: number) => authJson<BookingDetail>(`/api/admin/bookings-table/${id}`),
  adminInvoices: (p: { q?: string; kind?: "invoice" | "credit_note" | ""; status?: InvoiceStatus | ""; agency_id?: number; limit?: number; offset?: number } = {}) =>
    authJson<{ total: number; items: InvoiceRow[] }>(`/api/admin/booking-invoices${qs(p)}`),
  adminInvoiceLink: (id: number) => authJson<InvoiceLink>(`/api/admin/booking-invoices/${id}/link`, { method: "POST" }),
  // customers (no login: proven by the transaction id + the booking's email)
  myBooking: (body: { transaction_id: string; email: string }) => publicJson<MyBooking>("/api/public/my-booking", { method: "POST", body: json(body) }),
  customerInvoiceLink: (body: { transaction_id: string; email: string; invoice_id: number }) =>
    publicJson<InvoiceLink>("/api/public/booking-invoices/link", { method: "POST", body: json(body) }),
  refundPolicy: () => publicJson<RefundPolicy>("/api/public/refund-policy"),
};
