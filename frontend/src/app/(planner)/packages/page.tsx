"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireFeature from "@/components/portal/RequireFeature";
import PackagesView from "@/components/portal/search/PackagesView";

export default function PackagesPage() {
  return (
    <PortalShell>
      <RequireFeature feature="packages">
        <PackagesView />
      </RequireFeature>
    </PortalShell>
  );
}
