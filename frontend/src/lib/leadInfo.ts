import { isValidPhoneNumber } from "react-phone-number-input";

/** Contact details captured once (name/email/phone, all required) before
 * the first PDF download, so there's a lead to follow up with — stored
 * client-side only and reused to pre-fill later downloads from this
 * browser. No backend/user accounts involved. */
export interface LeadInfo {
  name: string;
  email: string;
  phone: string;
}

const EMPTY: LeadInfo = { name: "", email: "", phone: "" };
const STORAGE_KEY = "planToTravelLeadInfo";

export function getStoredLeadInfo(): LeadInfo {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<LeadInfo>;
    return {
      name: typeof parsed.name === "string" ? parsed.name : "",
      email: typeof parsed.email === "string" ? parsed.email : "",
      phone: typeof parsed.phone === "string" ? parsed.phone : "",
    };
  } catch {
    return EMPTY;
  }
}

export function setStoredLeadInfo(info: LeadInfo): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(info));
  } catch {
    // private browsing / storage disabled — just won't persist
  }
}

export function hasCompleteLeadInfo(info: LeadInfo): boolean {
  return Boolean(info.name.trim()) && isValidEmail(info.email) && isValidPhone(info.phone);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function isValidPhone(phone: string): boolean {
  try {
    return isValidPhoneNumber(phone);
  } catch {
    return false;
  }
}
