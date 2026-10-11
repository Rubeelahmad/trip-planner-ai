"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import FareOptionsView from "@/components/portal/search/FareOptionsView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function FareOptionsPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <RequireLeadInfo
        title={t("requireLeadInfo.flightsTitle")}
        description={t("requireLeadInfo.flightsDescription")}
      >
        <FareOptionsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
