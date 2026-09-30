/**
 * Pure helpers for the super-admin core pages (overview, agencies list,
 * agency detail). Validation mirrors app/platform/schemas.py so the API
 * rarely has to reject what the form already accepted.
 */

// --- validation -------------------------------------------------------------------

import { isValidPhoneNumber } from "react-phone-number-input";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function emailError(value: string, { required = true }: { required?: boolean } = {}): string | null {
  const v = value.trim().toLowerCase();
  if (!v) return required ? "Email is required." : null;
  if (!EMAIL_RE.test(v) || v.length > 254) return "Enter a valid email address.";
  return null;
}

export function lengthError(
  value: string,
  label: string,
  min: number,
  max: number,
  { required = true }: { required?: boolean } = {}
): string | null {
  const v = value.trim();
  if (!v) return required ? `${label} is required.` : null;
  if (v.length < min) return `${label} must be at least ${min} characters.`;
  if (v.length > max) return `${label} must be ${max} characters or fewer.`;
  return null;
}

export function phoneError(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  try {
    if (!isValidPhoneNumber(v)) return "Enter a valid phone number, including the country code.";
  } catch {
    return "Enter a valid phone number, including the country code.";
  }
  return null;
}

/** Mirrors `_optional_url`: blank -> null, and a bare domain gets https://. */
export function normalizeUrl(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

export function urlError(value: string): string | null {
  const url = normalizeUrl(value);
  if (url === null) return null;
  if (url.length > 500 || /\s/.test(url)) return "Enter a valid URL.";
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes(".")) return "Enter a full web address, like acme-travel.com.";
  } catch {
    return "Enter a valid URL.";
  }
  return null;
}

/** Mirrors `_password` (passwords are deliberately not trimmed). */
export function passwordError(value: string): string | null {
  if (!value) return "Password is required.";
  if (value.length < 8) return "Password must be at least 8 characters.";
  if (value.length > 200) return "Password is too long.";
  return null;
}

/** "49", "49.5", "1,490.00" -> cents. Null when it isn't a plain amount. */
export function parseMoneyToCents(value: string): number | null {
  const v = value.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
}

/** A non-negative whole number, or null. */
export function parseWholeNumber(value: string): number | null {
  const v = value.trim().replace(/,/g, "");
  if (!/^\d+$/.test(v)) return null;
  return Number(v);
}

// --- passwords ------------------------------------------------------------------

// No look-alikes (0/O, 1/l/I) so a password read out over the phone survives.
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

/** e.g. "Kp7m-Qx3r-Tz9w-Hb4n" — ~93 bits of entropy, easy to read aloud. */
export function generatePassword(groups = 4, groupSize = 4): string {
  const bytes = new Uint32Array(groups * groupSize);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]);
  const parts: string[] = [];
  for (let i = 0; i < groups; i++) parts.push(chars.slice(i * groupSize, (i + 1) * groupSize).join(""));
  return parts.join("-");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// --- display -----------------------------------------------------------------------

/** "https://www.acme-travel.com/about" -> "acme-travel.com". */
export function websiteHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return url.replace(/^https?:\/\//i, "").replace(/\/.*$/, "") || null;
  }
}

/** Only http(s) URLs are ever rendered as links. */
export function externalHref(url: string | null | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/** "2026-09" -> "Sep". */
export function monthLabel(ym: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(ym);
  if (!m) return ym;
  return new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString("en-US", { month: "short" });
}

/** "2026-09-03" -> "Sep 3" (a calendar day, not UTC midnight). */
export function shortDay(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  if (!m) return ymd;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

/** Ledger references: "invoice:12" -> "Invoice #12". */
export function formatReference(reference: string | null): string | null {
  if (!reference) return null;
  const inv = /^invoice:(\d+)$/.exec(reference);
  if (inv) return `Invoice #${inv[1]}`;
  return reference;
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

export function validHex(color: string | null | undefined): string | null {
  return color && HEX_RE.test(color) ? color : null;
}

/** True for pale colours where white initials would be unreadable. */
export function isLightColor(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.72;
}

export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join("") || "?"
  );
}

/** Whether an ISO timestamp is in the future (module-level so components stay pure). */
export function isFuture(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t > Date.now();
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}
