"use client";

import { TenantProvider } from "@/components/portal/TenantProvider";

/**
 * Shared across every traveler-facing widget route (Plan with AI, Flights,
 * Hotels, Packages, Quick plan) via this route group — a Next.js layout
 * stays mounted across client-side navigations between sibling routes, so
 * TenantProvider (and the `/api/public/context` fetch + agency branding it
 * holds) is now created ONCE per visit instead of being torn down and
 * refetched from scratch on every tab switch. That refetch-and-reset was
 * exactly what caused the visible flash back to generic "Plan To Travel"
 * branding before the agency's real name/logo/colors reappeared on each
 * navigation. PortalShell no longer provides its own TenantProvider — it
 * reads this one via context instead (see PortalShell.tsx).
 */
export default function PlannerLayout({ children }: { children: React.ReactNode }) {
  return <TenantProvider>{children}</TenantProvider>;
}
