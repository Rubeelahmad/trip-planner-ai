/**
 * Small helpers shared by the super-admin operations pages (package
 * requests, sales & invoices, plans & pricing). Anything that reads the
 * clock lives here as a plain module-level function so components only call
 * it from event handlers or lazy state initialisers.
 */

// --- clock ---------------------------------------------------------------------

export function currentTime(): number {
  return Date.now();
}

/** Start of the current local calendar month, plus its display name. */
export function currentMonth(): { start: number; label: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  return { start: start.getTime(), label: start.toLocaleDateString("en-US", { month: "long" }) };
}

// --- datetime-local inputs ------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

/** A Date as the "YYYY-MM-DDTHH:mm" value a datetime-local input expects (local time). */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : toLocalInput(d);
}

/** Parses a datetime-local value (interpreted in the browser's time zone). */
export function localInputToDate(value: string): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function localInputDaysFromNow(days: number): string {
  return toLocalInput(new Date(Date.now() + days * 86_400_000));
}

/** "Sep 24, 2026, 10:00 AM" */
export function formatDateTimeFull(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "in 3 days" / "5 hours ago" — works for both past and future timestamps. */
export function fromNow(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const t = (iso instanceof Date ? iso : new Date(iso)).getTime();
  if (Number.isNaN(t)) return "—";
  const diff = t - Date.now();
  const future = diff > 0;
  const minutes = Math.round(Math.abs(diff) / 60_000);
  if (minutes < 1) return future ? "in under a minute" : "just now";
  let span: string;
  if (minutes < 60) span = `${minutes} min`;
  else if (minutes < 60 * 24) {
    const h = Math.round(minutes / 60);
    span = `${h} hour${h === 1 ? "" : "s"}`;
  } else if (minutes < 60 * 24 * 60) {
    const d = Math.round(minutes / (60 * 24));
    span = `${d} day${d === 1 ? "" : "s"}`;
  } else {
    const m = Math.round(minutes / (60 * 24 * 30));
    span = `${m} month${m === 1 ? "" : "s"}`;
  }
  return future ? `in ${span}` : `${span} ago`;
}

// --- numbers & money ------------------------------------------------------------

export interface Parsed<T> {
  value: T | null;
  error: string | null;
}

/** Whole currency units ("149" or "149.99") -> integer cents. Empty -> null value, no error. */
export function parseMoney(raw: string, { max = 1_000_000 }: { max?: number } = {}): Parsed<number> {
  const v = raw.trim().replace(/,/g, "");
  if (!v) return { value: null, error: null };
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return { value: null, error: "Enter an amount like 149 or 149.99." };
  const cents = Math.round(Number(v) * 100);
  if (cents > max * 100) return { value: null, error: `Must be ${max.toLocaleString("en-US")} or less.` };
  return { value: cents, error: null };
}

/** A whole number within bounds. Empty -> null value, no error. */
export function parseWhole(
  raw: string,
  { min = 0, max = 10_000_000 }: { min?: number; max?: number } = {}
): Parsed<number> {
  const v = raw.trim().replace(/,/g, "");
  if (!v) return { value: null, error: null };
  if (!/^-?\d+$/.test(v)) return { value: null, error: "Enter a whole number." };
  const n = Number(v);
  if (n < min) return { value: null, error: `Must be ${min.toLocaleString("en-US")} or more.` };
  if (n > max) return { value: null, error: `Must be ${max.toLocaleString("en-US")} or less.` };
  return { value: n, error: null };
}

export function centsToInput(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** Price of a single credit, with enough precision to be meaningful ("$0.075"). */
export function formatPerCredit(priceCents: number, credits: number, currency: string): string | null {
  if (!credits || credits <= 0) return null;
  const unit = priceCents / credits / 100;
  const digits = unit > 0 && unit < 0.1 ? 3 : 2;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(unit);
  } catch {
    return `${currency} ${unit.toFixed(digits)}`;
  }
}

/** Sums integer-cent amounts per currency, largest total first. */
export function sumByCurrency(items: { amount_cents: number; currency: string }[]): [string, number][] {
  const totals = new Map<string, number>();
  for (const it of items) totals.set(it.currency, (totals.get(it.currency) ?? 0) + it.amount_cents);
  return [...totals.entries()].sort((a, b) => b[1] - a[1]);
}

// --- colours --------------------------------------------------------------------

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** Fallback artwork for a package without a (working) image, in the agency's colour. */
export function brandGradient(color: string | null | undefined): string {
  if (!color || !HEX_RE.test(color)) return "linear-gradient(135deg, var(--brand), var(--accent))";
  return `linear-gradient(135deg, ${color} 0%, ${color}cc 55%, ${color}80 100%)`;
}
