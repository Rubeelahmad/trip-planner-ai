/**
 * Client-side mirrors of app/platform/schemas.py (LoginRequest,
 * SignupRequest) so forms can show per-field errors before a round trip.
 * The backend stays the source of truth — its message is shown if it
 * disagrees.
 */
import { isValidPhoneNumber } from "react-phone-number-input";

// Same pattern as schemas._EMAIL_RE.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The `t` from useLanguage() — these are plain functions, not components,
 * so the caller's translator is threaded in as a parameter. */
type T = (key: string) => string;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function emailError(t: T, value: string): string | null {
  const v = normalizeEmail(value);
  if (!v) return t("forAgencies.validation.emailRequired");
  if (!EMAIL_RE.test(v) || v.length > 254) return t("team.errEmailInvalid");
  return null;
}

/** Mirrors Field(min_length, max_length) on a trimmed value. */
export function lengthError(t: T, value: string, label: string, min: number, max: number): string | null {
  const v = value.trim();
  if (!v) return t("forAgencies.validation.enterField").replace("{field}", label);
  if (v.length < min) return t("forAgencies.validation.minLength").replace("{min}", String(min));
  if (v.length > max) return t("forAgencies.validation.maxLength").replace("{max}", String(max));
  return null;
}

/** Mirrors schemas._optional_url plus the required check now on
 * SignupRequest.website: "https://" is added when the scheme is missing,
 * no spaces, 500 characters max. */
export function websiteError(t: T, value: string): string | null {
  const v = value.trim();
  if (!v) return t("forAgencies.validation.websiteRequired");
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  if (/\s/.test(v) || withScheme.length > 500 || !/^https?:\/\/[^/]+\.[^/]+/i.test(withScheme)) {
    return t("forAgencies.validation.websiteInvalid");
  }
  return null;
}

/** Mirrors SignupRequest.contact_phone (required). The PhoneInput component
 * always produces (or fails to produce) full E.164 — this rejects anything
 * else, including a bare local number with no country code, which is what
 * used to silently break WhatsApp sends downstream (see
 * app/platform/whatsapp_gateway.py). */
export function phoneError(t: T, value: string): string | null {
  const v = value.trim();
  if (!v) return t("forAgencies.validation.phoneRequired");
  try {
    if (!isValidPhoneNumber(v)) return t("enquiry.errPhoneInvalid");
  } catch {
    return t("enquiry.errPhoneInvalid");
  }
  return null;
}

/** Mirrors schemas._password. Not trimmed — spaces are valid characters. */
export function passwordError(t: T, value: string): string | null {
  if (!value) return t("forAgencies.validation.passwordRequired");
  if (value.length < 8) return t("forAgencies.validation.passwordTooShort");
  if (value.length > 200) return t("forAgencies.validation.passwordTooLong");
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

export function passwordStrength(t: T, value: string): PasswordStrength {
  if (!value) return { score: 0, label: "", tone: "danger" };
  if (value.length < 8) return { score: 1, label: t("forAgencies.validation.strengthTooShort"), tone: "danger" };
  if (COMMON.test(value) || /^(.)\1+$/.test(value))
    return { score: 1, label: t("forAgencies.validation.strengthTooCommon"), tone: "danger" };

  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  let score = 1;
  if (value.length >= 12) score++;
  if (classes >= 3) score++;
  if (classes === 4 || value.length >= 16) score++;
  if (classes === 1 && value.length < 16) score = Math.min(score, 2);

  const clamped = Math.min(4, score) as 1 | 2 | 3 | 4;
  const labels = [
    "",
    t("forAgencies.validation.strengthWeak"),
    t("forAgencies.validation.strengthFair"),
    t("forAgencies.validation.strengthGood"),
    t("forAgencies.validation.strengthStrong"),
  ];
  return {
    score: clamped,
    label: labels[clamped],
    tone: clamped <= 1 ? "danger" : clamped === 2 ? "warning" : "success",
  };
}
