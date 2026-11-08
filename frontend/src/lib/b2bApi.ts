/**
 * Typed client for the B2B platform API: dashboard auth, the agency
 * dashboard, the super-admin dashboard, and the public portal tabs
 * (flights / hotels / packages). Mirrors app/platform/routers/*.py.
 */
import { API_BASE_URL, ApiError, type BaggageService, type FlightOfferOption, type HotelOfferOption } from "@/lib/api";
import { clearStaffCustomer } from "@/lib/staffBooking";
import type { ChatMessage, ThreadSummary, TripRequestData, TurnResult } from "@/lib/chatApi";
import { tenantHeaders } from "@/lib/tenant";

// --- types ------------------------------------------------------------------

/** Shared sort options for the proposals/trip-plans lists (see repo.py's
 * _LIST_SORT_ORDER) — "recent" is each backend's own default. */
export type ListSort = "recent" | "oldest" | "price_high" | "price_low" | "destination";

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
  /** A super admin working inside the main agency's dashboard through an explicit acting session. */
  acting_super_admin?: boolean;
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
  /** When the agency's credits reached zero (null while it has credits). Its planner stays online for 30 days from here, then is unpublished. */
  credits_zero_since?: string | null;
  plan_platform_fee_bps?: number | null;
  plan_max_team_seats?: number | null;
  /** Plan To Travel's own agency (the main website): unmetered, no plan, never suspendable. */
  is_platform_owned?: boolean;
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
  /** 0, 100, 200 or 300 (basis points): this agency's own commission on bookings. */
  agency_commission_bps: number;
  /** Set by Super Admin for this agency; read-only for the agency. */
  platform_commission_bps: number;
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
  /** Platform fee on bookings for agencies on this plan, in basis points (150 = 1.5 %). null = the global default. */
  platform_fee_bps: number | null;
  /** Most active team members an agency on this plan may have. null = unlimited. */
  max_team_seats: number | null;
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

export interface SentProposal {
  id: number;
  lead_id: number | null;
  lead_name: string | null;
  label: string;
  title: string;
  destination: string;
  currency: string;
  total_price: number;
  pdf_url: string;
  channel: "email" | "whatsapp";
  sent_to: string | null;
  created_at: string;
}

export interface ProposalBlock {
  type: "text" | "image" | "link";
  text?: string;
  image_url?: string;
  label?: string;
  url?: string;
}

/** Full detail shape — editor/detail view and the public share page both
 * use this (see get_custom_proposal / get_custom_proposal_by_token on the
 * backend, which return the same column set plus agency_* fields for the
 * public one). */
export interface CustomProposal {
  id: number;
  agency_id: number;
  lead_id: number | null;
  created_by: number | null;
  title: string;
  destination: string;
  cover_image_url: string | null;
  price: number | null;
  currency: string;
  valid_until: string | null;
  summary: string;
  blocks: ProposalBlock[];
  is_template: boolean;
  share_token: string;
  created_at: string;
  updated_at: string;
}

export interface PublicCustomProposal extends CustomProposal {
  agency_name: string;
  agency_logo_url: string | null;
  agency_brand_color: string | null;
  agency_contact_email: string | null;
  agency_contact_phone: string | null;
  agency_website: string | null;
  agency_public_key: string | null;
}

/** List-row shape (list_custom_proposals) — a leaner projection than the
 * full detail, no `blocks`/`summary`. */
export interface CustomProposalListItem {
  id: number;
  lead_id: number | null;
  lead_name: string | null;
  title: string;
  destination: string;
  cover_image_url: string | null;
  price: number | null;
  currency: string;
  is_template: boolean;
  share_token: string;
  created_at: string;
  updated_at: string;
}

export interface TripPlanFlightDetail {
  airline?: string;
  flight_number?: string;
  departure?: string;
  arrival?: string;
  depart_at?: string;
  arrive_at?: string;
  price?: number | null;
  notes?: string;
  /** Only meaningful for a round trip — blank for one-way. */
  return_airline?: string;
  return_flight_number?: string;
  return_departure?: string;
  return_arrival?: string;
  return_depart_at?: string;
  return_arrive_at?: string;
}

export interface TripPlanHotelDetail {
  name?: string;
  address?: string;
  rating?: number | null;
  nights?: number | null;
  price_per_night?: number | null;
  notes?: string;
}

/** Full detail shape — editor/detail view and the public share page both
 * use this (see get_trip_plan / get_trip_plan_by_token on the backend). */
export interface TripPlan {
  id: number;
  agency_id: number;
  lead_id: number | null;
  created_by: number | null;
  source: "manual" | "ai" | "ai_chat";
  title: string;
  origin: string;
  destination: string;
  start_date: string | null;
  end_date: string | null;
  adults: number;
  budget: number | null;
  currency: string;
  cover_image_url: string | null;
  summary: string;
  itinerary_text: string;
  flight: TripPlanFlightDetail | null;
  hotel: TripPlanHotelDetail | null;
  total_price: number | null;
  is_template: boolean;
  share_token: string;
  created_at: string;
  updated_at: string;
}

export interface PublicTripPlan extends TripPlan {
  agency_name: string;
  agency_logo_url: string | null;
  agency_brand_color: string | null;
  agency_contact_email: string | null;
  agency_contact_phone: string | null;
  agency_website: string | null;
  agency_public_key: string | null;
}

/** List-row shape (list_trip_plans) — a leaner projection than the full detail. */
export interface TripPlanListItem {
  id: number;
  lead_id: number | null;
  lead_name: string | null;
  source: "manual" | "ai" | "ai_chat";
  title: string;
  origin: string;
  destination: string;
  start_date: string | null;
  end_date: string | null;
  total_price: number | null;
  currency: string;
  is_template: boolean;
  share_token: string;
  created_at: string;
  updated_at: string;
}

/** Draft returned by POST /agency/trip-plans/ai-generate — not persisted,
 * the agency reviews/edits it in the same editor before explicitly saving. */
export interface TripPlanAiDraft {
  title: string;
  origin: string;
  destination: string;
  start_date: string | null;
  end_date: string | null;
  adults: number;
  budget: number | null;
  currency: string;
  summary: string;
  itinerary_text: string;
  flight: TripPlanFlightDetail | null;
  hotel: TripPlanHotelDetail | null;
  total_price: number | null;
}

/** One row from GET /agency/trip-plans/generated — a trip the AI chat
 * planner generated for a traveler on the agency's own widget (reads the
 * same trip_searches table as a lead's/visitor's own plan history, just
 * listed across the whole agency). Distinct from the agency-authored/
 * AI-drafted TripPlan above — this is what a VISITOR built for themself. */
export interface GeneratedTripPlan {
  id: number;
  thread_id: string;
  thread_title: string | null;
  query: string;
  trip_request: TripRequestData | null;
  status: "pending" | "awaiting_human" | "completed" | "failed";
  lead_id: number | null;
  lead_name: string | null;
  lead_email: string | null;
  lead_phone: string | null;
  pdf_url: string | null;
  has_itinerary: boolean;
  created_at: string;
  completed_at: string | null;
  /** How many times (and via which channel) an agency has already
   * followed up about this search — see agencyApi.tripPlans.
   * sendGeneratedFollowUp below. */
  followups_total: number;
  followups_email: number;
  followups_whatsapp: number;
  last_followup_at: string | null;
}

