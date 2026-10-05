"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import FlightsView from "@/components/portal/search/FlightsView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function FlightsPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <RequireLeadInfo
        title={t("requireLeadInfo.flightsTitle")}
        description={t("requireLeadInfo.flightsDescription")}
      >
        <FlightsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
