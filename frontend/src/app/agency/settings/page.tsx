"use client";

import { Clock, ExternalLink, ShieldAlert } from "lucide-react";
import { Card, ErrorNotice, Notice, PageHeader, Skeleton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useApi } from "@/lib/useApi";
import { agencyApi, type Agency } from "@/lib/b2bApi";
import { ViewOnlyNotice } from "@/components/agency/manage/shared";
import EmbedSection from "@/components/agency/manage/settings/EmbedSection";
import PublicKeySection from "@/components/agency/manage/settings/PublicKeySection";
import BrandingSection from "@/components/agency/manage/settings/BrandingSection";
import WhatsAppSection from "@/components/agency/manage/settings/WhatsAppSection";

function SettingsSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading settings">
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
  const { isAgencyAdmin, setAgency } = useDashboard();
  const { data, error, reload, setData } = useApi(() => agencyApi.settings(), []);
  const agency = data?.agency;

  function applyAgency(updated: Agency) {
    setData({ agency: updated });
    setAgency(updated);
  }

  const plannerHref = agency ? `/?agency=${encodeURIComponent(agency.public_key)}` : null;

  return (
    <>
      <PageHeader
        title="Embed & branding"
        description="Put your AI trip planner on your website in minutes and make it look like yours."
        actions={
          plannerHref ? (
            <a
              href={plannerHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-foreground transition hover:border-brand/40 hover:text-brand"
            >
              <ExternalLink className="h-4 w-4" />
              Open my planner
            </a>
          ) : undefined
        }
      />

      {!isAgencyAdmin && (
        <ViewOnlyNotice>
          You can copy the snippets and links below. Only your agency admin can change branding or rotate the key.
        </ViewOnlyNotice>
      )}

      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !agency ? (
        <SettingsSkeleton />
      ) : (
        <div className="space-y-6">
          {error && <ErrorNotice message={error} onRetry={reload} />}

          {agency.status === "pending" && (
            <Notice tone="warning" icon={Clock} title="Your planner goes live once your agency is approved">
              You can add the snippet to your website now. Until approval, travellers who open it see a friendly
              &ldquo;planner unavailable&rdquo; message with your contact details.
            </Notice>
          )}
          {agency.status === "suspended" && (
            <Notice tone="danger" icon={ShieldAlert} title="Your planner is offline while your agency is suspended">
              Snippets and links keep their place on your website and start working again as soon as your agency is
              reactivated.
            </Notice>
          )}

          <EmbedSection agency={agency} />

          <WhatsAppSection canManage={isAgencyAdmin} />

          <PublicKeySection
            agency={agency}
            canManage={isAgencyAdmin}
            onRotated={(updated) => {
              applyAgency(updated);
              toast.success("New public key created — update your website with the new snippet.");
            }}
          />

          <div id="branding" className="scroll-mt-24">
            <BrandingSection
              key={agency.id}
              agency={agency}
              canManage={isAgencyAdmin}
              onSaved={(updated) => {
                applyAgency(updated);
                toast.success("Branding saved — your planner is updated.");
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
