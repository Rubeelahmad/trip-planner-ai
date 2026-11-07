"use client";

import Link from "next/link";
import { Clock, ExternalLink, MessageCircle, ShieldAlert } from "lucide-react";
import { Card, ErrorNotice, Notice, PageHeader, Skeleton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useApi } from "@/lib/useApi";
import { agencyApi, type Agency } from "@/lib/b2bApi";
import { ViewOnlyNotice } from "@/components/agency/manage/shared";
import EmbedSection from "@/components/agency/manage/settings/EmbedSection";
import PublicKeySection from "@/components/agency/manage/settings/PublicKeySection";
import BrandingSection from "@/components/agency/manage/settings/BrandingSection";
import LeadNotificationsSection from "@/components/agency/manage/settings/LeadNotificationsSection";
import AgencyCommissionCard from "@/components/commissions/AgencyCommissionCard";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

function SettingsSkeleton({ loadingLabel }: { loadingLabel: string }) {
  return (
    <div className="space-y-6" aria-busy="true" aria-label={loadingLabel}>
      <Card>
        <Skeleton className="mb-2 h-5 w-64" />
        <Skeleton className="mb-5 h-3 w-96 max-w-full" />
        <Skeleton className="mb-5 h-9 w-80 max-w-full" />
        <Skeleton className="h-11 w-full" />
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      </Card>
      <Card>
        <Skeleton className="mb-4 h-5 w-32" />
        <Skeleton className="h-11 w-full" />
      </Card>
      <Card>
        <Skeleton className="mb-5 h-5 w-28" />
        <div className="grid gap-8 lg:grid-cols-2">
          <div className="space-y-4">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
          <Skeleton className="h-96" />
        </div>
      </Card>
    </div>
  );
}

export default function AgencySettingsPage() {
  const { t } = useLanguage();
  const { isAgencyAdmin, setAgency } = useDashboard();
  const { data, error, reload, setData } = useApi(() => agencyApi.settings(), []);
  const agency = data?.agency;

  function applyAgency(updated: Agency) {
    setData({ agency: updated });
    setAgency(updated);
  }

  const plannerHref = agency ? `/?agy=${encodeURIComponent(agency.slug)}` : null;

  return (
    <>
      <PageHeader
        title={t("dashboard.nav.settings")}
        description={t("settings.description")}
        actions={
          plannerHref ? (
            <a
              href={plannerHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-foreground transition hover:border-brand/40 hover:text-brand"
            >
              <ExternalLink className="h-4 w-4" />
              {t("settings.openMyPlanner")}
            </a>
          ) : undefined
        }
      />

      {!isAgencyAdmin && (
        <ViewOnlyNotice>
          {t("settings.viewOnlyNotice")}
        </ViewOnlyNotice>
      )}

      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !agency ? (
        <SettingsSkeleton loadingLabel={t("settings.loading")} />
      ) : (
        <div className="space-y-6">
          {error && <ErrorNotice message={error} onRetry={reload} />}

          {agency.status === "pending" && (
            <Notice tone="warning" icon={Clock} title={t("settings.pendingTitle")}>
              {t("settings.pendingBody")}
            </Notice>
          )}
          {agency.status === "suspended" && (
            <Notice tone="danger" icon={ShieldAlert} title={t("settings.suspendedTitle")}>
              {t("settings.suspendedBody")}
            </Notice>
          )}

          <EmbedSection agency={agency} />

          <LeadNotificationsSection
            key={agency.id}
            agency={agency}
            canManage={isAgencyAdmin}
            onSaved={(updated) => {
              applyAgency(updated);
              toast.success(t("settings.leadNotifications.savedToast"));
            }}
          />

          <Notice tone="info" icon={MessageCircle} title={t("waIntegration.movedTitle")}>
            {t("waIntegration.movedBody")}{" "}
            <Link href="/agency/whatsapp" className="font-semibold text-brand hover:underline">{t("waIntegration.movedLink")}</Link>
          </Notice>

          <AgencyCommissionCard />

          <PublicKeySection
            agency={agency}
            canManage={isAgencyAdmin}
            onRotated={(updated) => {
              applyAgency(updated);
              toast.success(t("settings.publicKeyRotatedToast"));
            }}
          />

          <div id="branding" className="scroll-mt-24">
            <BrandingSection
              key={agency.id}
              agency={agency}
              canManage={isAgencyAdmin}
              onSaved={(updated) => {
                applyAgency(updated);
                toast.success(t("settings.brandingSavedToast"));
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
