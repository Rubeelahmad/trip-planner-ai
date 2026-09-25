"use client";

import PortalShell from "@/components/portal/PortalShell";
import FlightsView from "@/components/portal/search/FlightsView";

export default function FlightsPage() {
  return (
    <PortalShell>
      <FlightsView />
    </PortalShell>
  );
}
