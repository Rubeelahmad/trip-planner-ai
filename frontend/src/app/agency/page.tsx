"use client";

import { useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import {
  Ban,
  ChartPie,
  Coins,
  ExternalLink,
  FileDown,
  Map as MapIcon,
  MapPin,
  Sparkles,
  Target,
  TrendingUp,
  TriangleAlert,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Card, CardHeader, EmptyState, ErrorNotice, Notice, PageHeader, StatCard } from "@/components/ui";
import {
  AreaChart,
  BarList,
  CHART_COLORS,
  ChartLegend,
  DonutChart,
  FunnelChart,
  type ChartSeries,
} from "@/components/ui/charts";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { LEAD_STATUSES, LEAD_STATUS_META } from "@/components/dashboard/status";
import {
  GetStartedCard,
  OtherChannelsCard,
  OverviewSkeleton,
  RecentActivityCard,
} from "@/components/agency/insights/overview";
import {
  ButtonLink,
  PeriodTabs,
  firstName,
  plannerUrl,
  shortDay,
  type Period,
} from "@/components/agency/insights/shared";
import { agencyApi, type Agency, type AgencyOverview } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useApi } from "@/lib/useApi";
import { formatCompact, formatNumber, percentChange, rate } from "@/lib/format";

const LOW_CREDIT_THRESHOLD = 20;

/** Hide the zero-vs-zero "0%" badge; keep "New" (null) and real changes. */
function kpiDelta(current: number, previous: number): number | null | undefined {
  if (current === 0 && previous === 0) return undefined;
  return percentChange(current, previous);
}

function yTick(value: number): string {
  return Number.isInteger(value) ? formatCompact(value) : "";
}

export default function AgencyOverviewPage() {
  const { t } = useLanguage();
  const { user, agency: sessionAgency, setAgency, isAgencyAdmin } = useDashboard();
  const [days, setDays] = useState<Period>(30);

  const { data, error, loading, reload } = useApi(
    () =>
      agencyApi.overview(days).then((res) => {
        // The overview carries a fresh copy of the agency — keep the
        // sidebar's credit balance in step with it.
        setAgency(res.agency);
        return res;
      }),
    [days]
  );

  const agency = data?.agency ?? sessionAgency;
  const refreshing = loading && !!data;

  return (
    <div>
      <PageHeader
        eyebrow={agency?.name}
        title={`${t("overview.welcomeBack")}, ${firstName(user.full_name, user.email)}`}
        description={`${t("overview.description")} ${days}${t("overview.days")}.`}
        actions={
          <>
            <PeriodTabs value={days} onChange={setDays} />
            {agency && (
              <ButtonLink href={plannerUrl(agency.slug)} newTab icon={ExternalLink}>
                {t("overview.openPlanner")}
              </ButtonLink>
            )}
          </>
        }
      />

      {agency && <CreditAlert agency={agency} isAgencyAdmin={isAgencyAdmin} />}

      {error && (
        <div className="mb-6">
          <ErrorNotice message={error} onRetry={reload} />
        </div>
      )}

      {!data ? (
        !error && <OverviewSkeleton />
      ) : (
        <div
          className={clsx("space-y-6 transition-opacity", refreshing && "opacity-60")}
          aria-busy={refreshing}
        >
          <OverviewBody overview={data} isAgencyAdmin={isAgencyAdmin} />
        </div>
      )}
    </div>
  );
}

function CreditAlert({ agency, isAgencyAdmin }: { agency: Agency; isAgencyAdmin: boolean }) {
  const { t } = useLanguage();
  if (agency.status !== "active") return null;
  const balance = agency.credits_balance;
  if (balance >= LOW_CREDIT_THRESHOLD) return null;
  const cta = (
    <ButtonLink href="/agency/billing" variant={balance <= 0 ? "primary" : "secondary"} size="sm" icon={Coins}>
      {isAgencyAdmin ? t("overview.buyCredits") : t("overview.viewBilling")}
    </ButtonLink>
  );
  return (
    <div className="mb-6">
      {balance <= 0 ? (
        <Notice tone="danger" icon={Ban} title={t("overview.pausedTitle")} action={cta}>
          {t("overview.pausedBody")}{" "}
          {isAgencyAdmin ? t("overview.pausedCtaAdmin") : t("overview.pausedCtaAgent")}
        </Notice>
      ) : (
        <Notice
          tone="warning"
          icon={TriangleAlert}
          title={`${t("overview.creditsLeft")} ${formatNumber(balance)}`}
          action={cta}
        >
          {t("overview.lowCreditsBody")}{" "}
          {isAgencyAdmin ? t("overview.lowCreditsCtaAdmin") : t("overview.lowCreditsCtaAgent")}
        </Notice>
      )}
    </div>
  );
}

