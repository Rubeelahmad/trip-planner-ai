/** The platform's own public contact details, shown on the main website only (never on an agency's own branded site).
 * One address, admin@, is used for everything (public contact, notifications, support). The phone number is the one the owner
 * supplied; both can be overridden with NEXT_PUBLIC_CONTACT_EMAIL / NEXT_PUBLIC_CONTACT_PHONE (and a rebuild) when they change. */
export const PLATFORM_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "admin@plantotravel.co";
export const PLATFORM_PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE || "+92 308 5851040";
