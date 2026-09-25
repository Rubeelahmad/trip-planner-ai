/**
 * Traveler-side tenancy: which agency's widget this is (from `?agency=pk_...`
 * on the embed URL, remembered for the tab's session) and an anonymous,
 * per-browser visitor id used to attribute searches/downloads to one person
 * in the agency's dashboard and to keep each browser's trips private.
 */

const VISITOR_KEY = "ptt_visitor_id";
const AGENCY_KEY = "ptt_agency_key";

function safeGet(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(storage: Storage | undefined, key: string, value: string | null) {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    // storage disabled (private mode / blocked) — falls back to in-memory
  }
}

let memoryVisitorId: string | null = null;

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export function getVisitorId(): string {
  if (typeof window === "undefined") return "";
  const stored = safeGet(window.localStorage, VISITOR_KEY);
  if (stored) return stored;
  const id = memoryVisitorId ?? randomId();
  memoryVisitorId = id;
  safeSet(window.localStorage, VISITOR_KEY, id);
  return id;
}

/** `?agency=pk_...` wins (and is remembered for this tab); `?agency=` with
 * an empty value clears it (back to the platform's own site). A malformed
 * key is passed through as-is so the backend can answer with a friendly
 * "this planner link isn't valid" instead of silently dropping to the
 * platform's own site. */
export function getAgencyKey(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("agency")) {
    const value = (params.get("agency") || "").trim() || null;
    safeSet(window.sessionStorage, AGENCY_KEY, value);
    return value;
  }
  return safeGet(window.sessionStorage, AGENCY_KEY);
}

export function tenantHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const visitor = getVisitorId();
  if (visitor) headers["X-Visitor-Id"] = visitor;
  const agency = getAgencyKey();
  if (agency) headers["X-Agency-Key"] = agency;
  return headers;
}

/** Darkens a #rrggbb colour by `amount` (0-1) — used to derive a hover
 * shade from an agency's single brand colour. */
export function shadeHex(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const channel = (shift: number) => {
    const v = (n >> shift) & 0xff;
    return Math.max(0, Math.min(255, Math.round(v * (1 - amount))));
  };
  return `#${[channel(16), channel(8), channel(0)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Re-themes the whole UI in the agency's brand colour by overriding the
 * CSS custom properties every component already uses. */
export function applyBrandColor(color: string | null | undefined) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) {
    root.style.removeProperty("--brand");
    root.style.removeProperty("--brand-hover");
    return;
  }
  root.style.setProperty("--brand", color);
  root.style.setProperty("--brand-hover", shadeHex(color, 0.15));
}
