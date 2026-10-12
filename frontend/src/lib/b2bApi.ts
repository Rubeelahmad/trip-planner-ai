/**
 * Typed client for the B2B platform API: dashboard auth, the agency
 * dashboard, the super-admin dashboard, and the public portal tabs
 * (flights / hotels / packages). Mirrors app/platform/routers/*.py.
 */
import { API_BASE_URL, ApiError, type FlightOfferOption, type HotelOfferOption } from "@/lib/api";
import type { TripRequestData } from "@/lib/chatApi";
import { tenantHeaders } from "@/lib/tenant";

// --- types ------------------------------------------------------------------

export type Role = "super_admin" | "agency_admin" | "agency_agent";
export type AgencyStatus = "pending" | "active" | "suspended";
export type BillingType = "monthly" | "annual" | "credits";
export type InvoiceStatus = "pending" | "paid" | "cancelled" | "refunded";
export type RefundRequestStatus = "pending" | "processing" | "refunded" | "rejected" | "failed" | "cancelled";
export type LeadStatus = "new" | "contacted" | "quoted" | "booked" | "lost";
export type PackageStatus = "pending" | "approved" | "rejected" | "removed";
export type PackageEffectiveStatus = "pending" | "live" | "scheduled" | "expired" | "rejected" | "removed";

/** Keys must match app/platform/deps.py's AGENCY_FEATURE_KEYS exactly —
 * the backend validator rejects any update whose keys don't match this
 * exact set, and also enforces each of these server-side (not just a
 * cosmetic show/hide), so adding a new one here means wiring a matching
 * `require_feature(ctx, "...")` call backend-side too. */
export const AGENCY_FEATURE_KEYS = ["plan_with_ai", "flights", "hotels", "packages", "popular_searches"] as const;
export type AgencyFeatureKey = (typeof AGENCY_FEATURE_KEYS)[number];
export type AgencyFeatures = Record<AgencyFeatureKey, boolean>;

export interface SessionUser {
  id: number;
  email: string;
  full_name: string;
  role: Role;
  agency_id: number | null;
  avatar_url: string | null;
  last_login_at: string | null;
  created_at: string;
}

export interface Agency {
  id: number;
  name: string;
  slug: string;
  contact_email: string;
  contact_phone: string | null;
  website: string | null;
  status: AgencyStatus;
  public_key: string;
  brand_color: string;
  logo_url: string | null;
  /** What language a first-time traveler sees on this agency's widget
   * before they've ever picked one themselves — settable here or by a
   * super admin (AdminAgencyUpdate); never auto-detected from the
   * visitor's own region. */
  default_language: "en" | "ar";
  /** Which traveler-facing sections of this agency's widget are turned
   * on — super-admin-only (see adminApi.updateAgency's enabled_features;
   * there is deliberately no agency-self-service equivalent). Missing
   * keys default to enabled, matching the DB column's own default. */
  enabled_features: AgencyFeatures;
  /** Agency-editable: email the agency the moment a brand-new lead comes
   * in (web widget download, package enquiry, or first WhatsApp message).
   * Defaults to true — missing a hot lead is worse than an unwanted email. */
  notify_new_leads: boolean;
  /** Where that email goes — null/empty falls back to contact_email. */
  lead_notification_email: string | null;
  /** What currency travelers see prices in on this agency's planner —
   * display-only conversion (see lib/currency.ts), never changes what a
   * booking actually charges. */
  display_currency: string;
  plan_id: number | null;
  credits_balance: number;
  trial_credits_granted: boolean;
  current_period_end: string | null;
  created_at: string;
  updated_at: string;
  plan_name: string | null;
  plan_billing_type: BillingType | null;
  /** Super-admin-only allowlist: can this agency request a refund at all?
   * Defaults to false — see adminApi.updateAgency's refund_eligible; there
   * is deliberately no agency-self-service equivalent. */
  refund_eligible: boolean;
}

export interface AgencyListItem extends Agency {
  searches_30d: number;
  leads_total: number;
  whatsapp_connected: boolean;
  whatsapp_number: string | null;
}

export interface Session {
  access_token: string;
  token_type: "bearer";
  user: SessionUser;
  agency: Agency | null;
}

export interface Plan {
  id: number;
  code: string;
  name: string;
  billing_type: BillingType;
  price_cents: number;
  currency: string;
  included_credits: number;
  description: string;
  features: string[];
  is_active: boolean;
  sort_order: number;
  created_at: string;
}

export type InvoiceSource = "agency" | "admin";

export interface Invoice {
  id: number;
  agency_id: number;
  agency_name: string;
  plan_id: number | null;
  plan_name: string | null;
  plan_billing_type: BillingType | null;
  description: string;
  amount_cents: number;
  currency: string;
  credits: number;
  status: InvoiceStatus;
  source: InvoiceSource;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  /** Which gateway actually ran this invoice's checkout — set the moment a
   * checkout session/transaction is created, independent of which one is
   * currently "primary" (see PublicPlans.payment_gateway). */
  payment_gateway: "stripe" | "paddle" | null;
  /** Set once a Paddle transaction exists for this invoice — pass to
   * Paddle.Checkout.open({transactionId}) for the inline overlay (see
   * lib/paddle.ts). Persists across reloads, same as stripe_checkout_session_id. */
  paddle_transaction_id: string | null;
  created_at: string;
  paid_at: string | null;
  /** Only present on the checkout endpoint's response: a Stripe-hosted
   * payment URL to redirect the browser to, or null when Stripe isn't the
   * primary/configured gateway (falls back to manual invoice confirmation,
   * or to the Paddle overlay via paddle_transaction_id above). */
  checkout_url?: string | null;
}

export interface RefundQuote {
  credits_clawback: number;
  gross_refund_cents: number;
  /** Pass-through of the payment gateway's own non-refundable fee. */
  fee_cents: number;
  /** Plan To Travel's own service fee, separate from the gateway's. */
  platform_fee_cents: number;
  net_refund_cents: number;
  /** A breakdown of net_refund_cents, not a separate deduction — how much
   * of that already-final amount is attributable to tax. Null when
   * unknown (Stripe, a manually-paid invoice, or a failed gateway lookup
   * at quote time). */
  tax_in_net_cents: number | null;
  /** The REAL percentage fee_cents works out to for this specific refund —
   * use this for display, never fee_bps (the global fallback rate, only
   * actually used for a manually-paid invoice or a failed gateway lookup). */
  effective_fee_bps: number;
  fee_bps: number;
  platform_fee_bps: number;
  window_days: number;
}

