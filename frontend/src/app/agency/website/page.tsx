"use client";

import { Notice } from "@/components/ui";
import Studio from "@/components/agency/website/Studio";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function AgencyWebsitePage() {
  const { isAgencyAdmin, agency } = useDashboard();
  const { t } = useLanguage();
  if (agency?.is_platform_owned) {
    return <Notice tone="info" title={t("studio.title")}>{t("studio.mainManaged")}</Notice>;
  }
  if (!isAgencyAdmin) {
    return <Notice tone="info" title={t("studio.title")}>Only your agency&apos;s admin can change the website.</Notice>;
  }
  return <Studio />;
}
