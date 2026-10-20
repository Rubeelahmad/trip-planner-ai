/**
 * Traveler-side tenancy: which agency's widget this is (from `?agency=pk_...`
 * on the embed URL, remembered for the tab's session) and an anonymous,
 * per-browser visitor id used to attribute searches/downloads to one person
 * in the agency's dashboard and to keep each browser's trips private.
 */

const VISITOR_KEY = "ptt_visitor_id";
const AGENCY_KEY = "ptt_agency_key";
const AGENCY_SLUG = "ptt_agency_slug";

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
 * platform's own site. This is the legacy/internal form — still what
 * every request after the first actually authenticates with (see
 * tenantHeaders), but no longer what a shared public URL looks like
 * (see getAgencySlug/setResolvedAgencyKey). */
let urlDecidesTheWebsite = false;

/** Once per full page load (module state resets on a hard navigation and survives client-side ones): a
 * document opened WITHOUT ?agy= / ?agency= is the Plan To Travel main website, whatever this tab visited
 * earlier. Without this, typing /flights after browsing ?agy=sunshine in the same tab would silently
 * carry that agency over. Links inside an agency site always carry the parameter (tenant.href), so
 * nothing legitimate depends on the old fallback for a fresh document. */
function applyUrlAuthority() {
  if (urlDecidesTheWebsite || typeof window === "undefined") return;
  urlDecidesTheWebsite = true;
  const params = new URLSearchParams(window.location.search);
  if (!params.has("agency") && !params.has("agy")) {
    safeSet(window.sessionStorage, AGENCY_KEY, null);
    safeSet(window.sessionStorage, AGENCY_SLUG, null);
  }
}

export function getAgencyKey(): string | null {
  if (typeof window === "undefined") return null;
  applyUrlAuthority();
  const params = new URLSearchParams(window.location.search);
  if (params.has("agency")) {
    const value = (params.get("agency") || "").trim() || null;
    safeSet(window.sessionStorage, AGENCY_KEY, value);
    return value;
  }
  return safeGet(window.sessionStorage, AGENCY_KEY);
}

/** `?agy=sunshine` — the human-readable public URL form (see
 * repo.get_agency_by_slug). Same "URL wins and is remembered for this
 * tab, empty clears it" convention as getAgencyKey. TenantProvider
 * resolves this to a real public_key once on mount (via GET
 * /api/public/context?agy=...) and caches that resolved key through
 * setResolvedAgencyKey — this function only ever deals with the slug
 * itself, never the key. */
export function getAgencySlug(): string | null {
  if (typeof window === "undefined") return null;
  applyUrlAuthority();
  const params = new URLSearchParams(window.location.search);
  if (params.has("agy")) {
    const value = (params.get("agy") || "").trim().toLowerCase() || null;
    safeSet(window.sessionStorage, AGENCY_SLUG, value);
    return value;
  }
  return safeGet(window.sessionStorage, AGENCY_SLUG);
}

/** Called once a ?agy=<slug> URL has been resolved to a real agency, so
 * every request after this one authenticates with X-Agency-Key exactly
 * as if the traveler had arrived via the legacy ?agency=<key> link —
 * getAgencyKey()'s session-storage fallback picks this up automatically
 * since the current URL has no ?agency= param to take priority over it. */
export function setResolvedAgencyKey(key: string | null): void {
  if (typeof window === "undefined") return;
  safeSet(window.sessionStorage, AGENCY_KEY, key);
}

/** Called once an agency's slug is known (whether the traveler arrived
 * via ?agy=, via the legacy ?agency=<key>, or an already-cached session)
 * — so tenant.href() always builds pretty ?agy=<slug> links from here on,
 * even for a visit that started on an old key-based link. */
export function setKnownAgencySlug(slug: string | null): void {
  if (typeof window === "undefined") return;
  safeSet(window.sessionStorage, AGENCY_SLUG, slug);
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