export interface RefundRequest {
  id: number;
  invoice_id: number;
  agency_id: number;
  agency_name: string;
  requested_by: number | null;
  requested_by_email: string | null;
  reason: string;
  status: RefundRequestStatus;
  credits_clawback: number;
  gross_refund_cents: number;
  fee_cents: number;
  platform_fee_cents: number;
  net_refund_cents: number;
  /** A breakdown of net_refund_cents, not a separate deduction — see
   * RefundQuote.tax_in_net_cents. */
  tax_in_net_cents: number | null;
  /** The REAL fee the gateway kept for itself, set once confirmed
   * 'refunded' — Paddle: a prorated share of its original fee; Stripe: its
   * entire original fee, un-prorated. Null until then (or for a manually-
   * paid invoice with no gateway at all). Purely for accounting
   * transparency against fee_cents above, our upfront estimate — what the
   * agency was actually refunded (net_refund_cents) never changes. */
  actual_gateway_fee_cents: number | null;
  gateway_refund_id: string | null;
  review_note: string | null;
  reviewed_by: number | null;
  reviewed_by_email: string | null;
  reviewed_at: string | null;
  created_at: string;
  invoice_description: string;
  invoice_amount_cents: number;
  invoice_currency: string;
  invoice_payment_gateway: "stripe" | "paddle" | null;
  invoice_paid_at: string | null;
}

export interface RefundPolicy {
  fee_bps: number;
  platform_fee_bps: number;
  window_days: number;
}

/** A self-tracked running estimate of Plan To Travel's Paddle wallet —
 * Paddle's API has no "current balance" endpoint, so this is built from
 * our own records of each transaction's/refund's real wallet impact (see
 * adminApi.paddleWallet). Only reflects movements since this feature
 * shipped, and can drift from Paddle's own books over time. */
export interface PaddleWalletBalance {
  balance_cents: number;
  currency: string;
  updated_at: string | null;
}

export interface PaddleWalletLedgerEntry {
  id: number;
  delta_cents: number;
  balance_after_cents: number;
  reason: "transaction_earnings" | "refund_earnings";
  reference: string | null;
  created_at: string;
}

export interface CreditTransaction {
  id: number;
  delta: number;
  balance_after: number;
  reason: string;
  reference: string | null;
  created_at: string;
}

export interface TravelPackage {
  id: number;
  agency_id: number;
  agency_name: string;
  agency_brand_color: string;
  title: string;
  destination: string;
  duration_days: number;
  price: number;
  currency: string;
  summary: string;
  highlights: string[];
  image_url: string | null;
  gallery_urls: string[];
  status: PackageStatus;
  starts_at: string | null;
  ends_at: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  effective_status: PackageEffectiveStatus;
  /** How many times a traveler opened this package's detail view. */
  view_count: number;
  /** How many travelers enquired about it — weighted higher than views in popularity ranking. */
  enquiry_count: number;
  /** Server-computed ranking score (views + enquiries*5) — public listings are sorted by this, most popular first. */
  popularity_score: number;
  /** Digits-only, ready for a wa.me link — null when the owning agency has no active WhatsApp number connected. */
  agency_whatsapp_number: string | null;
}

export type PublicPackage = Omit<TravelPackage, "review_note" | "reviewed_at" | "status" | "effective_status">;

export interface PackageInput {
  title: string;
  destination: string;
  duration_days: number;
  price: number;
  currency: string;
  summary: string;
  highlights: string[];
  image_url: string | null;
  gallery_urls: string[];
}

export interface PackageAiCopy {
  summary: string;
  highlights: string[];
}

export interface Lead {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  status: LeadStatus;
  notes: string;
  source: string;
  created_at: string;
  updated_at: string;
  plans_count: number;
  last_destination: string | null;
  last_start_date: string | null;
  last_end_date: string | null;
  last_adults: string | null;
  last_plan_at: string | null;
  /** Set once a booking value is recorded against this lead (status "booked") — triggers a one-off platform commission invoice. */
  booking_value_cents: number | null;
  booking_currency: string | null;
  commission_cents: number | null;
  commission_invoice_id: number | null;
  /** 0-100 purchase-intent signal computed on every read — see repo._lead_score. */
  score: number;
  score_label: "cold" | "warm" | "qualified" | "high_intent";
  /** True when status is still new/contacted/quoted and nothing's moved in 5+ days. */
  is_stale: boolean;
  /** True when this lead has a WhatsApp message the agency hasn't opened yet — clears the moment their conversation is viewed. */
  whatsapp_unread: boolean;
}

