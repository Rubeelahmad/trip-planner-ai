"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import FlightsView from "@/components/portal/search/FlightsView";

export default function FlightsPage() {
  return (
    <PortalShell>
      <RequireLeadInfo
        title="Before you search flights"
        description="Tell us who you are so we can personalise your flight search and keep you posted."
      >
        <FlightsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
