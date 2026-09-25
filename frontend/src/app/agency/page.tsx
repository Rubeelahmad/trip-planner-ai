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
import { useApi } from "@/lib/useApi";
import { formatCompact, formatNumber, percentChange, rate } from "@/lib/format";

const LOW_CREDIT_THRESHOLD = 20;

const TRAFFIC_SERIES: ChartSeries[] = [
  { key: "visitors", label: "Visitors", color: CHART_COLORS.sky },
  { key: "searches", label: "AI searches", color: CHART_COLORS.brand },
  { key: "downloads", label: "PDF downloads", color: CHART_COLORS.accent },
];

/** Hide the zero-vs-zero "0%" badge; keep "New" (null) and real changes. */
function kpiDelta(current: number, previous: number): number | null | undefined {
  if (current === 0 && previous === 0) return undefined;
  return percentChange(current, previous);
}

function yTick(value: number): string {
  return Number.isInteger(value) ? formatCompact(value) : "";
}

export default function AgencyOverviewPage() {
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
        title={`Welcome back, ${firstName(user.full_name, user.email)}`}
        description={`Here's how travellers used your AI planner over the last ${days} days.`}
        actions={
          <>
            <PeriodTabs value={days} onChange={setDays} />
            {agency && (
              <ButtonLink href={plannerUrl(agency.public_key)} newTab icon={ExternalLink}>
                Open my AI planner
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
  if (agency.status !== "active") return null;
  const balance = agency.credits_balance;
  if (balance >= LOW_CREDIT_THRESHOLD) return null;
  const cta = (
    <ButtonLink href="/agency/billing" variant={balance <= 0 ? "primary" : "secondary"} size="sm" icon={Coins}>
      {isAgencyAdmin ? "Buy credits" : "View billing"}
    </ButtonLink>
  );
  return (
    <div className="mb-6">
      {balance <= 0 ? (
        <Notice
          tone="danger"
          icon={Ban}
          title="Your AI planner is paused — travellers are asked to contact you directly"
          action={cta}
        >
          You&apos;ve used all of your credits, so new AI trip searches and plan downloads are switched off.{" "}
          {isAgencyAdmin
            ? "Choose a plan or credit pack to get your planner running again."
            : "Ask an agency admin to top up your credits."}
        </Notice>
      ) : (
        <Notice
          tone="warning"
          icon={TriangleAlert}
          title={`Only ${formatNumber(balance)} credit${balance === 1 ? "" : "s"} left`}
          action={cta}
        >
          AI trip searches and plan downloads use credits. When they run out your planner pauses and travellers are
          asked to contact you directly.{" "}
          {isAgencyAdmin ? "Top up now to avoid missing leads." : "Let an agency admin know it's time to top up."}
        </Notice>
      )}
    </div>
  );
}

function OverviewBody({ overview, isAgencyAdmin }: { overview: AgencyOverview; isAgencyAdmin: boolean }) {
  const { current: c, previous: p, days, agency } = overview;
  const noActivityYet = c.sessions === 0 && p.sessions === 0 && overview.recent_activity.length === 0;
  const periodHint = `vs previous ${days}d`;

  const kpis: {
    label: string;
    value: number;
    previous: number;
    icon: LucideIcon;
    tone: "brand" | "success" | "warning" | "info" | "accent";
    hint?: string;
  }[] = [
    { label: "Unique visitors", value: c.unique_visitors, previous: p.unique_visitors, icon: Users, tone: "brand" },
    { label: "AI trip searches", value: c.trip_searches, previous: p.trip_searches, icon: Sparkles, tone: "accent" },
    { label: "Plans generated", value: c.plans_generated, previous: p.plans_generated, icon: MapIcon, tone: "info" },
    { label: "PDF downloads", value: c.plans_downloaded, previous: p.plans_downloaded, icon: FileDown, tone: "success" },
    { label: "New leads", value: c.new_leads, previous: p.new_leads, icon: UserPlus, tone: "brand" },
    {
      label: "Credits used",
      value: c.credits_used,
      previous: p.credits_used,
      icon: Coins,
      tone: "warning",
      hint: `Balance ${formatNumber(agency.credits_balance)}`,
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

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Traffic & engagement"
            description={`Daily visitors, AI searches and plan downloads · last ${days} days`}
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
                  No traveller activity in this period yet
                </p>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Conversion funnel" description="From first visit to downloaded plan" icon={Target} />
          <div className="mb-5 rounded-xl bg-linear-to-br from-brand/8 to-accent/8 px-4 py-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">Visitor-to-lead rate</p>
            <p className="mt-0.5 text-3xl font-bold tracking-tight tabular-nums">
              {rate(c.new_leads, c.unique_visitors)}
            </p>
            <p className="mt-0.5 text-xs text-muted tabular-nums">
              {formatNumber(c.new_leads)} new lead{c.new_leads === 1 ? "" : "s"} from {formatNumber(c.unique_visitors)}{" "}
              visitor{c.unique_visitors === 1 ? "" : "s"}
            </p>
          </div>
          <FunnelChart
            steps={[
              { label: "Visitors", value: c.unique_visitors },
              { label: "AI searches", value: c.trip_searches },
              { label: "Plans generated", value: c.plans_generated },
              { label: "Downloads", value: c.plans_downloaded },
            ]}
          />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader
            title="Top destinations"
            description={`By AI searches · last ${days} days`}
            icon={MapPin}
          />
          {overview.top_destinations.length === 0 ? (
            <EmptyState
              icon={MapPin}
              title="No destinations yet"
              description="Where travellers want to go appears here once they start planning with AI."
              className="py-8"
            />
          ) : (
            <BarList
              items={overview.top_destinations.map((d) => ({
                label: d.destination,
                value: d.searches,
                secondary: `${formatNumber(d.converted)} converted`,
              }))}
              formatValue={formatNumber}
            />
          )}
        </Card>

        <Card>
          <CardHeader
            title="Lead pipeline"
            description="All leads, by status"
            icon={ChartPie}
            action={
              <Link href="/agency/leads" className="text-xs font-semibold text-brand hover:underline">
                View leads →
              </Link>
            }
          />
          {leadTotal === 0 ? (
            <EmptyState
              icon={UserPlus}
              title="No leads yet"
              description="Travellers become leads when they download a plan or enquire about a package."
              className="py-8"
            />
          ) : (
            <DonutChart
              segments={leadSegments}
              centerValue={formatNumber(leadTotal)}
              centerLabel={leadTotal === 1 ? "lead" : "leads"}
            />
          )}
        </Card>

        <OtherChannelsCard overview={overview} />
      </div>

      <RecentActivityCard events={overview.recent_activity} plannerHref={plannerUrl(agency.public_key)} />
    </>
  );
}
