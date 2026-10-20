"use client";

import PortalShell from "@/components/portal/PortalShell";
import PageSeo from "@/components/portal/site/PageSeo";
import RequireFeature from "@/components/portal/RequireFeature";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import HotelsView from "@/components/portal/search/HotelsView";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function HotelsPage() {
  const { t } = useLanguage();
  return (
    <PortalShell>
      <PageSeo page="hotels" />
      <RequireFeature feature="hotels">
        <RequireLeadInfo
          title={t("requireLeadInfo.hotelsTitle")}
          description={t("requireLeadInfo.hotelsDescription")}
        >
          <HotelsView />
        </RequireLeadInfo>
      </RequireFeature>
    </PortalShell>
  );
}
