"use client";

import PortalShell from "@/components/portal/PortalShell";
import PageSeo from "@/components/portal/site/PageSeo";
import RequireFeature from "@/components/portal/RequireFeature";
import PackagesView from "@/components/portal/search/PackagesView";

export default function PackagesPage() {
  return (
    <PortalShell>
      <PageSeo page="packages" />
      <RequireFeature feature="packages">
        <PackagesView />
      </RequireFeature>
    </PortalShell>
  );
}
