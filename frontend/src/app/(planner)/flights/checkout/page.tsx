"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import FlightCheckoutView from "@/components/portal/search/FlightCheckoutView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function FlightCheckoutPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <RequireLeadInfo
        title={t("requireLeadInfo.flightsTitle")}
        description={t("requireLeadInfo.flightsDescription")}
      >
        <FlightCheckoutView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