export interface FeedbackEntry {
  id: number;
  rating: number | null;
  comment: string;
  created_at: string;
  lead_id: number | null;
  lead_name: string | null;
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

export type BookingChannel = "flight_booking" | "flight_booking_hold" | "hotel_booking";
export type BookingDashboardStatus = "pending" | "on_hold" | "booked" | "failed";

/** A real flight/hotel purchase — distinct from the ordinary lead
 * pipeline (see repo.py's _BOOKING_BASE_CONDITION). `flight_order_id`
 * and everything after it are null for a hotel booking (no real Duffel
 * order step yet) or a lead an agency marked booked by hand. */
export interface Booking {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  source: string;
  agency_id: number;
  created_at: string;
  updated_at: string;
  booking_value_cents: number | null;
  booking_currency: string | null;
  commission_cents: number | null;
  payment_collected_by: "agency" | "platform_stripe" | "platform_paddle" | "platform_sandbox" | null;
  stripe_checkout_session_id: string | null;
  payment_reference: string | null;
  flight_order_id: number | null;
  offer_id: string | null;
  order_type: "instant" | "hold" | null;
  flight_order_status: "pending" | "booked" | "on_hold" | "failed" | null;
  booking_reference: string | null;
  duffel_order_id: string | null;
  hold_expires_at: string | null;
  error_message: string | null;
  flight_payment_gateway: "stripe" | "paddle" | "sandbox" | null;
  flight_total_amount: string | null;
  flight_currency: string | null;
  revalidated_amount: string | null;
  revalidated_currency: string | null;
  /** The dashboard's own folded-together status — see repo.py's _BOOKING_STATUS_EXPR. */
  booking_status: BookingDashboardStatus;
}

export interface AdminBooking extends Booking {
  agency_name: string;
}

export interface BookingTotalsByCurrency {
  currency: string;
  booking_count: number;
  total_value_cents: number;
  total_commission_cents: number;
  platform_collected_cents: number;
}

export interface BookingTotals {
  by_currency: BookingTotalsByCurrency[];
}

/** A preview only — nothing is cancelled yet. `refund_amount` is Duffel's
 * own quote for the PROVIDER portion; never assume this equals the full
 * amount the traveler paid (an airline cancellation penalty can make it
 * lower). The customer refund is decided when the request is reviewed. */
export interface CancellationQuote {
  id: string;
  refund_amount: string | null;
  refund_currency: string | null;
  expires_at: string | null;
}

/** Asking for a cancellation does not cancel anything or move money: it opens a refund request that the Plan To Travel team decides.
 * The airline order is cancelled, and the customer refunded, when that request is approved. */
export interface CancellationResult {
  requested: true;
  refund_request: string;
  status: string;
  message: string;
}

export interface AdminLeadDetail extends AdminLead {
  plans: LeadPlan[];
}

export type DemoRequestStatus = "new" | "contacted" | "scheduled" | "completed" | "dismissed";

/** The "Request a demo" form on /for-agencies — not tied to any agency,
 * since whoever submits it doesn't have an account yet. */
/** One thing waiting for the platform team (an agency's request, a refund, a signup...). It stays until dismissed. */
export interface AdminNotification {
  id: number;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  agency_id: number | null;
  created_at: string;
}

export interface ContactMessage {
  id: number;
  name: string;
  email: string;
  company: string | null;
  phone: string | null;
  business_type: string | null;
  interest: string | null;
  message: string;
  email_status: "pending" | "sent" | "failed" | "disabled";
  created_at: string;
}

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
  /** Meta's receipt for a message an agent sent (the AI's own replies carry none). */
  delivery_status?: "sent" | "delivered" | "read" | "failed" | null;
  delivery_error?: string | null;
}

/** What an agent needs when a conversation is handed from the AI to a person
 * (built server-side by app/platform/handoff.py). */
export interface HandoffSummary {
  reason: string;
  why: string;
  recommended_action: string;
  customer: { name: string | null; phone: string | null; email: string | null };
  trip: {
    reference: string | null; origin: string | null; destination: string | null; dates: string | null;
    travellers: string | null; budget: number | null; flight: string | null; hotel: string | null;
    version: string | null; check: string[];
  };
  open_question: string | null;
  failures_in_a_row: number;
  generated_at: string;
}

export interface WhatsAppInboxItem {
  id: number;
  lead_id: number | null;
  wa_id: string;
  name: string | null;
  email: string | null;
  lead_status: LeadStatus;
  human_takeover: boolean;
  lifecycle: WhatsAppLifecycle;
  lifecycle_reason: string | null;
  follow_up_due_at: string | null;
  marketing_opt_out: boolean;
  assigned_user_id: number | null;
  /** When the customer last wrote: the nearest thing to "last seen" WhatsApp gives a business. */
  last_inbound_at: string;
  last_content: string | null;
  last_role: "user" | "assistant" | "system" | null;
  last_at: string;
  unread_count: number;
  trip_ref: string | null;
}

export type WhatsAppInboxFilter = "all" | "unread" | "open" | "handoff" | "closed" | "follow_up" | "mine";
export interface WhatsAppInboxProfile {
  id: number;
  wa_id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  source: string | null;
  lead_status: LeadStatus;
  notes: string | null;
  language: "en" | "ar";
  first_contact_at: string;
  last_inbound_at: string;
  lead_since: string | null;
  marketing_opt_out: boolean;
  assigned_user_id: number | null;
  assigned_to: string | null;
  from_customer: number;
  to_customer: number;
  trips: { public_ref: string; destination: string | null }[];
}

export interface WhatsAppFileLink {
  url: string;
  label: string;
  created_at: string;
  is_pdf: boolean;
}
export type WhatsAppLifecycle = "active" | "paused" | "closed" | "follow_up_required";
export interface WhatsAppConversationEvent {
  kind: "lifecycle" | "opt_out" | "opt_in" | "assignment";
  from_value: string | null;
  to_value: string | null;
  reason: string | null;
  actor: string;
  created_at: string;
}

export interface WhatsAppInboxPage {
  conversation: Omit<WhatsAppInboxItem, "last_content" | "last_role" | "last_at" | "unread_count" | "trip_ref"> & { last_inbound_at: string };
  messages: WhatsAppMessage[];
  has_more: boolean;
  /** Minutes without an agent reply after which the AI takes the chat back. */
  ai_resume_minutes: number;
  /** Everything we sent at or before these times reached / was read on the customer's phone. */
  delivered_through: string | null;
  read_through: string | null;
  /** WhatsApp allows free-form messages only within 24 hours of the customer's last message. */
  window_open: boolean;
  window_closes_at: string | null;
  template_configured: boolean;
}

export interface WhatsAppConversation {
  wa_id: string;
  contact_name: string | null;
  human_takeover: boolean;
  /** Present while a person has the conversation after a handoff. */
  handoff_summary?: HandoffSummary | null;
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
  /** The approved template used to start a chat or reopen one after 24 hours. */
  outreach_template_name: string | null;
  outreach_template_lang: string;
  outreach_template_body: string | null;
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
  /** Plan To Travel's own website, reported on its own: main-agency figures, plus platform-minus-main for the independents. */
  main_agency: {
    agency: { id: number; name: string; slug: string };
    overview: { current: Funnel; previous: Funnel; series: SeriesPoint[] };
    independent_current: Funnel;
    /** Bookings made on the main website, per currency (never summed across currencies). The main agency's
     * markup is the platform's own revenue. */
    bookings: { by_currency: { currency: string; booking_count: number; total_value_cents: number; ledger_agency_markup_cents: number }[] };
  } | null;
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
  /** True while the agency has no credits: the page opens but nothing that does work (search, plan, enquiry,
   * booking) runs. The server refuses those requests too (402); this only lets the page say so. */
  service_paused?: boolean;
  service_message?: string | null;
}

