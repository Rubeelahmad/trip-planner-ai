// Manage my booking: the client for app/platform/routers/manage_booking.py. A customer proves ownership with the booking reference, the e-mail on it
// and a one-time code; the pass they get is kept for this browser tab only (sessionStorage) and sent on every call. Money is integer minor units.
import { publicJson, qs } from "./b2bApi";

const KEY = "ptt_customer_pass";

export type BookingStatus = "upcoming" | "completed" | "cancelled" | "refund_processing" | "awaiting_payment";
export type BookingFilter = "all" | "upcoming" | "completed" | "cancelled" | "refund_processing" | "refund_completed";

export interface BookingSummary {
  reference: string;
  product: "flight" | "hotel" | "combined";
  status: BookingStatus;
  payment_status: string;
  supplier_status: string;
  refund_status: string;
  currency: string;
  total_minor: number;
  paid_minor: number;
  refunded_minor: number;
  booked_at: string;
  title: string;
  origin: string | null;
  destination: string | null;
  departure_date: string | null;
  return_date: string | null;
  hotel_name: string | null;
  city: string | null;
  check_in: string | null;
  check_out: string | null;
  travellers: number | null;
  brand: { name: string; is_main_site: boolean };
}

export interface BookingAction {
  action: "cancel";
  mode: "instant" | "request";
  label: string;
  reason?: string;
}

export interface BookingDetail extends BookingSummary {
  breakdown: { supplier_minor: number; agency_markup_minor: number; platform_fee_minor: number; tax_minor: number; payment_fee_minor: number; total_minor: number };
  refunds: { status: string; requested_minor: number; approved_minor: number | null; created_at: string }[];
  actions: BookingAction[];
  support: { email: string | null; phone: string | null };
}

export interface CancellationBreakdown {
  currency: string;
  method: "v5" | "proportional";
  supplier_paid_minor: number;
  supplier_refund_minor: number;
  supplier_penalty_minor: number;
  agency_markup_refund_minor: number;
  tax_refund_minor: number;
  platform_fee_retained_minor: number;
  payment_fee_retained_minor: number;
  customer_refund_minor: number;
  paid_minor: number;
}

export interface CancellationQuote {
  quote_token: string;
  expires_at: string;
  breakdown: CancellationBreakdown;
  notes: (string | null)[];
}

export interface CancellationResult {
  status: string | null;
  message: string;
  breakdown: CancellationBreakdown | null;
  refund_reference: string | null;
}

export function getPass(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function setPass(token: string | null) {
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    // private mode: the pass then lives only as long as the page
  }
}

function auth(): RequestInit {
  const token = getPass();
  return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
}
const json = (body: unknown) => JSON.stringify(body);
const post = (path: string, body: unknown, withPass = false) =>
  publicJson<never>(path, { method: "POST", headers: { "Content-Type": "application/json", ...((withPass ? auth().headers : {}) as Record<string, string>) }, body: json(body) });

export const manageApi = {
  requestCode: (reference: string, email: string) => post("/api/public/manage/code", { reference, email }) as Promise<{ ok: true; message: string }>,
  verify: (reference: string, email: string, code: string) => post("/api/public/manage/verify", { reference, email, code }) as Promise<{ token: string; expires_in: number }>,
  bookings: (status: BookingFilter = "all") => publicJson<{ items: BookingSummary[] }>(`/api/public/manage/bookings${qs({ status })}`, auth()),
  booking: (reference: string) => publicJson<BookingDetail>(`/api/public/manage/bookings/${encodeURIComponent(reference)}`, auth()),
  quote: (reference: string) => post(`/api/public/manage/bookings/${encodeURIComponent(reference)}/cancel/quote`, {}, true) as Promise<CancellationQuote>,
  confirm: (reference: string, quoteToken: string) =>
    post(`/api/public/manage/bookings/${encodeURIComponent(reference)}/cancel/confirm`, { quote_token: quoteToken }, true) as Promise<CancellationResult>,
  request: (reference: string, reason: string) =>
    post(`/api/public/manage/bookings/${encodeURIComponent(reference)}/cancel/request`, { reason }, true) as Promise<{ status: string; reference: string | null; message: string }>,
};
