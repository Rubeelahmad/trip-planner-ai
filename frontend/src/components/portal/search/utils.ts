/**
 * Small, dependency-free helpers shared by the traveller-facing Flights,
 * Hotels and Packages tabs: calendar-date maths (always on local calendar
 * dates, never UTC midnights), ISO-8601 durations, airport-local clock
 * times, session memory and the "Plan this with AI" prompt hand-off.
 */
import { formatTripDate } from "@/lib/format";

const pad = (n: number) => String(n).padStart(2, "0");

export function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromYmd(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Reject roll-overs such as 2026-02-31.
  return d.getMonth() === Number(m[2]) - 1 ? d : null;
}

/** ISO 3166-1 alpha-2 country code ("AE", "US") -> flag emoji ("🇦🇪",
 * "🇺🇸") — built from Unicode regional indicator symbols, no image/network
 * needed. Returns "" for a missing/invalid code (2-letter codes only, A-Z)
 * so a caller can just do `{flag && <span>{flag}</span>}` rather than
 * rendering an empty/broken glyph. */
export function countryFlag(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return "";
  const upper = code.toUpperCase();
  const REGIONAL_INDICATOR_OFFSET = 0x1f1e6 - 65; // 'A'
  return String.fromCodePoint(
    ...Array.from(upper, (c) => c.charCodeAt(0) + REGIONAL_INDICATOR_OFFSET)
  );
}

/** Today's local calendar date as YYYY-MM-DD. Impure on purpose — call it
 * from a lazy useState initializer or an event handler, not during render. */
export function todayYmd(): string {
  return toYmd(new Date());
}

export function isValidYmd(ymd: string): boolean {
  return fromYmd(ymd) !== null;
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = fromYmd(ymd);
  if (!d) return ymd;
  d.setDate(d.getDate() + days);
  return toYmd(d);
}

/** Whole calendar days from `a` to `b` (negative when b is before a). */
export function daysBetween(a: string, b: string): number {
  const da = fromYmd(a);
  const db = fromYmd(b);
  if (!da || !db) return 0;
  const utcA = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
  const utcB = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
  return Math.round((utcB - utcA) / 86_400_000);
}

/** "PT11H20M" / "P1DT2H" → total minutes (0 when unparseable). */
export function isoDurationMinutes(iso: string | null | undefined): number {
  if (!iso) return 0;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(iso.trim());
  if (!m) return 0;
  return Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export function formatMinutes(total: number): string {
  if (!total) return "—";
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Airport-local "2026-10-20T06:10:00" → "06:10" (no timezone conversion —
 * flight times are always shown in the local time of the airport). */
export function clockTime(isoLocal: string): string {
  const m = /T(\d{2}):(\d{2})/.exec(isoLocal);
  return m ? `${m[1]}:${m[2]}` : "—";
}

/** Airport-local date-time → minutes since midnight (0-1439), for the
 * take-off/landing time-of-day filter sliders. */
export function minutesOfDay(isoLocal: string): number {
  const m = /T(\d{2}):(\d{2})/.exec(isoLocal);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

/** "570" -> "09:30", for the time-of-day slider's labels. */
export function minutesToClock(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60)
    .toString()
    .padStart(2, "0");
  const m = (totalMinutes % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

/** Airport-local ISO date-time → "Tue, Oct 20". */
export function shortDay(isoLocal: string): string {
  const d = fromYmd(isoLocal.slice(0, 10));
  if (!d) return "";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/** Calendar days between two airport-local date-times (for the "+1" badge). */
export function dayShift(fromIsoLocal: string, toIsoLocal: string): number {
  return daysBetween(fromIsoLocal.slice(0, 10), toIsoLocal.slice(0, 10));
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Numeric price from the API's string/number price, or null. */
export function toAmount(price: string | number | null | undefined): number | null {
  if (price === null || price === undefined || price === "") return null;
  const n = typeof price === "number" ? price : Number(price);
  return Number.isFinite(n) ? n : null;
}

/** "STANDARD_KING" → "Standard king". */
export function humanize(value: string | null | undefined): string | null {
  if (!value) return null;
  const s = value.replace(/[_-]+/g, " ").trim().toLowerCase();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : null;
}

// --- session memory -----------------------------------------------------------------

export function readSession<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeSession(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked or full — the search just won't be remembered
  }
}

// --- AI planner hand-off --------------------------------------------------------------

/** The chat planner's `?q=` prefill is capped so a hand-off URL stays sane. */
const MAX_PROMPT = 600;

/** Link to the AI planner with `prompt` pre-filled (never auto-sent — the
 * traveller reviews it and presses send themselves). Pass the result
 * through tenant.href() so the agency key is kept. */
export function plannerPath(prompt: string): string {
  return `/?q=${encodeURIComponent(prompt.slice(0, MAX_PROMPT))}`;
}

export function tripDate(ymd: string): string {
  return formatTripDate(ymd);
}

export function adultsPhrase(n: number): string {
  return plural(n, "adult");
}

/** "2 adults, 1 child, 1 infant" — the full traveler mix, never just the
 * adult count. Anything missing/invalid is treated as zero (adults as 1) so
 * a label can never read "null adults". */
export function travelersPhrase(adults: number, children = 0, infants = 0): string {
  const safe = (n: unknown, fallback: number) => (typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : fallback);
  const a = Math.max(1, safe(adults, 1));
  const c = safe(children, 0);
  const i = safe(infants, 0);
  return [plural(a, "adult"), c > 0 ? plural(c, "child", "children") : null, i > 0 ? plural(i, "infant") : null]
    .filter(Boolean)
    .join(", ");
}

// --- WhatsApp contact -----------------------------------------------------------------

/** A wa.me deep link to an agency's connected WhatsApp number, with an
 * optional prefilled message — opens the traveller's own WhatsApp app/web
 * with the chat ready to send, never auto-sent. `number` is the
 * digits-only `agency_whatsapp_number` a package/agency response carries;
 * null when the agency hasn't connected one, in which case this returns
 * null so the caller can hide the option entirely. */
export function whatsappHref(number: string | null | undefined, prefill?: string): string | null {
  if (!number) return null;
  const base = `https://wa.me/${number}`;
  return prefill ? `${base}?text=${encodeURIComponent(prefill.slice(0, 1000))}` : base;
}
