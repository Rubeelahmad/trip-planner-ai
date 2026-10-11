"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import FlightDetailsView from "@/components/portal/search/FlightDetailsView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function FlightDetailsPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <RequireLeadInfo
        title={t("requireLeadInfo.flightsTitle")}
        description={t("requireLeadInfo.flightsDescription")}
      >
        <FlightDetailsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
