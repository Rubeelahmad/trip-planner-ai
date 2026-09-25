/** Display formatting shared by the dashboards and portal pages. */

export function formatMoney(cents: number, currency = "USD", opts: { compact?: boolean } = {}): string {
  const amount = cents / 100;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: opts.compact || Number.isInteger(amount) ? 0 : 2,
      notation: opts.compact && amount >= 10_000 ? "compact" : "standard",
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/** For values stored as whole currency units (package prices, flight/hotel quotes). */
export function formatPrice(amount: number | string | null | undefined, currency = "USD"): string {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
      maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
    }).format(n);
  } catch {
    return `${currency} ${n}`;
  }
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return new Intl.NumberFormat("en-US").format(n);
}

export function formatCompact(n: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function formatDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = {}): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", ...opts });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A travel date like "2026-11-02" — parsed as a calendar date, not UTC midnight. */
export function formatTripDate(ymd: string | null | undefined): string {
  if (!ymd) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(iso);
}

/** Percentage change from `previous` to `current`; null when there's no baseline. */
export function percentChange(current: number, previous: number): number | null {
  if (!previous) return current ? null : 0;
  return ((current - previous) / previous) * 100;
}

export function rate(part: number, whole: number): string {
  if (!whole) return "0%";
  const pct = (part / whole) * 100;
  return `${pct >= 10 || pct === 0 ? Math.round(pct) : pct.toFixed(1)}%`;
}

/** "Visitor 3f9c1a" — a short, stable handle for an anonymous browser. */
export function visitorLabel(visitorId: string | null | undefined): string {
  if (!visitorId) return "Unknown visitor";
  return `Visitor ${visitorId.replace(/-/g, "").slice(-6).toUpperCase()}`;
}

export const EVENT_LABELS: Record<string, string> = {
  session_started: "Started a trip chat",
  trip_search: "Searched with AI",
  plan_generated: "Received an itinerary",
  plan_downloaded: "Downloaded a plan (PDF)",
  flight_search: "Searched flights",
  hotel_search: "Searched hotels",
  package_enquiry: "Enquired about a package",
  search_blocked_no_credits: "Search blocked — out of credits",
};

export function eventLabel(type: string): string {
  return EVENT_LABELS[type] ?? type.replace(/_/g, " ");
}

/** One-line human detail for an activity event's metadata. */
export function eventDetail(type: string, meta: Record<string, unknown>): string | null {
  const s = (k: string) => (typeof meta[k] === "string" && meta[k] ? (meta[k] as string) : null);
  switch (type) {
    case "trip_search":
      return s("query");
    case "plan_generated":
    case "plan_downloaded":
      return s("destination");
    case "flight_search":
      return s("origin") && s("destination") ? `${s("origin")} → ${s("destination")} · ${s("departure_date") ?? ""}` : null;
    case "hotel_search":
      return s("city") ? `${s("city")} · ${s("check_in") ?? ""} → ${s("check_out") ?? ""}` : null;
    case "package_enquiry":
      return s("package_title");
    default:
      return null;
  }
}

export const CREDIT_REASON_LABELS: Record<string, string> = {
  trial_grant: "Trial credits",
  invoice_paid: "Invoice paid",
  trip_search: "AI trip search",
  plan_download: "Plan download",
  plan_downloaded: "Plan download",
  flight_search: "Flight search",
  hotel_search: "Hotel search",
  manual_adjustment: "Manual adjustment",
  refund_failed_search: "Refund — failed search",
};

export function creditReasonLabel(reason: string): string {
  return CREDIT_REASON_LABELS[reason] ?? reason.replace(/_/g, " ");
}

export const BILLING_LABELS: Record<string, string> = {
  monthly: "Monthly",
  annual: "Annual",
  credits: "Credit pack",
};

export function planPriceSuffix(billing: string): string {
  return billing === "monthly" ? "/month" : billing === "annual" ? "/year" : " one-time";
}
