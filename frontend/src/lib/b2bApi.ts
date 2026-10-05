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
export type InvoiceStatus = "pending" | "paid" | "cancelled";
export type LeadStatus = "new" | "contacted" | "quoted" | "booked" | "lost";
export type PackageStatus = "pending" | "approved" | "rejected" | "removed";
export type PackageEffectiveStatus = "pending" | "live" | "scheduled" | "expired" | "rejected" | "removed";

export interface SessionUser {
  id: number;
  email: string;
  full_name: string;
  role: Role;
  agency_id: number | null;
  last_login_at: string | null;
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
  plan_id: number | null;
  credits_balance: number;
  trial_credits_granted: boolean;
  current_period_end: string | null;
  created_at: string;
  updated_at: string;
  plan_name: string | null;
  plan_billing_type: BillingType | null;
}

export interface AgencyListItem extends Agency {
  searches_30d: number;
  leads_total: number;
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
  created_at: string;
  paid_at: string | null;
  /** Only present on the checkout endpoint's response: a Stripe-hosted
   * payment URL to redirect the browser to, or null when Stripe isn't
   * configured on this deployment (falls back to manual invoice confirmation). */
  checkout_url?: string | null;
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
  preferred_slots: string[];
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
}

export interface PublicContext {
  agency: PublicBranding | null;
  available: boolean;
  reason: string | null;
}

export interface PublicPlans {
  plans: Plan[];
  credit_costs: { trip_search: number; plan_download: number; flight_search: number; hotel_search: number };
  trial_credits: number;
  stripe_enabled: boolean;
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

export interface BestValueCombo {
  flight: FlightOfferOption;
  hotel: HotelOfferOption;
  total_price: number | null;
  currency: string;
}

export interface TripRecommendations {
  flights: FlightSearchResult;
  hotels: HotelSearchResult;
  best_value_combo: BestValueCombo | null;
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

  settings: () => authJson<{ agency: Agency }>("/api/agency/settings"),
  updateSettings: (body: Partial<Pick<Agency, "name" | "contact_phone" | "website" | "brand_color" | "logo_url">>) =>
    authJson<{ agency: Agency }>("/api/agency/settings", { method: "PATCH", body: json(body) }),
  rotateKey: () => authJson<{ agency: Agency }>("/api/agency/settings/rotate-key", { method: "POST" }),

  whatsapp: {
    get: () =>
      authJson<{ channel: WhatsAppChannel | null; webhook_available: boolean; request_pending: boolean }>(
        "/api/agency/whatsapp"
      ),
    connect: (body: {
      phone_number_id: string;
      access_token: string;
      waba_id?: string;
      display_phone_number?: string;
      /** Required — the backend uses it to verify inbound webhook
       * signatures (app/platform/routers/whatsapp.py); a channel
       * connected without one would accept unverified inbound traffic. */
      app_secret: string;
    }) => authJson<{ channel: WhatsAppChannel }>("/api/agency/whatsapp", { method: "POST", body: json(body) }),
    disconnect: () => authRequest("/api/agency/whatsapp", { method: "DELETE" }).then(() => ({ ok: true as const })),
    /** Asks the platform team to connect it instead — for an agency that would rather not touch Meta's developer console. */
    requestSetup: (note?: string) =>
      authJson<WhatsAppSetupRequest>("/api/agency/whatsapp/request", { method: "POST", body: json({ note }) }),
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
      plan_id: number;
      clear_plan: boolean;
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
  connectAgencyWhatsApp: (
    agencyId: number,
    body: { phone_number_id: string; access_token: string; waba_id?: string; display_phone_number?: string; app_secret: string }
  ) => authJson<{ channel: WhatsAppChannel }>(`/api/admin/agencies/${agencyId}/whatsapp`, { method: "POST", body: json(body) }),
  disconnectAgencyWhatsApp: (agencyId: number) =>
    authRequest(`/api/admin/agencies/${agencyId}/whatsapp`, { method: "DELETE" }).then(() => ({ ok: true as const })),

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
};

// --- public portal ------------------------------------------------------------------

export const publicApi = {
  context: () => publicJson<PublicContext>("/api/public/context"),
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
  searchFlights: (p: { origin: string; destination: string; departure_date: string; return_date?: string; adults?: number }) =>
    publicJson<FlightSearchResult>(`/api/public/flights/search${qs(p)}`),
  searchHotels: (p: { city: string; check_in: string; check_out: string; adults?: number }) =>
    publicJson<HotelSearchResult>(`/api/public/hotels/search${qs(p)}`),
  /** Flights and hotels for the same trip, fetched together, plus a computed cheapest flight+hotel combo. */
  tripRecommendations: (p: { origin: string; destination: string; departure_date: string; return_date?: string; adults?: number }) =>
    publicJson<TripRecommendations>(`/api/public/trip-recommendations${qs(p)}`),
  requestDemo: (body: {
    name: string;
    email: string;
    phone: string;
    agency_name?: string | null;
    preferred_slots?: string[];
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
