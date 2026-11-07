"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import clsx from "clsx";
import {
  Activity,
  ArrowLeft,
  Building2,
  Coins,
  Download,
  ExternalLink,
  Receipt,
  Sparkles,
  UserRoundCheck,
  Users,
} from "lucide-react";
import { Card, CardHeader, EmptyState, ErrorNotice, Skeleton, StatCard } from "@/components/ui";
import { AreaChart, ChartLegend, CHART_COLORS, type ChartSeries } from "@/components/ui/charts";
import AgencyHeader from "@/components/admin/core/detail/AgencyHeader";
import BillingCard from "@/components/admin/core/detail/BillingCard";
import CreditsCard from "@/components/admin/core/detail/CreditsCard";
import FeaturesCard from "@/components/admin/core/detail/FeaturesCard";
import PlatformFeeCard from "@/components/admin/core/detail/PlatformFeeCard";
import ProfileCard from "@/components/admin/core/detail/ProfileCard";
import { PackagesCard, PublicKeyCard } from "@/components/admin/core/detail/SideCards";
import AdminWhatsAppCard from "@/components/admin/core/detail/WhatsAppCard";
import UsersCard from "@/components/admin/core/detail/UsersCard";
import { ConfirmDialog, LinkButton, type ConfirmSpec } from "@/components/admin/core/shared";
import { shortDay } from "@/components/admin/core/utils";
import { ApiError } from "@/lib/api";
import { adminApi, type AdminAgencyDetail } from "@/lib/b2bApi";
import { formatMoney, formatNumber } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const ACTIVITY_SERIES: ChartSeries[] = [
  { key: "searches", label: "AI searches", color: CHART_COLORS.brand },
  { key: "downloads", label: "Plan downloads", color: CHART_COLORS.accent },
  { key: "visitors", label: "Visitors", color: CHART_COLORS.sky },
];

/** A missing agency resolves to `null` (friendly 404) instead of an error. */
function loadAgency(id: number): Promise<AdminAgencyDetail | null> {
  if (!Number.isInteger(id) || id <= 0) return Promise.resolve(null);
  return adminApi.agency(id).catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
}