export interface LeadPlan {
  id: number;
  thread_id: string;
  query: string;
  trip_request: TripRequestData | null;
  itinerary: string | null;
  status: "pending" | "awaiting_human" | "completed" | "failed";
  /** Set once the traveler downloads this plan — the exact PDF they got, reopenable without regenerating it. */
  pdf_url: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface LeadDetail extends Lead {
  plans: LeadPlan[];
}

/** The super admin's cross-tenant view of a lead — same shape as Lead, plus which agency it belongs to. */
export interface AdminLead extends Lead {
  agency_id: number;
  agency_name: string;
}

export interface AdminLeadDetail extends AdminLead {
  plans: LeadPlan[];
}

export type DemoRequestStatus = "new" | "contacted" | "scheduled" | "completed" | "dismissed";

/** The "Request a demo" form on /for-agencies — not tied to any agency,
 * since whoever submits it doesn't have an account yet. */
export interface DemoRequest {
  id: number;
  name: string;
  email: string;
  phone: string;
  agency_name: string | null;
  /** Legacy checkbox labels — empty for every request submitted after the
   * calendar/time picker replaced them (see preferred_at). */
  preferred_slots: string[];
  /** The actual UTC instant picked in the calendar/time picker, or null
   * if the visitor skipped that (optional) step. */
  preferred_at: string | null;
  timezone: string | null;
  notes: string | null;
  status: DemoRequestStatus;
  created_at: string;
  updated_at: string;
}

export interface ActivityEvent {
  id: number;
  event_type: string;
  visitor_id: string | null;
  thread_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  agency_id: number | null;
  agency_name: string | null;
  thread_title: string | null;
  lead_id: number | null;
  lead_name: string | null;
  lead_email: string | null;
}

export interface Funnel {
  sessions: number;
  unique_visitors: number;
  trip_searches: number;
  plans_generated: number;
  plans_downloaded: number;
  flight_searches: number;
  hotel_searches: number;
  package_enquiries: number;
  new_leads: number;
  credits_used: number;
}

export interface SeriesPoint {
  day: string;
  searches: number;
  downloads: number;
  visitors: number;
}

export interface DestinationStat {
  destination: string;
  searches: number;
  converted: number;
}

export interface AgencyOverview {
  agency: Agency;
  days: number;
  current: Funnel;
  previous: Funnel;
  series: SeriesPoint[];
  top_destinations: DestinationStat[];
  lead_status: Partial<Record<LeadStatus, number>>;
  live_packages: number;
  recent_activity: ActivityEvent[];
}

export interface Visitor {
  visitor_id: string;
  first_seen: string;
  last_seen: string;
  trips: number;
  searches: number;
  plans_generated: number;
  downloads: number;
  tool_searches: number;
  enquiries: number;
  lead_id: number | null;
  lead_name: string | null;
  lead_email: string | null;
  lead_phone: string | null;
  lead_status: LeadStatus | null;
  destinations: string[] | null;
  /** True when this visitor's linked lead has a WhatsApp message the agency hasn't opened yet. */
  whatsapp_unread: boolean;
}

export interface VisitorEvent {
  id: number;
  event_type: string;
  thread_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  thread_title: string | null;
}

export interface VisitorTrip {
  id: number;
  thread_id: string;
  thread_title: string | null;
  query: string;
  trip_request: TripRequestData | null;
  status: LeadPlan["status"];
  lead_id: number | null;
  created_at: string;
  completed_at: string | null;
  has_itinerary: boolean;
  itinerary: string | null;
  /** Set once a PDF exists for this search — either the traveller downloaded
   * one via the web widget, or the AI built one at the WhatsApp approval step. */
  pdf_url: string | null;
}

export interface VisitorDetail {
  visitor_id: string;
  events: VisitorEvent[];
  trips: VisitorTrip[];
  lead: { id: number; name: string; email: string | null; phone: string | null; status: LeadStatus } | null;
}

export interface TeamMember {
  id: number;
  email: string;
  full_name: string;
  role: Role;
  agency_id: number | null;
  is_active: boolean;
  created_at: string;
  last_login_at: string | null;
}

export interface TripProposal {
  label: "Budget" | "Comfort" | "Premium";
  title: string;
  pitch: string;
  total_price: number;
  currency: string;
  flight: Record<string, unknown> | null;
  hotel: Record<string, unknown> | null;
  /** Markdown day-by-day plan for this tier — shown in the Preview modal and rendered into the sent PDF. */
  itinerary_text: string;
  /** Legacy plain-text rendering, kept for the Preview modal's "raw text" view — no longer sent to WhatsApp directly. */
  message_text: string;
}

export interface WhatsAppMessage {
  id: number;
  thread_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  metadata: { sent_by?: "agent"; agent_user_id?: number; proposal_pdf_url?: string } & Record<string, unknown>;
  created_at: string;
}

export interface WhatsAppConversation {
  wa_id: string;
  contact_name: string | null;
  human_takeover: boolean;
  /** When the traveller's last inbound message arrived — WhatsApp's Cloud
   * API has no real presence/typing signal for the business side to read,
   * so this is the best available proxy for "how recently active". */
  last_inbound_at: string;
  messages: WhatsAppMessage[];
}

export interface WhatsAppSetupRequest {
  id: number;
  agency_id: number;
  agency_name: string;
  note: string | null;
  status: "pending" | "fulfilled" | "dismissed";
  created_at: string;
  resolved_at: string | null;
}

export interface WhatsAppChannel {
  phone_number_id: string;
  waba_id: string | null;
  display_phone_number: string | null;
  is_active: boolean;
  has_app_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface PlatformOverview {
  days: number;
  agencies: {
    total: number;
    active: number;
    pending: number;
    suspended: number;
    new_in_period: number;
    credits_outstanding: number;
  };
  revenue: { period_cents: number; previous_cents: number; all_time_cents: number; mrr_cents: number };
  revenue_by_month: { month: string; revenue_cents: number }[];
  current: Funnel;
  previous: Funnel;
  series: SeriesPoint[];
  top_destinations: DestinationStat[];
  direct_searches: number;
  top_agencies: {
    id: number;
    name: string;
    status: AgencyStatus;
    credits_balance: number;
    plan_name: string | null;
    searches: number;
    downloads: number;
  }[];
  low_credit_agencies: { id: number; name: string; credits_balance: number }[];
  pending_agencies: { id: number; name: string; contact_email: string; website: string | null; created_at: string }[];
  pending_packages: number;
  pending_invoices: { count: number; amount_cents: number };
  recent_activity: ActivityEvent[];
}

export interface AdminAgencyDetail {
  agency: Agency;
  users: TeamMember[];
  transactions: CreditTransaction[];
  invoices: Invoice[];
  packages: TravelPackage[];
  stats: Funnel & { leads_total: number; revenue_cents: number; series: SeriesPoint[] };
  whatsapp: { channel: WhatsAppChannel | null; request_pending: boolean };
}

export interface PublicBranding {
  name: string;
  slug: string;
  brand_color: string;
  logo_url: string | null;
  website: string | null;
  contact_email: string;
  contact_phone: string | null;
  /** Digits-only (no "+", spaces or punctuation) — ready to drop straight into a wa.me link. Null when no WhatsApp number is connected. */
  whatsapp_number: string | null;
  /** What language a first-time visitor to this agency's widget should see
   * before they've made their own explicit choice — see TenantProvider.tsx,
   * which applies this once on load unless a stored preference overrides it. */
  default_language: "en" | "ar";
  /** Which traveler-facing sections of this widget are turned on — see
   * Header.tsx (hides disabled nav items) and each gated page, which
   * redirects away if visited directly while off. Backend-enforced too
   * (app/platform/deps.py's require_feature), so this is a real
   * entitlement, not just a UI nicety. */
  enabled_features: AgencyFeatures;
  /** What currency travelers should see flight/hotel/package prices in on
   * this agency's planner — display-only conversion (see lib/currency.ts),
   * never what a booking actually charges. */
  display_currency: string;
}

export interface PublicContext {
  agency: PublicBranding | null;
  available: boolean;
  reason: string | null;
  /** The agency's real public_key, resolved server-side — present
   * whenever `agency` is non-null, regardless of whether this request
   * identified the agency by key or by slug. The frontend caches this
   * once so every OTHER request keeps using X-Agency-Key as before;
   * the slug is only ever used for this one bootstrapping call. */
  public_key: string | null;
}

export interface PaymentGatewayInfo {
  primary: "stripe" | "paddle";
  stripe_enabled: boolean;
  paddle_enabled: boolean;
  /** Safe to expose to the browser — needed to initialize Paddle.js. Null
   * when Paddle isn't configured. */
  paddle_client_side_token: string | null;
  paddle_environment: "sandbox" | "production";
}

export interface PublicPlans {
  plans: Plan[];
  credit_costs: { trip_search: number; plan_download: number; flight_search: number; hotel_search: number };
  trial_credits: number;
  /** @deprecated kept for older cached responses — use payment_gateway.stripe_enabled instead. */
  stripe_enabled: boolean;
  payment_gateway: PaymentGatewayInfo;
}

export interface PlaceSuggestion {
  iata_code: string;
  name: string | null;
  city_name: string | null;
  country_code: string | null;
  type: "city" | "airport" | string;
}

export interface GeolocatedOrigin {
  iata_code: string;
  /** Already formatted "City (CODE)", same convention AirportAutocomplete
   * writes into the origin field when a traveler picks a place themselves —
   * safe to drop straight into the field's value. */
  label: string;
  country_code: string | null;
}

export interface FlightSearchResult {
  options: FlightOfferOption[];
  sample: boolean;
  error: string | null;
}

export interface HotelSearchResult {
  options: HotelOfferOption[];
  sample: boolean;
  nights: number;
  error: string | null;
}

export interface BookingContact {
  name: string;
  email: string;
  phone: string;
}

export interface FlightPassengerInfo {
  title: string;
  gender: string;
  given_name: string;
  family_name: string;
  born_on: string;
  email: string;
  phone_number: string;
  passport_number?: string | null;
  passport_expiry?: string | null;
  passport_country?: string | null;
}

export interface BookingStatus {
  status: "pending" | "booked" | "failed";
  name: string;
  amount_cents: number | null;
  currency: string | null;
  booking_reference: string | null;
  error_message: string | null;
}

export interface BestValueCombo {
  flight: FlightOfferOption;
  hotel: HotelOfferOption;
  total_price: number | null;
  currency: string;
}

export interface PopularFlightRoute {
  origin: string;
  destination: string;
  searches: number;
  trending: boolean;
  price_change_pct: number | null;
  /** One representative cheapest-fare offer, fetched and cached
   * server-side (see public.py's _build_popular_previews) — null if the
   * live preview search failed, timed out, or turned up nothing. The
   * Popular Searches page renders this directly; it no longer runs its
   * own per-card search. */
  cheapest: FlightOfferOption | null;
}

export interface PopularHotelCity {
  city: string;
  searches: number;
  trending: boolean;
  price_change_pct: number | null;
  cheapest: HotelOfferOption | null;
}

export interface PopularTripDestination {
  origin: string;
  destination: string;
  searches: number;
  trending: boolean;
  price_change_pct: number | null;
  combo: BestValueCombo | null;
}

export interface PopularSearches {
  flights: PopularFlightRoute[];
  hotels: PopularHotelCity[];
  trips: PopularTripDestination[];
}

// --- session ------------------------------------------------------------------

const TOKEN_KEY = "ptt_token";
const USER_KEY = "ptt_user";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredUser(): SessionUser | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as SessionUser) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session) {
  try {
    localStorage.setItem(TOKEN_KEY, session.access_token);
    localStorage.setItem(USER_KEY, JSON.stringify(session.user));
  } catch {
    // storage blocked — the session just won't survive a reload
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    // ignore
  }
}

