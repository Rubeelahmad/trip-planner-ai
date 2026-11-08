/** "Book for a customer": the customer an agency's signed-in staff member is booking for in THIS browser tab.
 *
 * Kept in sessionStorage on purpose (it ends with the tab and is never shared with other tabs), and kept apart from `leadInfo`
 * (localStorage, survives for months) so one customer's name, e-mail and phone can never be offered to the next person who books in this
 * browser. This only pre-fills the booking forms and shows a banner: the discount itself (no agency markup, platform fee only) is decided by
 * the server from the staff member's sign-in, never from anything stored here. */
export interface StaffCustomer {
  name: string;
  email: string;
  phone: string;
  /** The agency site the booking is for, so a leftover value is ignored on any other agency's site. */
  agencySlug: string;
}

const KEY = "ptt_staff_customer";
export const STAFF_CUSTOMER_EVENT = "ptt-staff-customer-changed";

export function getStaffCustomer(): StaffCustomer | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<StaffCustomer>;
    if (typeof p.email !== "string" || typeof p.agencySlug !== "string" || !p.email) return null;
    return { name: typeof p.name === "string" ? p.name : "", email: p.email, phone: typeof p.phone === "string" ? p.phone : "", agencySlug: p.agencySlug };
  } catch {
    return null;
  }
}

export function setStaffCustomer(customer: StaffCustomer): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(customer));
  } catch {
    // storage blocked: the booking still works, the forms just start empty
  }
  window.dispatchEvent(new Event(STAFF_CUSTOMER_EVENT));
}

export function clearStaffCustomer(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
  window.dispatchEvent(new Event(STAFF_CUSTOMER_EVENT));
}