export interface PaymentGatewayInfo {
  /** Agency SaaS billing's own primary-gateway toggle — NOT which
   * gateway a traveler booking uses, see booking_gateway below. */
  primary: "stripe" | "paddle";
  stripe_enabled: boolean;
  paddle_enabled: boolean;
  /** The travel payment provider a traveller's flight/hotel "Book now" payment uses (never Paddle), or null when online travel
   * payment is not enabled. The browser never assumes a provider: it follows `redirect_url` from the book endpoint. */
  booking_gateway: "sandbox" | "stripe" | null;
  /** Agency SOFTWARE billing only (plans and credit packs): safe to expose, needed to initialise Paddle.js there. */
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
  /** Distinct flights found before the list was trimmed to the best ones. */
  total_found?: number;
  nonstop_found?: number;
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

/** A pay-now checkout just started: the browser goes to `redirect_url` (the provider's hosted page, or our own /pay page). */
export interface CheckoutResult {
  provider: "sandbox" | "stripe";
  gateway: "sandbox" | "stripe";
  /** The provider's reference for this payment (the id the confirmation page polls with). */
  reference: string;
  transaction_id: string;
  checkout_url: string | null;
  /** Our own secure, expiring payment page for this payment. */
  pay_url: string;
  /** Where to send the browser next. */
  redirect_url: string;
}

/** A flight was held (space + price reserved, nothing charged yet) —
 * returned directly instead of a checkout, since there's no payment step
 * at all until the hold is paid off. */
export interface FlightHoldResult {
  held: true;
  order_request_id: number;
  booking_reference: string | null;
  hold_expires_at: string | null;
  total_amount: string;
  currency: string;
}

export type FlightBookingResult = CheckoutResult | FlightHoldResult;

export interface BookingStatus {
  status: "pending" | "booked" | "failed";
  /** What was bought: a flight is ticketed automatically, a hotel is confirmed by an agent after payment. */
  kind?: "flight" | "hotel";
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
  /** True when the cards came back without live prices (nothing had been
   * built yet) — the real prices are being fetched in the background, so
   * the page re-checks shortly. */
  pending?: boolean;
  /** True when this is the last good bundle, being refreshed behind the scenes. */
  stale?: boolean;
  generated_at?: string;
}

// --- session ------------------------------------------------------------------

const TOKEN_KEY = "ptt_token";
const USER_KEY = "ptt_user";

// A super admin's explicit "work inside the main agency's dashboard" session lives in sessionStorage,
// so it is scoped to THIS tab only: the normal admin session in localStorage is untouched and other tabs
// stay in the admin console. While it exists it is the token every request in this tab uses.
const ACTING_TOKEN_KEY = "ptt_acting_token";
const ACTING_USER_KEY = "ptt_acting_user";

export function isActingSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(sessionStorage.getItem(ACTING_TOKEN_KEY));
  } catch {
    return false;
  }
}

export function beginActingSession(session: Session) {
  try {
    sessionStorage.setItem(ACTING_TOKEN_KEY, session.access_token);
    sessionStorage.setItem(ACTING_USER_KEY, JSON.stringify(session.user));
  } catch {
    // blocked storage: the acting session simply can't start
  }
}

