"use client";

import PaymentResultHost from "@/components/payment/PaymentResultHost";
import StaffBookingBar from "@/components/portal/StaffBookingBar";
import { SiteProvider } from "@/components/portal/SiteProvider";
import PreviewBanner from "@/components/portal/site/PreviewBanner";
import { TenantProvider } from "@/components/portal/TenantProvider";
import WhatsAppFloatingButton from "@/components/portal/WhatsAppFloatingButton";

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
 *
 * WhatsAppFloatingButton lives here for the same reason: it used to be
 * rendered by PortalShell, which remounts fresh on every page, so its
 * pop-in animation, dismissed/localStorage check and attention-bubble
 * timer were all restarting on every navigation — visible as a little
 * flicker/jump bottom-right each time you switched tabs. Mounted once
 * here, it just stays put across the planner's own navigation.
 */
export default function PlannerLayout({ children }: { children: React.ReactNode }) {
  return (
    <TenantProvider>
      <SiteProvider>
        <StaffBookingBar />
        {children}
        <WhatsAppFloatingButton />
        <PreviewBanner />
        <PaymentResultHost />
      </SiteProvider>
    </TenantProvider>
  );
}
