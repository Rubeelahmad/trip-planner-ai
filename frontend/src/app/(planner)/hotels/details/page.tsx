"use client";

import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import HotelDetailsView from "@/components/portal/search/HotelDetailsView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function HotelDetailsPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <RequireLeadInfo
        title={t("requireLeadInfo.hotelsTitle")}
        description={t("requireLeadInfo.hotelsDescription")}
      >
        <HotelDetailsView />
      </RequireLeadInfo>
    </PortalShell>
  );
}