export function homeForRole(role: Role): string {
  return role === "super_admin" ? "/admin" : "/agency";
}

/** ws(s):// URL for the agency realtime channel (see ws_manager.py) — null
 * when there's no signed-in session to authenticate the connection with. */
export function agencyWebSocketUrl(): string | null {
  const token = getToken();
  if (!token) return null;
  const wsBase = API_BASE_URL.replace(/^http/, "ws");
  return `${wsBase}/api/agency/ws?token=${encodeURIComponent(token)}`;
}

// --- transport ------------------------------------------------------------------

async function errorFrom(res: Response): Promise<ApiError> {
  let detail = res.statusText || "Request failed";
  try {
    const body = await res.json();
    if (typeof body.detail === "string") detail = body.detail;
    else if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      // FastAPI validation error — surface the first message, minus pydantic's "Value error, " prefix.
      detail = String(body.detail[0].msg).replace(/^Value error, /, "");
    }
  } catch {
    // non-JSON error body
  }
  return new ApiError(detail, res.status);
}

async function request(path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}): Promise<Response> {
  const headers: Record<string, string> = { ...extraHeaders, ...(init.headers as Record<string, string>) };
  if (init.body !== undefined && !(init.body instanceof FormData)) headers["Content-Type"] = "application/json";
  try {
    return await fetch(`${API_BASE_URL}${path}`, { ...init, headers, cache: "no-store" });
  } catch {
    throw new ApiError(`Could not reach the Plan To Travel API at ${API_BASE_URL}.`);
  }
}

function redirectToLogin() {
  if (typeof window === "undefined") return;
  const here = window.location.pathname + window.location.search;
  if (!window.location.pathname.startsWith("/login")) {
    // A hard navigation (not router.push) on purpose: this runs outside any
    // component, and it also drops all in-memory dashboard state.
    const target = new URL(`/login?next=${encodeURIComponent(here)}`, window.location.origin);
    window.location.replace(target.href);
  }
}

async function authRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getToken();
  const res = await request(path, init, token ? { Authorization: `Bearer ${token}` } : {});
  if (res.status === 401) {
    clearSession();
    redirectToLogin();
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

async function authJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await authRequest(path, init)).json() as Promise<T>;
}

async function publicJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await request(path, init, tenantHeaders());
  if (!res.ok) throw await errorFrom(res);
  return res.json() as Promise<T>;
}

function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

const json = (body: unknown) => JSON.stringify(body);

// --- auth -----------------------------------------------------------------------

export async function login(email: string, password: string): Promise<Session> {
  const res = await request("/api/auth/login", { method: "POST", body: json({ email, password }) });
  if (!res.ok) throw await errorFrom(res);
  const session = (await res.json()) as Session;
  saveSession(session);
  return session;
}

export async function signup(body: {
  agency_name: string;
  website?: string;
  contact_phone?: string;
  full_name: string;
  email: string;
  password: string;
}): Promise<Session> {
  const res = await request("/api/auth/signup", { method: "POST", body: json(body) });
  if (!res.ok) throw await errorFrom(res);
  const session = (await res.json()) as Session;
  saveSession(session);
  return session;
}