function OverviewBody({ overview, isAgencyAdmin }: { overview: AgencyOverview; isAgencyAdmin: boolean }) {
  const { t } = useLanguage();
  const { current: c, previous: p, days, agency } = overview;
  const noActivityYet = c.sessions === 0 && p.sessions === 0 && overview.recent_activity.length === 0;
  const periodHint = `${t("overview.vsPrevious")} ${days}d`;

  const TRAFFIC_SERIES: ChartSeries[] = [
    { key: "visitors", label: t("overview.visitors"), color: CHART_COLORS.sky },
    { key: "searches", label: t("overview.aiSearches"), color: CHART_COLORS.brand },
    { key: "downloads", label: t("overview.pdfDownloads"), color: CHART_COLORS.accent },
  ];

  const kpis: {
    label: string;
    value: number;
    previous: number;
    icon: LucideIcon;
    tone: "brand" | "success" | "warning" | "info" | "accent";
    hint?: string;
  }[] = [
    { label: t("overview.uniqueVisitors"), value: c.unique_visitors, previous: p.unique_visitors, icon: Users, tone: "brand" },
    { label: t("overview.aiSearches"), value: c.trip_searches, previous: p.trip_searches, icon: Sparkles, tone: "accent" },
    { label: t("overview.plansGenerated"), value: c.plans_generated, previous: p.plans_generated, icon: MapIcon, tone: "info" },
    { label: t("overview.pdfDownloads"), value: c.plans_downloaded, previous: p.plans_downloaded, icon: FileDown, tone: "success" },
    { label: t("overview.newLeads"), value: c.new_leads, previous: p.new_leads, icon: UserPlus, tone: "brand" },
    {
      label: t("overview.creditsUsed"),
      value: c.credits_used,
      previous: p.credits_used,
      icon: Coins,
      tone: "warning",
      hint: `${t("overview.balance")} ${formatNumber(agency.credits_balance)}`,
    },
  ];

  const chartData = overview.series.map((point) => ({
    day: point.day,
    visitors: point.visitors,
    searches: point.searches,
    downloads: point.downloads,
  }));
  const chartHasData = chartData.some((d) => d.visitors || d.searches || d.downloads);

  const leadSegments = LEAD_STATUSES.map((s) => ({
    label: LEAD_STATUS_META[s].label,
    value: overview.lead_status[s] ?? 0,
    color: LEAD_STATUS_META[s].color,
  }));
  const leadTotal = leadSegments.reduce((sum, s) => sum + s.value, 0);

  return (
    <>
      {noActivityYet && (
        <GetStartedCard agency={agency} livePackages={overview.live_packages} isAgencyAdmin={isAgencyAdmin} />
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        {kpis.map((k) => (
          <StatCard
            key={k.label}
            label={k.label}
            value={formatNumber(k.value)}
            icon={k.icon}
            tone={k.tone}
            delta={kpiDelta(k.value, k.previous)}
            hint={k.hint ?? periodHint}
          />
        ))}
      </div>

      {/* `items-start` — without it, CSS Grid's default `stretch` makes
         both cells match whichever card is taller, leaving dead blank
         space inside the shorter one instead of each card being exactly
         as tall as its own content (see the matching fix on /admin). */}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title={t("overview.trafficTitle")}
            description={`${t("overview.trafficDescription")} · ${t("overview.last")} ${days} ${t("overview.days")}`}
            icon={TrendingUp}
          />
          <div className="mb-3">
            <ChartLegend series={TRAFFIC_SERIES} />
          </div>
          <div className="relative">
            <AreaChart data={chartData} series={TRAFFIC_SERIES} xKey="day" formatX={shortDay} formatY={yTick} />
            {!chartHasData && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <p className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted shadow-sm">
                  {t("overview.noActivity")}
                </p>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title={t("overview.funnelTitle")} description={t("overview.funnelDescription")} icon={Target} />
          <div className="mb-5 rounded-xl bg-linear-to-br from-brand/8 to-accent/8 px-4 py-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">{t("overview.conversionRate")}</p>
            <p className="mt-0.5 text-3xl font-bold tracking-tight tabular-nums">
              {rate(c.new_leads, c.unique_visitors)}
            </p>
            <p className="mt-0.5 text-xs text-muted tabular-nums">
              {formatNumber(c.new_leads)} {t("overview.newLeadsFrom")} {formatNumber(c.unique_visitors)}{" "}
              {t("overview.visitorsLower")}
            </p>
          </div>
          <FunnelChart
            steps={[
              { label: t("overview.visitors"), value: c.unique_visitors },
              { label: t("overview.aiSearches"), value: c.trip_searches },
              { label: t("overview.plansGenerated"), value: c.plans_generated },
              { label: t("overview.downloads"), value: c.plans_downloaded },
            ]}
          />
        </Card>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader
            title={t("overview.topDestinations")}
            description={`${t("overview.byAiSearches")} · ${t("overview.last")} ${days} ${t("overview.days")}`}
            icon={MapPin}
          />
          {overview.top_destinations.length === 0 ? (
            <EmptyState
              icon={MapPin}
              title={t("overview.noDestinationsTitle")}
              description={t("overview.noDestinationsBody")}
              className="py-8"
            />
          ) : (
            <BarList
              items={overview.top_destinations.map((d) => ({
                label: d.destination,
                value: d.searches,
                secondary: `${formatNumber(d.converted)} ${t("overview.converted")}`,
              }))}
              formatValue={formatNumber}
            />
          )}
        </Card>

        <Card>
          <CardHeader
            title={t("overview.leadPipeline")}
            description={t("overview.leadPipelineDescription")}
            icon={ChartPie}
            action={
              <Link href="/agency/leads" className="text-xs font-semibold text-brand hover:underline">
                {t("overview.viewLeads")} →
              </Link>
            }
          />
          {leadTotal === 0 ? (
            <EmptyState
              icon={UserPlus}
              title={t("overview.noLeadsTitle")}
              description={t("overview.noLeadsBody")}
              className="py-8"
            />
          ) : (
            <DonutChart
              segments={leadSegments}
              centerValue={formatNumber(leadTotal)}
              centerLabel={leadTotal === 1 ? t("overview.lead") : t("overview.leads")}
            />
          )}
        </Card>

        <OtherChannelsCard overview={overview} />
      </div>

      <RecentActivityCard events={overview.recent_activity} plannerHref={plannerUrl(agency.slug)} />
    </>
  );
}
