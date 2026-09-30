/**
 * Client-side mirrors of app/platform/schemas.py (LoginRequest,
 * SignupRequest) so forms can show per-field errors before a round trip.
 * The backend stays the source of truth — its message is shown if it
 * disagrees.
 */
import { isValidPhoneNumber } from "react-phone-number-input";

// Same pattern as schemas._EMAIL_RE.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function emailError(value: string): string | null {
  const v = normalizeEmail(value);
  if (!v) return "Enter your email address.";
  if (!EMAIL_RE.test(v) || v.length > 254) return "Enter a valid email address.";
  return null;
}

/** Mirrors Field(min_length, max_length) on a trimmed value. */
export function lengthError(value: string, label: string, min: number, max: number): string | null {
  const v = value.trim();
  if (!v) return `Enter ${label}.`;
  if (v.length < min) return `Must be at least ${min} characters.`;
  if (v.length > max) return `Must be ${max} characters or fewer.`;
  return null;
}

/** Mirrors schemas._optional_url plus the required check now on
 * SignupRequest.website: "https://" is added when the scheme is missing,
 * no spaces, 500 characters max. */
export function websiteError(value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter your agency website.";
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  if (/\s/.test(v) || withScheme.length > 500 || !/^https?:\/\/[^/]+\.[^/]+/i.test(withScheme)) {
    return "Enter a valid website address, like youragency.com.";
  }
  return null;
}

/** Mirrors SignupRequest.contact_phone (required). The PhoneInput component
 * always produces (or fails to produce) full E.164 — this rejects anything
 * else, including a bare local number with no country code, which is what
 * used to silently break WhatsApp sends downstream (see
 * app/platform/whatsapp_gateway.py). */
export function phoneError(value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter a contact phone number.";
  try {
    if (!isValidPhoneNumber(v)) return "Enter a valid phone number, including the country code.";
  } catch {
    return "Enter a valid phone number, including the country code.";
  }
  return null;
}

/** Mirrors schemas._password. Not trimmed — spaces are valid characters. */
export function passwordError(value: string): string | null {
  if (!value) return "Choose a password.";
  if (value.length < 8) return "Password must be at least 8 characters.";
  if (value.length > 200) return "Password is too long.";
  return null;
}

export type StrengthTone = "danger" | "warning" | "success";

export interface PasswordStrength {
  /** 0 = empty, 1–4 = weak → strong. */
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  tone: StrengthTone;
}

const COMMON = /^(password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|12345678|123456789|1234567890|11111111|abc12345)/i;

export function passwordStrength(value: string): PasswordStrength {
  if (!value) return { score: 0, label: "", tone: "danger" };
  if (value.length < 8) return { score: 1, label: "Too short", tone: "danger" };
  if (COMMON.test(value) || /^(.)\1+$/.test(value)) return { score: 1, label: "Too common", tone: "danger" };

  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  let score = 1;
  if (value.length >= 12) score++;
  if (classes >= 3) score++;
  if (classes === 4 || value.length >= 16) score++;
  if (classes === 1 && value.length < 16) score = Math.min(score, 2);

  const clamped = Math.min(4, score) as 1 | 2 | 3 | 4;
  return {
    score: clamped,
    label: ["", "Weak", "Fair", "Good", "Strong"][clamped],
    tone: clamped <= 1 ? "danger" : clamped === 2 ? "warning" : "success",
  };
}
