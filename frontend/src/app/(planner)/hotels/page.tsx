"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import HotelsView from "@/components/portal/search/HotelsView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function HotelsPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <RequireLeadInfo
        title={t("requireLeadInfo.hotelsTitle")}
        description={t("requireLeadInfo.hotelsDescription")}
      >
        <HotelsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
