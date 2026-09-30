"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import HotelsView from "@/components/portal/search/HotelsView";

export default function HotelsPage() {
  return (
    <PortalShell>
      <RequireLeadInfo
        title="Before you search hotels"
        description="Tell us who you are so we can personalise your hotel search and keep you posted."
      >
        <HotelsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