export function endActingSession() {
  try {
    sessionStorage.removeItem(ACTING_TOKEN_KEY);
    sessionStorage.removeItem(ACTING_USER_KEY);
  } catch {
    // ignore
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return sessionStorage.getItem(ACTING_TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredUser(): SessionUser | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(ACTING_USER_KEY) ?? localStorage.getItem(USER_KEY);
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
  clearStaffCustomer();
  if (isActingSession()) {
    endActingSession(); // an expired acting session ends only itself; the admin's own session stays
    return;
  }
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
export function adminWebSocketUrl(): string | null {
  const token = getToken();
  if (!token) return null;
  return `${API_BASE_URL.replace(/^http/, "ws")}/api/admin/notifications/ws?token=${encodeURIComponent(token)}`;
}

export function agencyWebSocketUrl(): string | null {
  const token = getToken();
  if (!token) return null;
  const wsBase = API_BASE_URL.replace(/^http/, "ws");
  return `${wsBase}/api/agency/ws?token=${encodeURIComponent(token)}`;
}

// --- transport ------------------------------------------------------------------

async function errorFrom(res: Response): Promise<ApiError> {
  let detail = res.statusText || "Request failed";
  let data: Record<string, unknown> | undefined;
  try {
    const body = await res.json();
    if (typeof body.detail === "string") detail = body.detail;
    else if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      // FastAPI validation error — surface the first message, minus pydantic's "Value error, " prefix.
      detail = String(body.detail[0].msg).replace(/^Value error, /, "");
    } else if (body.detail && typeof body.detail === "object") {
      // A structured detail (e.g. book_flight's 409 price-changed
      // response) — human-readable message plus extra fields a caller
      // can act on (see ApiError.data).
      detail = typeof body.detail.message === "string" ? body.detail.message : detail;
      data = body.detail;
    }
  } catch {
    // non-JSON error body
  }
  return new ApiError(detail, res.status, data);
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

export async function authRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getToken();
  const res = await request(path, init, token ? { Authorization: `Bearer ${token}` } : {});
  if (res.status === 401) {
    clearSession();
    redirectToLogin();
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

/** A 204 No Content (every DELETE endpoint) — and, defensively, any other
 * response with a genuinely empty body — has nothing for `.json()` to
 * parse; calling it anyway throws "Unexpected end of JSON input" even
 * though the request itself succeeded, which previously surfaced as a
 * spurious error toast on an otherwise-successful delete. */
async function parseJsonBody<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function authJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  return parseJsonBody<T>(await authRequest(path, init));
}

/** Agency staff who are signed in to their dashboard in this browser and open their agency's planner: forward the dashboard pass on flight and hotel
 * calls so the server can see the booking is the agency's own (it decides: the user must belong to the agency whose site this is, and then no agency
 * markup is added, only the platform fee). The browser never decides the price. */
function staffPass(path: string): Record<string, string> {
  if (!/^\/api\/public\/(flights|hotels|bookings)/.test(path)) return {};
  const token = getToken();
  const user = getStoredUser();
  return token && user && (user.role === "agency_admin" || user.role === "agency_agent") ? { Authorization: `Bearer ${token}` } : {};
}

export async function publicJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await request(path, init, { ...tenantHeaders(), ...staffPass(path) });
  if (!res.ok) throw await errorFrom(res);
  return parseJsonBody<T>(res);
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export const json = (body: unknown) => JSON.stringify(body);

// --- auth -----------------------------------------------------------------------

/** Sign-in is two steps for an account with two-factor on: the password gives a short-lived challenge, a code completes it. */
export type LoginResult = { session: Session } | { mfaToken: string };

export async function login(email: string, password: string): Promise<LoginResult> {
  const res = await request("/api/auth/login", { method: "POST", body: json({ email, password }) });
  if (!res.ok) throw await errorFrom(res);
  const body = (await res.json()) as Session | { mfa_required: true; mfa_token: string };
  if ("mfa_required" in body) return { mfaToken: body.mfa_token };
  saveSession(body);
  return { session: body };
}

export async function verifyLoginCode(mfaToken: string, code: string): Promise<Session & { recovery_codes_left?: number }> {
  const res = await request("/api/auth/mfa/verify-login", { method: "POST", body: json({ mfa_token: mfaToken, code }) });
  if (!res.ok) throw await errorFrom(res);
  const session = (await res.json()) as Session & { recovery_codes_left?: number };
  saveSession(session);
  return session;
}

export async function forgotPassword(email: string): Promise<void> {
  const res = await request("/api/auth/forgot-password", { method: "POST", body: json({ email }) });
  if (!res.ok) throw await errorFrom(res);
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const res = await request("/api/auth/reset-password", { method: "POST", body: json({ token, new_password: newPassword }) });
  if (!res.ok) throw await errorFrom(res);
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
  mfaStatus: () => authJson<{ enabled: boolean; recovery_codes_left: number }>("/api/auth/mfa"),
  mfaSetup: (password: string) =>
    authJson<{ secret: string; otpauth_uri: string }>("/api/auth/mfa/setup", { method: "POST", body: json({ password }) }),
  mfaEnable: (code: string) =>
    authJson<{ enabled: true; recovery_codes: string[] }>("/api/auth/mfa/enable", { method: "POST", body: json({ code }) }),
  mfaDisable: (password: string, code: string) =>
    authJson<{ enabled: false }>("/api/auth/mfa/disable", { method: "POST", body: json({ password, code }) }),
  mfaNewRecoveryCodes: (password: string, code: string) =>
    authJson<{ recovery_codes: string[] }>("/api/auth/mfa/recovery-codes", { method: "POST", body: json({ password, code }) }),
  /** Every session of this user, on every device, stops working; the caller signs in again. */
  signOutEverywhere: () => authJson<{ ok: true }>("/api/auth/sessions/revoke-all", { method: "POST" }),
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

  bookings: {
    list: (p: { status?: BookingDashboardStatus | null; channel?: BookingChannel | null; q?: string; limit?: number; offset?: number } = {}) =>
      authJson<{ bookings: Booking[]; total: number }>(`/api/agency/bookings${qs(p)}`),
    get: (leadId: number) => authJson<Booking>(`/api/agency/bookings/${leadId}`),
    totals: () => authJson<BookingTotals>("/api/agency/bookings/totals"),
    /** A PREVIEW only — nothing is cancelled yet. Shows the refund Duffel
     * would actually give (never assume a full refund — see
     * CancellationQuote's own fields). */
    cancelQuote: (leadId: number) =>
      authJson<CancellationQuote>(`/api/agency/bookings/${leadId}/cancel/quote`, { method: "POST" }),
    /** Actually cancels the Duffel order and refunds the traveler
     * proportionally — requires an agency admin. */
    cancelConfirm: (leadId: number) =>
      authJson<CancellationResult>(`/api/agency/bookings/${leadId}/cancel/confirm`, { method: "POST" }),
  },
  updateLead: (
    id: number,
    body: { status?: LeadStatus; notes?: string; phone?: string; booking_value_cents?: number; booking_currency?: string }
  ) => authJson<LeadDetail>(`/api/agency/leads/${id}`, { method: "PATCH", body: json(body) }),
  whatsappInbox: (p: { q?: string; filter?: WhatsAppInboxFilter; limit?: number; before_at?: string; before_id?: number } = {}) =>
    authJson<{ conversations: WhatsAppInboxItem[]; has_more: boolean }>(`/api/agency/whatsapp/inbox${qs(p)}`),
  whatsappInboxMessages: (id: number, p: { before_id?: number; limit?: number } = {}) =>
    authJson<WhatsAppInboxPage>(`/api/agency/whatsapp/inbox/${id}/messages${qs(p)}`),
  whatsappInboxSetLifecycle: (id: number, state: WhatsAppLifecycle, reason?: string) =>
    authJson<WhatsAppInboxPage["conversation"]>(`/api/agency/whatsapp/inbox/${id}/lifecycle`, { method: "POST", body: json({ state, reason }) }),
  whatsappInboxAssign: (id: number, assignToMe: boolean) =>
    authJson<WhatsAppInboxPage["conversation"]>(`/api/agency/whatsapp/inbox/${id}/assign`, { method: "POST", body: json({ assign_to_me: assignToMe }) }),
  whatsappInboxStart: (body: { lead_id: number } | { phone: string; name?: string }) =>
    authJson<{ conversation_id: number; lead_id: number }>("/api/agency/whatsapp/inbox/start", { method: "POST", body: json(body) }),
  whatsappInboxSendTemplate: (id: number) =>
    authJson<WhatsAppMessage>(`/api/agency/whatsapp/inbox/${id}/template`, { method: "POST" }),
  whatsappInboxProfile: (id: number) => authJson<WhatsAppInboxProfile>(`/api/agency/whatsapp/inbox/${id}/profile`),
  whatsappInboxLinks: (id: number) => authJson<{ links: WhatsAppFileLink[] }>(`/api/agency/whatsapp/inbox/${id}/links`),
  whatsappInboxHistory: (id: number) =>
    authJson<{ events: WhatsAppConversationEvent[] }>(`/api/agency/whatsapp/inbox/${id}/history`),
  whatsappInboxMarkRead: (id: number) => authJson<void>(`/api/agency/whatsapp/inbox/${id}/read`, { method: "POST" }),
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
  /** Same tier, emailed instead — `to_email` omitted falls back to the lead's email on file. */
  sendLeadProposalEmail: (id: number, destination: string, proposal: TripProposal, to_email?: string) =>
    authJson<{ sent_to: string; pdf_url: string }>(`/api/agency/leads/${id}/proposals/send-email`, {
      method: "POST",
      body: json({ destination, ...proposal, to_email: to_email || undefined }),
    }),
  /** Persists a tier drafted from this lead's own stored search as a trip
   * plan — the lead's trip_request is looked up server-side, so no
   * destination/dates/adults need to be passed. Returns the created
   * TripPlan (share_token and all), same as saveProposalTierFromPlanner. */
  saveLeadProposalTier: (id: number, proposal: TripProposal, is_template = false) =>
    authJson<TripPlan>(`/api/agency/leads/${id}/proposals/save`, {
      method: "POST",
      body: json({ ...proposal, is_template }),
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

  feedback: (p: { limit?: number; offset?: number } = {}) =>
    authJson<{ feedback: FeedbackEntry[]; total: number; rated_count: number; average_rating: number | null }>(
      `/api/agency/feedback${qs(p)}`
    ),

  sentProposals: (p: { search?: string; sort?: ListSort; limit?: number; offset?: number } = {}) =>
    authJson<{ proposals: SentProposal[]; total: number }>(`/api/agency/proposals${qs(p)}`),

  /** Agency-authored custom proposals — built in the dashboard's own
   * editor rather than generated from a lead's search (contrast with
   * sentProposals above). */
  customProposals: {
    list: (p: { is_template?: boolean; search?: string; sort?: ListSort; limit?: number; offset?: number } = {}) =>
      authJson<{ proposals: CustomProposalListItem[]; total: number }>(`/api/agency/proposals/custom${qs(p)}`),
    get: (id: number) => authJson<CustomProposal>(`/api/agency/proposals/custom/${id}`),
    create: (body: {
      lead_id?: number | null; title: string; destination?: string; cover_image_url?: string; price?: number | null;
      currency?: string; valid_until?: string | null; summary?: string; blocks?: ProposalBlock[]; is_template?: boolean;
    }) => authJson<CustomProposal>("/api/agency/proposals/custom", { method: "POST", body: json(body) }),
    update: (
      id: number,
      body: Partial<{
        lead_id: number | null; title: string; destination: string; cover_image_url: string; price: number | null;
        currency: string; valid_until: string | null; summary: string; blocks: ProposalBlock[]; is_template: boolean;
      }>
    ) => authJson<CustomProposal>(`/api/agency/proposals/custom/${id}`, { method: "PATCH", body: json(body) }),
    remove: (id: number) => authJson<void>(`/api/agency/proposals/custom/${id}`, { method: "DELETE" }),
    duplicate: (id: number) => authJson<CustomProposal>(`/api/agency/proposals/custom/${id}/duplicate`, { method: "POST" }),
    /** Fetches the PDF through an authenticated request (a plain link can't carry the bearer token) and opens it in a new tab. */
    async previewPdf(id: number): Promise<void> {
      const res = await authRequest(`/api/agency/proposals/custom/${id}/pdf`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    sendEmail: (id: number, body: { to_email?: string | null } = {}) =>
      authJson<{ sent_to: string }>(`/api/agency/proposals/custom/${id}/send-email`, { method: "POST", body: json(body) }),
    sendWhatsApp: (id: number, body: { to_phone?: string | null } = {}) =>
      authJson<{ sent_to: string }>(`/api/agency/proposals/custom/${id}/send-whatsapp`, { method: "POST", body: json(body) }),
  },

  /** "Write/improve this text" assist, used by any text field in the
   * custom-proposal editor (the summary, or any text block). */
  proposalAiAssist: (body: { brief: string; current_text?: string }) =>
    authJson<{ text: string }>("/api/agency/proposals/ai-assist", { method: "POST", body: json(body) }),

  /** Structured trip plans — manually built or AI-drafted, shareable the
   * same way as custom proposals (link/email/WhatsApp). */
  tripPlans: {
    list: (
      p: {
        is_template?: boolean; source?: "manual" | "ai"; search?: string; sort?: ListSort;
        limit?: number; offset?: number;
      } = {}
    ) => authJson<{ trip_plans: TripPlanListItem[]; total: number }>(`/api/agency/trip-plans${qs(p)}`),
    get: (id: number) => authJson<TripPlan>(`/api/agency/trip-plans/${id}`),
    create: (body: {
      lead_id?: number | null; title: string; origin?: string; destination?: string; start_date?: string | null;
      end_date?: string | null; adults?: number; budget?: number | null; currency?: string; cover_image_url?: string;
      summary?: string; itinerary_text?: string; flight?: TripPlanFlightDetail | null; hotel?: TripPlanHotelDetail | null;
      total_price?: number | null; is_template?: boolean;
    }) => authJson<TripPlan>("/api/agency/trip-plans", { method: "POST", body: json(body) }),
    update: (
      id: number,
      body: Partial<{
        lead_id: number | null; title: string; origin: string; destination: string; start_date: string | null;
        end_date: string | null; adults: number; budget: number | null; currency: string; cover_image_url: string;
        summary: string; itinerary_text: string; flight: TripPlanFlightDetail | null; hotel: TripPlanHotelDetail | null;
        total_price: number | null; is_template: boolean;
      }>
    ) => authJson<TripPlan>(`/api/agency/trip-plans/${id}`, { method: "PATCH", body: json(body) }),
    remove: (id: number) => authJson<void>(`/api/agency/trip-plans/${id}`, { method: "DELETE" }),
    duplicate: (id: number) => authJson<TripPlan>(`/api/agency/trip-plans/${id}/duplicate`, { method: "POST" }),
    async previewPdf(id: number): Promise<void> {
      const res = await authRequest(`/api/agency/trip-plans/${id}/pdf`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    sendEmail: (id: number, body: { to_email?: string | null } = {}) =>
      authJson<{ sent_to: string }>(`/api/agency/trip-plans/${id}/send-email`, { method: "POST", body: json(body) }),
    sendWhatsApp: (id: number, body: { to_phone?: string | null } = {}) =>
      authJson<{ sent_to: string }>(`/api/agency/trip-plans/${id}/send-whatsapp`, { method: "POST", body: json(body) }),
    /** One-shot AI draft — reuses the client-side planner's own itinerary
     * writer, bypassing the conversational graph. Not persisted; review/
     * edit the returned draft, then create() explicitly to save it. */
    aiGenerate: (body: {
      origin?: string; destination: string; start_date?: string | null; end_date?: string | null; adults?: number;
      budget?: number | null; currency?: string; preferences?: string; wants_flights?: boolean; wants_hotels?: boolean;
    }) => authJson<TripPlanAiDraft>("/api/agency/trip-plans/ai-generate", { method: "POST", body: json(body) }),
    /** The free-text version of aiGenerate — "Plan a 7-day trip to Japan
     * for 2 adults" in, the same TripPlanAiDraft shape out. The backend
     * parses the sentence into structured fields, then runs the identical
     * search-and-draft pipeline. */
    aiGenerateFromText: (body: { request: string; wants_flights?: boolean; wants_hotels?: boolean }) =>
      authJson<TripPlanAiDraft>("/api/agency/trip-plans/ai-generate-from-text", { method: "POST", body: json(body) }),
    /** Drafts/revises just the day-by-day itinerary field from whatever
     * else is already filled in on the form — no flight/hotel search
     * (contrast with aiGenerate above). Passing the current itinerary
     * text asks it to revise that draft rather than start fresh. */
    aiItinerary: (body: {
      title?: string; origin?: string; destination: string; start_date?: string | null; end_date?: string | null;
      adults?: number; summary?: string; flight?: TripPlanFlightDetail | null; hotel?: TripPlanHotelDetail | null;
      brief?: string; current_itinerary?: string;
    }) => authJson<{ itinerary_text: string }>("/api/agency/trip-plans/ai-itinerary", { method: "POST", body: json(body) }),
    /** Every trip the AI chat planner has generated for a traveler on this
     * agency's own widget — across every lead/visitor, distinct from the
     * agency-authored/AI-drafted plans list() above. */
    listGenerated: (p: { search?: string; sort?: ListSort; limit?: number; offset?: number } = {}) =>
      authJson<{ generated_plans: GeneratedTripPlan[]; total: number }>(`/api/agency/trip-plans/generated${qs(p)}`),
    /** A nudge about a trip a visitor was planning (or finished planning)
     * on the website widget — falls back to the linked lead's own email/
     * phone if `to_email`/`to_phone` aren't given. Every send is logged,
     * reflected in the row's own `followups_*` counts on the next list(). */
    sendGeneratedFollowUp: (
      tripSearchId: number,
      body: { channel: "email" | "whatsapp"; to_email?: string | null; to_phone?: string | null }
    ) => authJson<{ sent_to: string }>(`/api/agency/trip-plans/generated/${tripSearchId}/follow-up`, { method: "POST", body: json(body) }),
    /** Saves the result of a conversational agency-ai-planner session
     * (agencyApi.aiPlanner below) once it reaches its "approval" step —
     * the interrupt's own trip_request/selected flight/selected hotel/
     * itinerary, converted into a trip plan server-side. */
    createFromPlanner: (body: {
      lead_id?: number | null; is_template?: boolean; trip_request: TripRequestData;
      selected_flight?: FlightOfferOption | null; selected_hotel?: HotelOfferOption | null; itinerary_text: string;
    }) => authJson<TripPlan>("/api/agency/trip-plans/from-planner", { method: "POST", body: json(body) }),
  },

  /** The live "proposal planner" — same conversational chat/search as
   * aiPlanner below, but once it reaches "approval" it drafts 2-3 priced
   * tiers (generateProposalsFromPlanner) from the interrupt's own
   * all_flight_options/all_hotel_options instead of saving a single plan,
   * then each tier is persisted via saveProposalTierFromPlanner (shows up
   * in "My trip plans", sent from there like any other). */
  generateProposalsFromPlanner: (body: { trip_request: TripRequestData; flight_options: FlightOfferOption[]; hotel_options: HotelOfferOption[] }) =>
    authJson<{ proposals: TripProposal[] }>("/api/agency/proposals/from-planner", { method: "POST", body: json(body) }),
  saveProposalTierFromPlanner: (body: {
    lead_id?: number | null; is_template?: boolean; trip_request: TripRequestData;
    label: string; title: string; pitch?: string; total_price: number; currency: string;
    flight?: Record<string, unknown> | null; hotel?: Record<string, unknown> | null; itinerary_text?: string;
  }) => authJson<TripPlan>("/api/agency/proposals/from-planner/save", { method: "POST", body: json(body) }),
  /** Renders exactly the PDF a tier would be sent as — no save/send side
   * effect, same blob-fetch pattern as customProposals.previewPdf below
   * (the route needs the bearer token, so a plain `<a href>` won't work). */
  async previewProposalPdf(body: {
    destination: string; label: string; title: string; pitch?: string; total_price: number; currency: string;
    flight?: Record<string, unknown> | null; hotel?: Record<string, unknown> | null; itinerary_text?: string;
  }): Promise<void> {
    const res = await authRequest("/api/agency/proposals/preview-pdf", { method: "POST", body: json(body) });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },

  /** The agency dashboard's own conversational AI trip planner — the
   * exact same LangGraph engine (clarifying questions, flight/hotel
   * selection with skip, approval) as the client-facing chat widget
   * (see lib/chatApi.ts, which this reuses types from), but authenticated
   * as the signed-in agency user instead of an anonymous website visitor.
   * A finished plan is saved via tripPlans.createFromPlanner above. */
  aiPlanner: {
    createThread: (title?: string) =>
      authJson<ThreadSummary>("/api/agency/ai-planner/threads", { method: "POST", body: json(title ? { title } : {}) }),
    listThreads: () => authJson<{ threads: ThreadSummary[] }>("/api/agency/ai-planner/threads").then((r) => r.threads),
    deleteThread: (threadId: string) => authJson<void>(`/api/agency/ai-planner/threads/${threadId}`, { method: "DELETE" }),
    getMessages: (threadId: string) =>
      authJson<{ messages: ChatMessage[] }>(`/api/agency/ai-planner/threads/${threadId}/messages`).then((r) => r.messages),
    turn: (threadId: string, body: { message?: string; resume?: Record<string, unknown>; language?: string }) =>
      authJson<TurnResult>(`/api/agency/ai-planner/threads/${threadId}/turn`, { method: "POST", body: json(body) }),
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
    /** The approved template that starts a chat. {{1}} = customer's first name, {{2}} = agency name. */
    setOutreachTemplate: (body: { name: string | null; language: string; body: string | null }) =>
      authJson<WhatsAppChannel>("/api/agency/whatsapp/outreach-template", { method: "PUT", body: json(body) }),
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
  /** Starts an explicit, short-lived session inside the platform's own (main) agency dashboard. */
  startMainAgencySession: () => authJson<Session>("/api/admin/main-agency/session", { method: "POST" }),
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

  bookings: {
    list: (p: {
      agency_id?: number | null; status?: BookingDashboardStatus | null; channel?: BookingChannel | null;
      q?: string; limit?: number; offset?: number;
    } = {}) => authJson<{ bookings: AdminBooking[]; total: number }>(`/api/admin/bookings${qs(p)}`),
    totals: (agencyId?: number | null) => authJson<BookingTotals>(`/api/admin/bookings/totals${qs({ agency_id: agencyId })}`),
  },

  notifications: () => authJson<{ items: AdminNotification[]; count: number }>("/api/admin/notifications"),
  dismissNotification: (id: number) => authJson<{ ok: true; count: number }>(`/api/admin/notifications/${id}/dismiss`, { method: "POST" }),
  dismissAllNotifications: () => authJson<{ dismissed: number; count: number }>("/api/admin/notifications/dismiss-all", { method: "POST" }),
  contactMessages: (p: { limit?: number; offset?: number } = {}) =>
    authJson<{ messages: ContactMessage[]; total: number }>(`/api/admin/contact-messages${qs(p)}`),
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
  /** The "continue on Plan To Travel" button of an offline agency's page. */
  continueOnMain: (intent: string) => publicJson<{ url: string }>("/api/public/continue-on-main", { method: "POST", body: json({ intent }) }),
  /** USD-based rates for every currency the agency "display currency"
   * setting can convert into/out of — see lib/currency.ts, which fetches
   * this once per session and caches it client-side on top of the
   * server's own cache. */
  fxRates: () => publicJson<{ base: string; rates: Record<string, number> }>("/api/public/fx-rates"),
  plans: () => publicJson<PublicPlans>("/api/public/plans"),
  packages: (destination?: string) =>
    publicJson<{ packages: PublicPackage[] }>(`/api/public/packages${qs({ destination })}`),
  package: (id: number) => publicJson<PublicPackage>(`/api/public/packages/${id}`),
  /** The public, unauthenticated share-link page for an agency-authored
   * custom proposal — see routers/public.py's public_custom_proposal.
   * No X-Agency-Key header involved; the share token alone resolves it. */
  customProposal: (token: string) => publicJson<PublicCustomProposal>(`/api/public/proposals/${encodeURIComponent(token)}`),
  customProposalPdfUrl: (token: string) => `${API_BASE_URL}/api/public/proposals/${encodeURIComponent(token)}/pdf`,
  tripPlan: (token: string) => publicJson<PublicTripPlan>(`/api/public/trip-plans/${encodeURIComponent(token)}`),
  tripPlanPdfUrl: (token: string) => `${API_BASE_URL}/api/public/trip-plans/${encodeURIComponent(token)}/pdf`,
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
    children?: number; infants?: number; cabin_class?: string; max_stops?: number;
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
  /** Starts a real checkout (with the configured travel payment provider: see `redirect_url` in the response) for one
   * specific flight offer. The backend re-verifies the offer's live
   * price/eligibility against Duffel first — a 409 means the price moved
   * (its `detail` carries `new_total_amount`/`new_currency`, see
   * ApiError.data, for a "price changed, confirm?" prompt), a 410 means
   * the offer expired. `hold: true` instead reserves the flight (no
   * payment at all, paid later) and returns a FlightHoldResult directly —
   * only actually honored when the offer supports it; navigate to
   * `redirect_url`. For flights, a pay-now booking is what actually creates
   * the real Duffel order (an actual PNR) once payment clears. */
  bookFlight: (body: BookingContact & {
    origin: string; destination: string; departure_date: string; return_date?: string | null;
    adults: number; total_amount: string; currency: string;
    offer_id: string; passenger_ids: string[]; passengers: FlightPassengerInfo[]; hold?: boolean;
    selected_baggage?: { service_id: string; quantity: number }[];
  }) => publicJson<FlightBookingResult>("/api/public/flights/book", { method: "POST", body: json(body) }),
  /** Extra baggage this specific offer supports — fetched on demand at
   * checkout, not bundled into search/fare-options. */
  flightOfferExtras: (offerId: string) =>
    publicJson<{ baggage_services: BaggageService[] }>(`/api/public/flights/offers/${encodeURIComponent(offerId)}/extras`),
  /** Starts a real checkout to pay off a previously-held flight
   * (FlightHoldResult.order_request_id) — same CheckoutResult shape as
   * bookFlight's pay-now path (provider/reference/redirect_url). */
  payFlightHold: (orderRequestId: number) =>
    publicJson<CheckoutResult>(`/api/public/flights/holds/${orderRequestId}/pay`, { method: "POST" }),
  bookHotel: (body: BookingContact & {
    hotel_name: string; city: string; check_in: string; check_out: string;
    adults: number; total_amount: string; currency: string; hotel_id?: string;
  }) => publicJson<CheckoutResult>("/api/public/hotels/book", { method: "POST", body: json(body) }),
  bookingStatus: (sessionId: string) =>
    publicJson<BookingStatus>(`/api/public/bookings/status${qs({ session_id: sessionId })}`),
  /** Best-effort nudge after the customer returns from paying — doesn't depend on a webhook being configured or this server being
   * publicly reachable. Never throws meaningfully to the caller (the status poll is the real source of truth); errors are swallowed. */
  syncPayment: (reference: string) =>
    publicJson<{ ok: true }>(`/api/public/bookings/sync-payment${qs({ reference })}`, { method: "POST" }).catch(() => undefined),
  /** "Email plan": uploads the PDF and e-mails it (as an attachment) to the address. Rejects unless it really went out. */
  emailPlan: (tripSearchId: number, pdf: Blob, to: { email: string; name: string }): Promise<{ ok: true; email: string }> => {
    const form = new FormData();
    form.append("file", pdf, "itinerary.pdf");
    form.append("email", to.email);
    form.append("name", to.name);
    return publicJson<{ ok: true; email: string }>(`/api/public/plans/${tripSearchId}/email`, { method: "POST", body: form });
  },
  /** Voice typing on phones: a short recorded clip in, the text out (the audio is not kept). */
  transcribe: (audio: Blob, language: "en" | "ar"): Promise<{ text: string }> => {
    const form = new FormData();
    form.append("audio", audio, `voice.${(audio.type.split("/")[1] || "webm").split(";")[0]}`);
    return publicJson<{ text: string }>(`/api/public/transcribe${qs({ language })}`, { method: "POST", body: form });
  },
  sendContactMessage: (body: {
    name: string;
    email: string;
    company?: string | null;
    phone?: string | null;
    business_type?: string | null;
    interest?: string | null;
    message: string;
    website?: string | null;
  }) => publicJson<{ ok: true }>("/api/public/contact", { method: "POST", body: json(body) }),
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

// --- Brand Studio (agency website configuration) ------------------------------------------------

export type SiteSectionType =
  | "hero" | "intro" | "destinations" | "packages" | "offers" | "categories" | "why_us" | "services" | "testimonials"
  | "trust" | "faq" | "rich_text" | "gallery" | "video" | "contact_cta" | "whatsapp_cta" | "final_cta" | "partners" | "inspiration";

export interface SiteSection {
  id: string;
  type: SiteSectionType;
  visible: boolean;
  props: Record<string, unknown> & { items?: Array<Record<string, string>> };
}

export interface SiteNavItem {
  id: string;
  label: string;
  kind: "builtin" | "page" | "external" | "custom";
  target: string;
  visible: boolean;
  new_tab: boolean;
  children: { label: string; url: string; visible: boolean; new_tab: boolean }[];
}

export interface SiteConfig {
  schema_version: number;
  identity: {
    display_name: string; short_name: string; tagline: string; slogan: string; intro: string; about: string; story: string; mission: string;
    category: string; specializations: string[]; target_customers: string; markets: string[]; location: string; phone: string; email: string;
    hours: string; license_note: string; socials: Record<string, string>;
  };
  assets: {
    logo_primary: string; logo_alt: string; logo_dark: string; logo_light: string; logo_icon: string; favicon: string; social_image: string; hero_image: string;
    logo_variant: string; logo_width: number; logo_background: string; partner_logos: { name: string; logo: string; url: string }[];
  };
  theme: {
    preset: string; colors: Record<string, string>; heading_font: string; body_font: string; heading_weight: number; body_weight: number; heading_scale: number;
    body_scale: number; line_height: number; letter_spacing: number; heading_transform: string; radius: number; spacing: string; content_width: number;
    card_style: string; button_style: string; shadow: string; header_height: number; grid_density: string;
  };
  header: {
    layout: string; sticky: boolean; background: string; text: string; nav: SiteNavItem[];
    cta: { visible: boolean; label: string; url: string };
    announcement: { enabled: boolean; text: string; url: string; background: string; text_color: string };
    show_phone: boolean; show_whatsapp: boolean;
  };
  footer: {
    layout: string; intro: string; copyright: string; columns: { title: string; links: { label: string; url: string; visible: boolean; new_tab: boolean }[] }[];
    show_contact: boolean; show_hours: boolean; show_address: boolean; show_socials: boolean; background: string; text: string;
  };
  home: { enabled: boolean; sections: SiteSection[] };
  pages: Record<string, { browser_title: string; heading: string; subtitle: string; intro: string; cta_label: string; cta_url: string; seo_title: string; seo_description: string }>;
  seo: { default_title: string; default_description: string; og_title: string; og_description: string; noindex: boolean };
  policies: { cancellation: string; booking_conditions: string; terms_addendum: string; privacy_notice: string; privacy_contact: string };
}

export interface SiteCustomPage {
  title: string; browser_title: string; seo_description: string; og_image: string; show_in_nav: boolean; show_in_footer: boolean; noindex: boolean; sections: SiteSection[];
}

export interface SiteLegalLink { kind: string; label: string; href: string; version: number | null; effective_date: string | null }

export interface PublicSite {
  customized: boolean;
  main?: boolean;
  preview: boolean;
  config: SiteConfig | null;
  pages: { slug: string; title: string; show_in_nav: boolean; show_in_footer: boolean }[];
  legal: { links: SiteLegalLink[]; powered_by: string; powered_by_url: string; responsibility: string; supplier_notice: string };
  version: number;
}

export interface SiteFieldSpec { key: string; kind: "text" | "long" | "rich" | "url" | "image" | "enum" | "int"; max?: number; min?: number; options?: string[] }

export interface StudioState {
  draft: SiteConfig;
  has_unpublished_changes: boolean;
  version: number;
  published_at: string | null;
  published_by: string | null;
  pages: { id: number; slug: string; status: "draft" | "live"; title: string; changed: boolean; updated_at: string }[];
  versions: { version: number; note: string | null; published_by: string | null; created_at: string }[];
  domain: { custom_domain: string | null; verified: boolean; verified_at: string | null; txt_name: string | null; txt_value: string | null };
  warnings: { area: string; ratio: number; message: string }[];
  presets: Record<string, string>;
  entitlements: Record<string, boolean>;
  reserved_slugs: string[];
  fonts: string[];
  color_keys: string[];
  section_schema: Record<string, { fields: SiteFieldSpec[]; items: SiteFieldSpec[] | null; max_items: number | null }>;
  starter_home: SiteSection[];
}

export interface LegalDocument { id: number; kind: string; version: number; title: string; effective_date: string; is_current: boolean; created_by: string | null; created_at: string }

export const siteApi = {
  // visitors
  public: (preview?: string | null) => publicJson<PublicSite>(`/api/public/site${qs({ preview })}`),
  publicPage: (slug: string, preview?: string | null) => publicJson<{ slug: string; page: SiteCustomPage }>(`/api/public/site/pages/${encodeURIComponent(slug)}${qs({ preview })}`),
  legal: (kind: string) => publicJson<{ kind: string; version: number; title: string; body: string; effective_date: string }>(`/api/public/legal/${encodeURIComponent(kind)}`),
  // agency admin
  get: () => authJson<StudioState>("/api/agency/site"),
  saveDraft: (config: SiteConfig) => authJson<StudioState>("/api/agency/site/draft", { method: "PUT", body: json({ config }) }),
  applyPreset: (preset: string) => authJson<StudioState>("/api/agency/site/preset", { method: "POST", body: json({ preset }) }),
  starterHome: () => authJson<StudioState>("/api/agency/site/starter-home", { method: "POST" }),
  publish: (note?: string) => authJson<StudioState>("/api/agency/site/publish", { method: "POST", body: json({ note: note || null }) }),
  discard: () => authJson<StudioState>("/api/agency/site/discard", { method: "POST" }),
  restore: (version: number) => authJson<StudioState>(`/api/agency/site/versions/${version}/restore`, { method: "POST" }),
  previewToken: () => authJson<{ token: string; expires_in_minutes: number; slug: string }>("/api/agency/site/preview-token", { method: "POST" }),
  getPage: (slug: string) => authJson<{ slug: string; status: "draft" | "live"; page: SiteCustomPage }>(`/api/agency/site/pages/${encodeURIComponent(slug)}`),
  savePage: (slug: string, page: SiteCustomPage, status?: "draft" | "live") =>
    authJson<{ slug: string }>(`/api/agency/site/pages/${encodeURIComponent(slug)}`, { method: "PUT", body: json({ page, status: status ?? null }) }),
  pageStatus: (slug: string, status: "draft" | "live") => authJson<{ ok: true }>(`/api/agency/site/pages/${encodeURIComponent(slug)}/status${qs({ status })}`, { method: "POST" }),
  deletePage: (slug: string) => authJson<{ ok: true }>(`/api/agency/site/pages/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  setDomain: (domain: string) => authJson<StudioState>("/api/agency/site/domain", { method: "PUT", body: json({ domain }) }),
  verifyDomain: () => authJson<StudioState>("/api/agency/site/domain/verify", { method: "POST" }),
  clearDomain: () => authJson<StudioState>("/api/agency/site/domain", { method: "DELETE" }),
  upload: (file: File) => agencyApi.uploadFile(file),
  // super admin
  legalList: () => authJson<{ documents: LegalDocument[] }>("/api/admin/legal"),
  legalPublish: (body: { kind: string; title: string; body: string; effective_date: string }) => authJson<LegalDocument>("/api/admin/legal", { method: "POST", body: json(body) }),
};

// --- Booking payments: secure links, reconciliation queue, customer refunds, operations -------------------------

export type PayState = "ready" | "processing" | "paid" | "expired" | "failed" | "cancelled" | "invalid" | "unavailable";

export interface PayResolve {
  state: PayState;
  can_pay: boolean;
  agency_name?: string;
  amount_cents?: number | null;
  currency?: string | null;
  reference?: string;
  /** Only present when can_pay: the provider's reference for the payment. */
  transaction_id?: string;
  provider?: "sandbox" | "stripe";
  /** The provider's hosted checkout page, when it has one (null for the sandbox). */
  checkout_url?: string | null;
  /** Where the browser goes after paying; contains the literal `{CHECKOUT_SESSION_ID}` to replace with `reference`. */
  success_url?: string | null;
  cancel_url?: string | null;
  /** True for the test provider: show the test payment panel instead of a real checkout. */
  sandbox?: boolean;
  previous_attempt_failed?: boolean;
  expires_at?: string | null;
  /** When paid: what happened to the booking itself (separate from the payment). */
  booking_outcome?: "confirmed" | "issue" | "hotel" | "pending";
  booking_reference?: string | null;
}

export type CustomerRefundStatus = "requested" | "under_review" | "needs_info" | "approved" | "rejected" | "processing" | "succeeded" | "failed" | "cancelled";

export interface PublicRefund {
  reference: string;
  status: CustomerRefundStatus;
  currency: string;
  requested_cents: number;
  approved_cents: number | null;
  requested_at: string;
  agency_note: string | null;
  review_due_at: string | null;
}

export interface CustomerRefund {
  id: number;
  public_ref: string;
  agency_id: number;
  agency_name: string;
  status: CustomerRefundStatus;
  currency: string;
  paid_cents: number;
  requested_cents: number;
  approved_cents: number | null;
  reason: string;
  decision_note: string | null;
  supplier_cancellation: "not_required" | "required" | "confirmed" | "failed";
  provider_status: string | null;
  failure_reason: string | null;
  requested_at: string;
  updated_at: string;
  completed_at: string | null;
  review_due_at: string | null;
  booking_id: number | null;
  /** The airline's own cancellation quote ({id, refund_amount, refund_currency, expires_at}) and what it implies for the customer. */
  supplier_quote: { id: string | null; refund_amount: string | null; refund_currency: string | null; expires_at: string | null } | null;
  supplier_refund_minor: number | null;
  suggested_cents: number | null;
  supplier_cancellation_id: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  booking_reference: string | null;
  order_status: string | null;
  payment_reference: string;
}

export interface BookingCase {
  id: number;
  agency_id: number;
  agency_name: string;
  kind: "ticketing_failed" | "hotel_confirmation" | "payment_unconfirmed";
  status: "open" | "in_progress" | "resolved";
  resolution: string | null;
  detail: string | null;
  note: string | null;
  opened_at: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  booking_value_cents: number | null;
  booking_currency: string | null;
  payment_reference: string;
  error_message: string | null;
}

export interface RefundDetail {
  refund: CustomerRefund;
  payment: {
    paid_cents: number;
    currency: string;
    payment_collected: boolean;
    booking_status: string | null;
    booking_reference: string | null;
    ticketing_error: string | null;
    already_refunded_or_pending_cents: number;
  };
  history: { id: number; event: string; actor_type: string; actor_id: number | null; detail: Record<string, unknown>; created_at: string }[];
}

export interface OperationsOverview {
  summary: {
    paid_needs_action: number;
    payments_processing: number;
    refunds_awaiting_approval: number;
    refunds_in_progress: number;
    refunds_failed: number;
    whatsapp_send_failures: number;
    webhook_problems: number;
  };
  cases: BookingCase[];
  refunds: CustomerRefund[];
  failed_refunds: CustomerRefund[];
  webhook_problems: { event_id: string; event_type: string; reference: string | null; received_at: string; error: string | null }[];
  whatsapp_send_failures: { id: number; agency_id: number | null; agency_name: string | null; wa_id: string; kind: string | null; preview: string | null; sent_at: string }[];
}

/** Super Admin only: agencies cannot decide a refund, they can only reply (paymentsApi.respondRefund). */
export type RefundDecisionBody = {
  action: "start_review" | "approve" | "reject" | "request_info" | "retry" | "mark_refunded";
  note?: string;
  external_reference?: string;
  amount_cents?: number;
  confirm?: boolean;
  supplier_cancellation_done?: boolean;
};

export const paymentsApi = {
  // customers (no login): the server decides what a payment link may do
  resolvePay: (p: { t?: string | null; txn?: string | null; agency?: string | null }) => publicJson<PayResolve>(`/api/public/pay/resolve${qs(p)}`),
  /** Sandbox provider only (development): completes or fails a test payment, authorised by the payment link token. */
  sandboxPay: (t: string, outcome: "success" | "fail") =>
    publicJson<PayResolve>("/api/public/sandbox/pay", { method: "POST", body: json({ t, outcome }) }),
  requestRefund: (body: { transaction_id: string; email: string; reason: string; amount_cents?: number }) =>
    publicJson<PublicRefund>("/api/public/booking-refunds", { method: "POST", body: json(body) }),
  refundStatus: (body: { transaction_id: string; email: string }) =>
    publicJson<{ refunds: PublicRefund[] }>("/api/public/booking-refunds/status", { method: "POST", body: json(body) }),
  // agency
  cases: (status: "active" | "open" | "in_progress" | "resolved" = "active") => authJson<{ cases: BookingCase[] }>(`/api/agency/booking-cases${qs({ status })}`),
  startRefundForCase: (id: number, body: { reason?: string; amount_cents?: number } = {}) =>
    authJson<CustomerRefund>(`/api/agency/booking-cases/${id}/refund`, { method: "POST", body: json(body) }),
  updateCase: (id: number, body: { status: "in_progress" | "resolved"; resolution?: string; note?: string }) =>
    authJson<BookingCase>(`/api/agency/booking-cases/${id}`, { method: "POST", body: json(body) }),
  refunds: (status: string = "active") => authJson<{ refunds: CustomerRefund[] }>(`/api/agency/customer-refunds${qs({ status })}`),
  refundDetail: (id: number) => authJson<RefundDetail>(`/api/agency/customer-refunds/${id}`),
  respondRefund: (id: number, note: string) => authJson<CustomerRefund>(`/api/agency/customer-refunds/${id}/respond`, { method: "POST", body: json({ note }) }),
  checkRefund: (id: number) => authJson<CustomerRefund>(`/api/agency/customer-refunds/${id}/check`, { method: "POST" }),
  // super admin
  /** Asks the airline what it would refund (a preview: nothing is cancelled). */
  supplierQuote: (id: number) =>
    authJson<{ quote: { id: string | null; refund_amount: string | null; refund_currency: string | null }; supplier_refund_minor: number | null; suggested_cents: number | null }>(
      `/api/admin/customer-refunds/${id}/supplier-quote`, { method: "POST" }),
  adminRefunds: (status: string = "active") => authJson<{ refunds: CustomerRefund[] }>(`/api/admin/customer-refunds${qs({ status })}`),
  adminRefundDetail: (id: number) => authJson<RefundDetail>(`/api/admin/customer-refunds/${id}`),
  decideRefund: (id: number, body: RefundDecisionBody) => authJson<CustomerRefund>(`/api/admin/customer-refunds/${id}/decision`, { method: "POST", body: json(body) }),
  adminCheckRefund: (id: number) => authJson<CustomerRefund>(`/api/admin/customer-refunds/${id}/check`, { method: "POST" }),
  operations: () => authJson<OperationsOverview>("/api/admin/operations"),
  reconcile: () => authJson<Record<string, number>>("/api/admin/operations/reconcile", { method: "POST" }),
};
