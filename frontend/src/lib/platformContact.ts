/** The platform's own public contact details, shown on the main website only (never on an agency's own branded site).
 * Override with NEXT_PUBLIC_CONTACT_EMAIL / NEXT_PUBLIC_CONTACT_PHONE (and rebuild) once the company mailbox exists:
 * no code change needed. */
export const PLATFORM_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "dev.rubeel@gmail.com";
export const PLATFORM_PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE ?? "+971 5454406";