export function getMe(): Promise<{ user: SessionUser; agency: Agency | null }> {
  return authJson("/api/auth/me");
}

/** Self-service "my account" API — works the same for a super admin or
 * agency staff member; there's nothing agency-scoped about a person's own
 * name/photo/password. See app/platform/routers/auth.py's /me/* endpoints. */
export const accountApi = {
  updateProfile: (body: { full_name?: string; avatar_url?: string | null }) =>
    authJson<{ user: SessionUser }>("/api/auth/me", { method: "PATCH", body: json(body) }),
  uploadAvatar: async (file: File): Promise<{ user: SessionUser }> => {
    const form = new FormData();
    form.append("file", file);
    return authJson<{ user: SessionUser }>("/api/auth/me/avatar", { method: "POST", body: form });
  },
  changePassword: (currentPassword: string, newPassword: string) =>
    authJson<{ ok: true }>("/api/auth/me/password", {
      method: "POST",
      body: json({ current_password: currentPassword, new_password: newPassword }),
    }),
};

// --- agency dashboard -----------------------------------------------------------------

export const agencyApi = {
  overview: (days = 30) => authJson<AgencyOverview>(`/api/agency/overview${qs({ days })}`),
  visitors: (p: { days?: number; limit?: number; offset?: number } = {}) =>
    authJson<{ visitors: Visitor[]; total: number }>(`/api/agency/visitors${qs(p)}`),
  visitor: (visitorId: string) => authJson<VisitorDetail>(`/api/agency/visitors/${encodeURIComponent(visitorId)}`),
  activity: (limit = 50) => authJson<{ events: ActivityEvent[] }>(`/api/agency/activity${qs({ limit })}`),

  leads: (p: { status?: LeadStatus | null; q?: string; limit?: number; offset?: number } = {}) =>
    authJson<{ leads: Lead[]; total: number; stale_count: number; whatsapp_needs_reply_count: number }>(
      `/api/agency/leads${qs(p)}`
    ),
  lead: (id: number) => authJson<LeadDetail>(`/api/agency/leads/${id}`),
  updateLead: (
    id: number,
    body: { status?: LeadStatus; notes?: string; phone?: string; booking_value_cents?: number; booking_currency?: string }
  ) => authJson<LeadDetail>(`/api/agency/leads/${id}`, { method: "PATCH", body: json(body) }),
  leadWhatsApp: (id: number) => authJson<WhatsAppConversation>(`/api/agency/leads/${id}/whatsapp`),
  /** Starts a WhatsApp conversation with a lead captured through another channel (PDF download, enquiry) — idempotent. */
  startLeadWhatsApp: (id: number) => authJson<{ wa_id: string }>(`/api/agency/leads/${id}/whatsapp/start`, { method: "POST" }),
  sendLeadWhatsAppReply: (id: number, text: string) =>
    authJson<WhatsAppMessage>(`/api/agency/leads/${id}/whatsapp/reply`, { method: "POST", body: json({ text }) }),
  resumeLeadWhatsAppAi: (id: number) =>
    authJson<{ human_takeover: boolean }>(`/api/agency/leads/${id}/whatsapp/resume-ai`, { method: "POST" }),
  generateLeadProposals: (id: number) =>
    authJson<{ proposals: TripProposal[] }>(`/api/agency/leads/${id}/proposals`, { method: "POST" }),
  /** Renders the chosen tier as a PDF, uploads it, and sends a short WhatsApp message with the link. */
  sendLeadProposal: (id: number, destination: string, proposal: TripProposal) =>
    authJson<WhatsAppMessage & { pdf_url: string }>(`/api/agency/leads/${id}/proposals/send`, {
      method: "POST",
      body: json({ destination, ...proposal }),
    }),
  /** Renders every tier as its own PDF and bundles all the links into one
   * WhatsApp message, each clearly labeled with its category, title and
   * price — instead of sending one message per tier. */
  sendAllLeadProposals: (id: number, destination: string, proposalList: TripProposal[]) =>
    authJson<WhatsAppMessage>(`/api/agency/leads/${id}/proposals/send-all`, {
      method: "POST",
      body: json({ destination, proposals: proposalList.map((p) => ({ destination, ...p })) }),
    }),
  /** Downloads the CSV through an authenticated fetch (a plain link can't carry the bearer token). */
  async exportLeadsCsv(): Promise<void> {
    const res = await authRequest("/api/agency/leads/export.csv");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  packages: () => authJson<{ packages: TravelPackage[] }>("/api/agency/packages"),
  createPackage: (body: PackageInput) =>
    authJson<TravelPackage>("/api/agency/packages", { method: "POST", body: json(body) }),
  updatePackage: (id: number, body: Partial<PackageInput>) =>
    authJson<TravelPackage>(`/api/agency/packages/${id}`, { method: "PATCH", body: json(body) }),
  withdrawPackage: (id: number) => authJson<TravelPackage>(`/api/agency/packages/${id}`, { method: "DELETE" }),
  /** Drafts summary + highlights from what's already typed in the form — the "Generate with AI" action. */
  generatePackageCopy: (body: { title: string; destination: string; duration_days: number; notes?: string }) =>
    authJson<PackageAiCopy>("/api/agency/packages/ai-copy", { method: "POST", body: json(body) }),
  /** Uploads one photo (from the traveler's computer) to file storage and returns its public URL. */
  uploadFile: async (file: File): Promise<{ url: string }> => {
    const form = new FormData();
    form.append("file", file);
    return authJson<{ url: string }>("/api/agency/uploads", { method: "POST", body: form });
  },

  billing: () =>
    authJson<{ agency: Agency; plans: Plan[]; invoices: Invoice[]; transactions: CreditTransaction[] }>(
      "/api/agency/billing"
    ),
  /** Creates (or reuses) a pending invoice; `checkout_url` is set when Stripe is configured — redirect there to pay. */
  checkout: (planId: number) =>
    authJson<Invoice>("/api/agency/billing/checkout", { method: "POST", body: json({ plan_id: planId }) }),
  cancelInvoice: (id: number) =>
    authJson<Invoice>(`/api/agency/billing/invoices/${id}/cancel`, { method: "POST" }),
  /** Pays any pending invoice by id — including commission invoices, which have no plan_id to key off of. */
  payInvoice: (id: number) =>
    authJson<Invoice>(`/api/agency/billing/invoices/${id}/checkout`, { method: "POST" }),
  /** Called after returning from Stripe Checkout — confirms payment immediately rather than waiting on the webhook. */
  syncStripeInvoice: (id: number) =>
    authJson<Invoice>(`/api/agency/billing/invoices/${id}/sync-stripe`, { method: "POST" }),
  /** Called right after Paddle's checkout overlay reports checkout.completed — same role as syncStripeInvoice above. */
  syncPaddleInvoice: (id: number) =>
    authJson<Invoice>(`/api/agency/billing/invoices/${id}/sync-paddle`, { method: "POST" }),

  /** What WOULD be refunded right now, before actually submitting a request. */
  refundQuote: (invoiceId: number) => authJson<RefundQuote>(`/api/agency/billing/invoices/${invoiceId}/refund-quote`),
  requestRefund: (invoiceId: number, reason: string) =>
    authJson<RefundRequest>(`/api/agency/billing/invoices/${invoiceId}/refund-request`, {
      method: "POST",
      body: json({ reason }),
    }),
  refundRequests: () => authJson<{ requests: RefundRequest[]; total: number }>("/api/agency/billing/refund-requests"),

  settings: () => authJson<{ agency: Agency }>("/api/agency/settings"),
  updateSettings: (
    body: Partial<Pick<Agency, "name" | "contact_phone" | "website" | "brand_color" | "logo_url" | "default_language" | "notify_new_leads" | "lead_notification_email" | "display_currency">>
  ) => authJson<{ agency: Agency }>("/api/agency/settings", { method: "PATCH", body: json(body) }),
  rotateKey: () => authJson<{ agency: Agency }>("/api/agency/settings/rotate-key", { method: "POST" }),

  /** Deliberately no connect/edit/disconnect here — an agency can only
   * see its status, ask the platform team to set it up (requestSetup),
   * and send a test message once connected. Credential management is
   * admin-only (see adminApi.connectAgencyWhatsApp/disconnectAgencyWhatsApp),
   * by product decision, not a missing feature. */
  whatsapp: {
    get: () =>
      authJson<{ channel: WhatsAppChannel | null; webhook_available: boolean; request_pending: boolean }>(
        "/api/agency/whatsapp"
      ),
    /** Asks the platform team to connect it instead — for an agency that would rather not touch Meta's developer console. */
    requestSetup: (note?: string) =>
      authJson<WhatsAppSetupRequest>("/api/agency/whatsapp/request", { method: "POST", body: json({ note }) }),
    /** Sends a REAL WhatsApp message to `to` using whatever's on file —
     * genuine proof the stored credentials work, not a simulated check.
     * Throws (ApiError) with Meta's own failure reason on the message —
     * e.g. an expired token, or the recipient hasn't messaged this
     * number in the last 24h (required for a free-form text send). */
    test: (to: string) => authJson<{ status: string }>("/api/agency/whatsapp/test", { method: "POST", body: json({ to }) }),
  },

  team: () => authJson<{ members: TeamMember[] }>("/api/agency/team"),
  addTeamMember: (body: { full_name: string; email: string; password: string; role: "agency_admin" | "agency_agent" }) =>
    authJson<TeamMember>("/api/agency/team", { method: "POST", body: json(body) }),
  setTeamMemberActive: (id: number, isActive: boolean) =>
    authJson<TeamMember>(`/api/agency/team/${id}`, { method: "PATCH", body: json({ is_active: isActive }) }),
};

// --- super admin -------------------------------------------------------------------

export const adminApi = {
  overview: (days = 30) => authJson<PlatformOverview>(`/api/admin/overview${qs({ days })}`),

  agencies: (p: { status?: AgencyStatus | null; q?: string } = {}) =>
    authJson<{ agencies: AgencyListItem[] }>(`/api/admin/agencies${qs(p)}`),
  /** Downloads the CSV through an authenticated fetch (a plain link can't carry the bearer token) —
   * same filters as the table itself, same pattern as agencyApi.exportLeadsCsv. */
  async exportAgenciesCsv(p: { status?: AgencyStatus | null; q?: string } = {}): Promise<void> {
    const res = await authRequest(`/api/admin/agencies/export.csv${qs(p)}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `agencies-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  createAgency: (body: {
    name: string;
    contact_email: string;
    contact_phone?: string;
    website?: string;
    owner_full_name: string;
    owner_email: string;
    owner_password: string;
    activate: boolean;
  }) => authJson<Agency>("/api/admin/agencies", { method: "POST", body: json(body) }),
  agency: (id: number) => authJson<AdminAgencyDetail>(`/api/admin/agencies/${id}`),
  updateAgency: (
    id: number,
    body: Partial<{
      name: string;
      contact_email: string;
      contact_phone: string | null;
      website: string | null;
      status: AgencyStatus;
      default_language: "en" | "ar";
      enabled_features: AgencyFeatures;
      plan_id: number;
      clear_plan: boolean;
      refund_eligible: boolean;
    }>
  ) => authJson<Agency>(`/api/admin/agencies/${id}`, { method: "PATCH", body: json(body) }),
  adjustCredits: (id: number, delta: number, reason: string) =>
    authJson<{ agency: Agency }>(`/api/admin/agencies/${id}/credits`, {
      method: "POST",
      body: json({ delta, reason }),
    }),

  whatsappRequests: () => authJson<{ requests: WhatsAppSetupRequest[] }>("/api/admin/whatsapp-requests"),
  dismissWhatsAppRequest: (agencyId: number) =>
    authJson<{ ok: true }>(`/api/admin/whatsapp-requests/${agencyId}/dismiss`, { method: "POST" }),
  /** `access_token`/`app_secret` optional for the same reason as
   * agencyApi.whatsapp.connect — backs an "Edit" flow without
   * re-entering a secret the frontend was never given back. */
  connectAgencyWhatsApp: (
    agencyId: number,
    body: { phone_number_id: string; access_token?: string; waba_id?: string; display_phone_number?: string; app_secret?: string }
  ) => authJson<{ channel: WhatsAppChannel }>(`/api/admin/agencies/${agencyId}/whatsapp`, { method: "POST", body: json(body) }),
  disconnectAgencyWhatsApp: (agencyId: number) =>
    authRequest(`/api/admin/agencies/${agencyId}/whatsapp`, { method: "DELETE" }).then(() => ({ ok: true as const })),
  /** Sends a REAL WhatsApp message using whatever's on file for this
   * agency — lets the platform team confirm a connection they set up on
   * an agency's behalf actually works. */
  testAgencyWhatsApp: (agencyId: number, to: string) =>
    authJson<{ status: string }>(`/api/admin/agencies/${agencyId}/whatsapp/test`, { method: "POST", body: json({ to }) }),

  /** Every customer touchpoint across every agency and channel — the one deliberately-not-tenant-scoped list in the app. */
  leads: (p: { source?: string | null; status?: LeadStatus | null; q?: string; limit?: number; offset?: number } = {}) =>
    authJson<{ leads: AdminLead[]; total: number }>(`/api/admin/leads${qs(p)}`),
  lead: (id: number) => authJson<AdminLeadDetail>(`/api/admin/leads/${id}`),
  leadWhatsApp: (id: number) => authJson<WhatsAppConversation>(`/api/admin/leads/${id}/whatsapp`),

  demoRequests: (p: { status?: DemoRequestStatus | null; limit?: number; offset?: number } = {}) =>
    authJson<{ requests: DemoRequest[]; total: number }>(`/api/admin/demo-requests${qs(p)}`),
  demoRequest: (id: number) => authJson<DemoRequest>(`/api/admin/demo-requests/${id}`),
  updateDemoRequest: (id: number, status: DemoRequestStatus) =>
    authJson<DemoRequest>(`/api/admin/demo-requests/${id}`, { method: "PATCH", body: json({ status }) }),

  setUserActive: (userId: number, isActive: boolean) =>
    authJson<TeamMember>(`/api/admin/users/${userId}`, { method: "PATCH", body: json({ is_active: isActive }) }),
  resetPassword: (userId: number, newPassword: string) =>
    authJson<{ ok: true }>(`/api/admin/users/${userId}/reset-password`, {
      method: "POST",
      body: json({ new_password: newPassword }),
    }),

  packages: (status?: PackageEffectiveStatus | null) =>
    authJson<{ packages: TravelPackage[] }>(`/api/admin/packages${qs({ status })}`),
  reviewPackage: (
    id: number,
    body: { action: "approve" | "reject" | "remove"; starts_at?: string | null; ends_at?: string | null; note?: string | null }
  ) => authJson<TravelPackage>(`/api/admin/packages/${id}/review`, { method: "POST", body: json(body) }),

  plans: () => authJson<{ plans: Plan[] }>("/api/admin/plans"),
  createPlan: (body: Omit<Plan, "id" | "created_at">) =>
    authJson<Plan>("/api/admin/plans", { method: "POST", body: json(body) }),
  updatePlan: (id: number, body: Partial<Omit<Plan, "id" | "code" | "created_at">>) =>
    authJson<Plan>(`/api/admin/plans/${id}`, { method: "PATCH", body: json(body) }),

  invoices: (status?: InvoiceStatus | null) => authJson<{ invoices: Invoice[] }>(`/api/admin/invoices${qs({ status })}`),
  createInvoice: (body: {
    agency_id: number;
    plan_id?: number | null;
    description?: string | null;
    amount_cents?: number | null;
    credits?: number | null;
    currency?: string;
  }) => authJson<Invoice>("/api/admin/invoices", { method: "POST", body: json(body) }),
  markPaid: (id: number) => authJson<Invoice>(`/api/admin/invoices/${id}/mark-paid`, { method: "POST" }),
  cancelInvoice: (id: number) => authJson<Invoice>(`/api/admin/invoices/${id}/cancel`, { method: "POST" }),

  auditLog: (p: { agency_id?: number | null; action?: string | null; limit?: number; offset?: number }) =>
    authJson<{ entries: AuditLogEntry[]; total: number }>(`/api/admin/audit-log${qs(p)}`),
  auditLogActions: () => authJson<{ actions: string[] }>("/api/admin/audit-log/actions"),

  providers: () => authJson<{ providers: ProviderStatus[] }>("/api/admin/providers"),
  updateProvider: (provider: string, body: { enabled: boolean; message?: string | null }) =>
    authJson<ProviderStatus>(`/api/admin/providers/${provider}`, { method: "PATCH", body: json(body) }),

  paymentGateway: () => authJson<AdminPaymentGatewayStatus>("/api/admin/payment-gateway"),
  setPaymentGateway: (primary: "stripe" | "paddle") =>
    authJson<AdminPaymentGatewayStatus>("/api/admin/payment-gateway", { method: "PATCH", body: json({ primary }) }),

  paddleWallet: (p: { limit?: number; offset?: number } = {}) =>
    authJson<{ balance: PaddleWalletBalance; ledger: PaddleWalletLedgerEntry[]; total: number }>(
      `/api/admin/paddle-wallet${qs(p)}`
    ),

  refundPolicy: () => authJson<RefundPolicy>("/api/admin/refund-policy"),
  setRefundPolicy: (body: RefundPolicy) =>
    authJson<RefundPolicy>("/api/admin/refund-policy", { method: "PATCH", body: json(body) }),
  refundRequests: (p: { status?: RefundRequestStatus | null; limit?: number; offset?: number } = {}) =>
    authJson<{ requests: RefundRequest[]; total: number }>(`/api/admin/refund-requests${qs(p)}`),
  approveRefundRequest: (id: number, note?: string) =>
    authJson<RefundRequest>(`/api/admin/refund-requests/${id}/approve`, { method: "POST", body: json({ note: note || null }) }),
  rejectRefundRequest: (id: number, note?: string) =>
    authJson<RefundRequest>(`/api/admin/refund-requests/${id}/reject`, { method: "POST", body: json({ note: note || null }) }),
  /** Re-checks the gateway for a 'processing' request and finalizes/fails it if resolved. */
  syncRefundRequest: (id: number) =>
    authJson<RefundRequest>(`/api/admin/refund-requests/${id}/sync`, { method: "POST" }),
  /** Abandons a 'processing' request — does NOT reverse a gateway-side refund already in flight. */
  cancelRefundRequest: (id: number, note?: string) =>
    authJson<RefundRequest>(`/api/admin/refund-requests/${id}/cancel`, { method: "POST", body: json({ note: note || null }) }),
  /** Confirms a manually-paid invoice's refund was sent outside the gateway. */
  markRefundRequestRefunded: (id: number) =>
    authJson<RefundRequest>(`/api/admin/refund-requests/${id}/mark-refunded`, { method: "POST" }),
};

export interface AdminPaymentGatewayStatus {
  primary: "stripe" | "paddle";
  stripe_enabled: boolean;
  paddle_enabled: boolean;
}

export interface AuditLogEntry {
  id: number;
  admin_user_id: number | null;
  admin_email: string;
  agency_id: number | null;
  agency_name: string | null;
  action: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface ProviderStatus {
  provider: string;
  label: string;
  enabled: boolean;
  message: string | null;
  updated_at: string | null;
}

// --- public portal ------------------------------------------------------------------

export const publicApi = {
  /** `slug` is only ever used when there's no resolved agency key yet
   * (see TenantProvider's bootstrap) — once resolved, every other call
   * goes back to the normal X-Agency-Key header. */
  context: (slug?: string | null) => publicJson<PublicContext>(`/api/public/context${qs({ agy: slug })}`),
  /** USD-based rates for every currency the agency "display currency"
   * setting can convert into/out of — see lib/currency.ts, which fetches
   * this once per session and caches it client-side on top of the
   * server's own cache. */
  fxRates: () => publicJson<{ base: string; rates: Record<string, number> }>("/api/public/fx-rates"),
  plans: () => publicJson<PublicPlans>("/api/public/plans"),
  packages: (destination?: string) =>
    publicJson<{ packages: PublicPackage[] }>(`/api/public/packages${qs({ destination })}`),
  package: (id: number) => publicJson<PublicPackage>(`/api/public/packages/${id}`),
  enquire: (
    id: number,
    body: { name: string; email: string; phone: string; travelers?: number | null; travel_date?: string | null; message?: string | null }
  ) =>
    publicJson<{ ok: true; agency_name: string }>(`/api/public/packages/${id}/enquiry`, {
      method: "POST",
      body: json(body),
    }),
  /** Origin/destination autocomplete for the Flights search form (debounced
   * on the caller's side — see AirportAutocomplete.tsx) — "dubai" or "dxb"
   * both resolve to the same set of city/airport matches. */
  placesSuggestions: (query: string) =>
    publicJson<{ places: PlaceSuggestion[] }>(`/api/public/places/suggestions${qs({ query })}`),
  /** Best-effort "where is this traveler probably flying from" guess (IP
   * geolocation -> Duffel place resolution, see public.py's
   * geolocate_origin) — used to pre-fill the Flights form's ORIGIN field
   * on a first visit, never destination. `origin` is null whenever the
   * guess couldn't be made; the caller just leaves the field blank. */
  geolocateOrigin: () => publicJson<{ origin: GeolocatedOrigin | null }>("/api/public/geolocate-origin"),
  searchFlights: (p: {
    origin: string; destination: string; departure_date: string; return_date?: string; adults?: number;
    children?: number; infants?: number; cabin_class?: string;
  }) => publicJson<FlightSearchResult>(`/api/public/flights/search${qs(p)}`),
  searchHotels: (p: { city: string; check_in: string; check_out: string; adults?: number }) =>
    publicJson<HotelSearchResult>(`/api/public/hotels/search${qs(p)}`),
  /** Fire-and-forget: a REAL flight search's "Complete your trip" card
   * found a matching hotel — the one genuine signal behind the Popular
   * Searches page's "Popular trips" row (see repo.get_popular_trip_destinations).
   * Never throws into the caller; a failed ping shouldn't affect the
   * flight results already on screen. */
  tripComboViewed: (origin: string, destination: string) =>
    publicJson<void>(`/api/public/trip-combo-viewed${qs({ origin, destination })}`, { method: "POST" }).catch(() => undefined),
  /** Top searched flight routes/hotel cities/full trips (last 30 days),
   * each already paired with one live representative cheapest offer —
   * powers every card on the Popular Searches page from this single
   * response, no further per-card search needed. The whole bundle is
   * server-side cached and shared across visitors (see public.py's
   * _build_popular_previews/popular_searches). */
  popularSearches: () => publicJson<PopularSearches>("/api/public/popular-searches"),
  /** "Notify me if this gets cheaper" from a Popular Searches preview card —
   * stores the subscription and triggers a best-effort confirmation email
   * server-side. Exactly one of (origin+destination) or city is expected,
   * matching `kind`. */
  createPriceAlert: (body: {
    kind: "flight" | "hotel";
    email: string;
    phone?: string | null;
    origin?: string | null;
    destination?: string | null;
    city?: string | null;
    observed_price?: string | null;
    currency?: string | null;
  }) => publicJson<{ id: number; status: string }>("/api/public/price-alerts", { method: "POST", body: json(body) }),
  /** Every fare brand/cabin for one specific physical flight (picked from
   * a /flights/search result) — matches Duffel's own "Fare options" step. */
  flightFareOptions: (p: {
    origin: string; destination: string; departure_date: string; return_date?: string | null;
    adults: number; children?: number; infants?: number; itinerary_key: string;
  }) => publicJson<{ fares: FlightOfferOption[] }>(`/api/public/flights/fare-options${qs(p)}`),
  /** Starts a real Stripe Checkout for one specific flight/hotel offer —
   * returns a hosted checkout URL to redirect the browser to. For
   * flights, this is what actually creates the real Duffel order (an
   * actual PNR) once payment clears — see routers/stripe_webhook.py. */
  bookFlight: (body: BookingContact & {
    origin: string; destination: string; departure_date: string; return_date?: string | null;
    adults: number; total_amount: string; currency: string;
    offer_id: string; passenger_ids: string[]; passengers: FlightPassengerInfo[];
  }) => publicJson<{ checkout_url: string }>("/api/public/flights/book", { method: "POST", body: json(body) }),
  bookHotel: (body: BookingContact & {
    hotel_name: string; city: string; check_in: string; check_out: string;
    adults: number; total_amount: string; currency: string;
  }) => publicJson<{ checkout_url: string }>("/api/public/hotels/book", { method: "POST", body: json(body) }),
  bookingStatus: (sessionId: string) =>
    publicJson<BookingStatus>(`/api/public/bookings/status${qs({ session_id: sessionId })}`),
  requestDemo: (body: {
    name: string;
    email: string;
    phone: string;
    agency_name?: string | null;
    preferred_at?: string | null;
    timezone?: string | null;
    notes?: string | null;
  }) => publicJson<{ ok: true }>("/api/public/demo-request", { method: "POST", body: json(body) }),
  /** Uploads the client-generated itinerary PDF to file storage and links it to the trip search. */
  uploadItineraryPdf: async (tripSearchId: number, pdfBlob: Blob): Promise<{ url: string }> => {
    const form = new FormData();
    form.append("file", pdfBlob, "itinerary.pdf");
    return publicJson<{ url: string }>(`/api/public/plans/${tripSearchId}/pdf`, { method: "POST", body: form });
  },
};