export default function AdminAgencyDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const detail = useApi(() => loadAgency(id), [id]);
  const plans = useApi(() => adminApi.plans(), []);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  const data = detail.data;
  const loaded = data !== undefined && data !== null;

  // Deep links like /admin/agencies/12#credits or #whatsapp (from "Add
  // credits" or the WhatsApp requests queue) land on that card once it's rendered.
  useEffect(() => {
    if (!loaded || !window.location.hash) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded]);

  if (data === undefined) {
    return detail.error ? (
      <>
        <BackLink />
        <ErrorNotice message={detail.error} onRetry={detail.reload} />
      </>
    ) : (
      <DetailSkeleton />
    );
  }

  if (data === null) {
    return (
      <>
        <BackLink />
        <Card>
          <EmptyState
            icon={Building2}
            title="Agency not found"
            description="It may have been removed, or the link is incomplete. Every agency on the platform is listed on the Agencies page."
            action={
              <LinkButton href="/admin/agencies" variant="primary" icon={ArrowLeft}>
                Back to agencies
              </LinkButton>
            }
          />
        </Card>
      </>
    );
  }

  const { agency, stats } = data;
  const reload = detail.reload;
  const activityTotal = stats.series.reduce((sum, d) => sum + d.searches + d.downloads + d.visitors, 0);

  return (
    <>
      <AgencyHeader agency={agency} onConfirm={setConfirm} onChanged={reload} />

      {detail.error && (
        <div className="mb-6">
          <ErrorNotice message={detail.error} onRetry={reload} />
        </div>
      )}

      <div className={clsx("space-y-6 transition-opacity", detail.loading && "opacity-80")} aria-busy={detail.loading}>
        <section aria-label="Last 30 days" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard label="Visitors" value={formatNumber(stats.unique_visitors)} icon={Users} tone="info" hint="Last 30 days" />
          <StatCard
            label="AI trip searches"
            value={formatNumber(stats.trip_searches)}
            icon={Sparkles}
            tone="brand"
            hint="Last 30 days"
          />
          <StatCard
            label="Plan downloads"
            value={formatNumber(stats.plans_downloaded)}
            icon={Download}
            tone="accent"
            hint="Last 30 days"
          />
          <StatCard
            label="Total leads"
            value={formatNumber(stats.leads_total)}
            icon={UserRoundCheck}
            tone="success"
            hint={`${formatNumber(stats.new_leads)} new in 30 days`}
          />
          <StatCard
            label="Revenue to date"
            value={formatMoney(stats.revenue_cents)}
            icon={Receipt}
            tone="success"
            hint="Paid invoices"
          />
          <StatCard
            label="Credits balance"
            value={formatNumber(agency.credits_balance)}
            icon={Coins}
            tone={agency.credits_balance < 20 ? "warning" : "brand"}
            hint={`${formatNumber(stats.credits_used)} used in 30 days`}
          />
        </section>

        <div className="grid items-start gap-6 lg:grid-cols-3">
          <div className="min-w-0 space-y-6 lg:col-span-2">
            <Card>
              <CardHeader
                icon={Activity}
                title="Traveller activity"
                description="Daily totals on their planner, last 30 days"
                action={activityTotal > 0 ? <ChartLegend series={ACTIVITY_SERIES} /> : undefined}
                className="flex-col sm:flex-row"
              />
              {activityTotal > 0 ? (
                <AreaChart
                  data={stats.series.map((d) => ({ ...d }))}
                  series={ACTIVITY_SERIES}
                  xKey="day"
                  height={220}
                  formatX={shortDay}
                  formatY={(v) => formatNumber(Math.round(v))}
                />
              ) : (
                <EmptyState
                  icon={Activity}
                  className="py-10"
                  title="No traveller activity in the last 30 days"
                  description={
                    agency.status === "active"
                      ? `Once travellers use ${agency.name}'s planner, daily searches, downloads and visitors show up here.`
                      : `${agency.name}'s planner is offline until the agency is active.`
                  }
                  action={
                    <LinkButton
                      href={`/?agy=${encodeURIComponent(agency.slug)}`}
                      external
                      size="sm"
                      icon={ExternalLink}
                    >
                      Open their planner
                    </LinkButton>
                  }
                />
              )}
            </Card>

            <CreditsCard agency={agency} transactions={data.transactions} onChanged={reload} />

            <PlatformFeeCard agencyId={agency.id} isPlatformOwned={Boolean(agency.is_platform_owned)} />

            <BillingCard
              agency={agency}
              invoices={data.invoices}
              plans={plans.data?.plans}
              plansError={plans.data ? null : plans.error}
              onRetryPlans={plans.reload}
              onConfirm={setConfirm}
              onChanged={reload}
            />

            <UsersCard users={data.users} agencyName={agency.name} onConfirm={setConfirm} onChanged={reload} />
          </div>

          <div className="min-w-0 space-y-6">
            <ProfileCard
              key={agency.id}
              agency={agency}
              onSaved={(updated) => detail.setData((prev) => (prev ? { ...prev, agency: updated } : (prev ?? null)))}
            />
            <FeaturesCard
              key={`features-${agency.id}`}
              agency={agency}
              onSaved={(updated) => detail.setData((prev) => (prev ? { ...prev, agency: updated } : (prev ?? null)))}
            />
            <PublicKeyCard agency={agency} />
            <div id="whatsapp" className="scroll-mt-24">
              <AdminWhatsAppCard
                agencyId={agency.id}
                agencyName={agency.name}
                channel={data.whatsapp.channel}
                requestPending={data.whatsapp.request_pending}
                onChanged={(channel) =>
                  detail.setData((prev) =>
                    prev ? { ...prev, whatsapp: { channel, request_pending: channel ? false : prev.whatsapp.request_pending } } : (prev ?? null)
                  )
                }
                onRequestDismissed={() =>
                  detail.setData((prev) => (prev ? { ...prev, whatsapp: { ...prev.whatsapp, request_pending: false } } : (prev ?? null)))
                }
              />
            </div>
            <PackagesCard packages={data.packages} agencyName={agency.name} />
          </div>
        </div>
      </div>

      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}

function BackLink() {
  return (
    <Link
      href="/admin/agencies"
      className="mb-4 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-brand hover:text-brand-hover"
    >
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
      All agencies
    </Link>
  );
}

function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading agency">
      <Skeleton className="mb-3 h-3 w-24" />
      <div className="mb-8 flex items-center gap-4">
        <Skeleton className="h-14 w-14 rounded-2xl" />
        <div className="space-y-2">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Skeleton className="h-72 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
        <div className="space-y-6">
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
