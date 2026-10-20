"use client";

import { useState } from "react";
import clsx from "clsx";
import { Activity, BarChart3, Building2, Coins, Download, Receipt, Repeat, Sparkles } from "lucide-react";
import { Card, CardHeader, ErrorNotice, PageHeader, Spinner, StatCard, Tabs } from "@/components/ui";
import { AreaChart, BarChart, ChartLegend, CHART_COLORS, type ChartSeries } from "@/components/ui/charts";
import {
  ActivityFeed,
  ApprovalsQueue,
  AttentionStrip,
  DestinationsCard,
  LowCreditCard,
  OverviewSkeleton,
  TopAgenciesCard,
  WhatsAppRequestsCard,
} from "@/components/admin/core/overview";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/core/shared";
import { MainAgencyCard } from "@/components/admin/core/MainAgencyCard";
import { approveSpec } from "@/components/admin/core/statusActions";
import { monthLabel, shortDay } from "@/components/admin/core/utils";
import { adminApi } from "@/lib/b2bApi";
import { formatMoney, formatNumber, percentChange } from "@/lib/format";
import { useApi } from "@/lib/useApi";

type Period = "7" | "30" | "90";

const PERIODS: { value: Period; label: string }[] = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

const ACTIVITY_SERIES: ChartSeries[] = [
  { key: "searches", label: "AI searches", color: CHART_COLORS.brand },
  { key: "downloads", label: "Plan downloads", color: CHART_COLORS.accent },
  { key: "visitors", label: "Visitors", color: CHART_COLORS.sky },
];

export default function AdminOverviewPage() {
  const [period, setPeriod] = useState<Period>("30");
  const days = Number(period);
  const { data, error, loading, reload } = useApi(() => adminApi.overview(days), [days]);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  const revenueByMonth = (data?.revenue_by_month ?? []).map((m) => ({
    label: monthLabel(m.month),
    value: m.revenue_cents,
  }));
  const sixMonthRevenue = revenueByMonth.reduce((sum, m) => sum + m.value, 0);
  const activityTotal = (data?.series ?? []).reduce((sum, d) => sum + d.searches + d.downloads + d.visitors, 0);

  return (
    <>
      <PageHeader
        eyebrow="Plan To Travel HQ"
        title="Platform overview"
        description="Revenue, usage and approvals across every agency on the platform."
        actions={
          <div className="flex items-center gap-2">
            {loading && data && <Spinner className="h-4 w-4" />}
            <Tabs value={period} onChange={setPeriod} options={PERIODS} />
          </div>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice message={error} onRetry={reload} />
        </div>
      )}

      {!data ? (
        !error && <OverviewSkeleton />
      ) : (
        <div className={clsx("space-y-6 transition-opacity", loading && "opacity-70")} aria-busy={loading}>
          <AttentionStrip data={data} />

          <section aria-label="Key metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard
              label="Monthly recurring revenue"
              value={formatMoney(data.revenue.mrr_cents)}
              icon={Repeat}
              tone="success"
              hint="Active monthly + annual plans"
            />
            <StatCard
              label={`Revenue, last ${days} days`}
              value={formatMoney(data.revenue.period_cents)}
              icon={Receipt}
              tone="success"
              delta={percentChange(data.revenue.period_cents, data.revenue.previous_cents)}
              hint={`${formatMoney(data.revenue.all_time_cents, "USD", { compact: true })} all time`}
            />
            <StatCard
              label="Active agencies"
              value={formatNumber(data.agencies.active)}
              icon={Building2}
              tone="brand"
              hint={`+${formatNumber(data.agencies.new_in_period)} new in period · ${formatNumber(data.agencies.total)} total`}
            />
            <StatCard
              label="AI trip searches"
              value={formatNumber(data.current.trip_searches)}
              icon={Sparkles}
              tone="brand"
              delta={percentChange(data.current.trip_searches, data.previous.trip_searches)}
              hint={`vs previous ${days} days`}
            />
            <StatCard
              label="Plan downloads"
              value={formatNumber(data.current.plans_downloaded)}
              icon={Download}
              tone="accent"
              delta={percentChange(data.current.plans_downloaded, data.previous.plans_downloaded)}
              hint={`vs previous ${days} days`}
            />
            <StatCard
              label="Credits consumed"
              value={formatNumber(data.current.credits_used)}
              icon={Coins}
              tone="warning"
              delta={percentChange(data.current.credits_used, data.previous.credits_used)}
              hint={`${formatNumber(data.agencies.credits_outstanding)} outstanding across agencies`}
            />
          </section>

          <div className="grid items-start gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader
                icon={Activity}
                title="Platform activity"
                description={`Every agency plus direct traffic, last ${days} days`}
                action={<ChartLegend series={ACTIVITY_SERIES} />}
                className="flex-col sm:flex-row"
              />
              <AreaChart
                data={data.series.map((d) => ({ ...d }))}
                series={ACTIVITY_SERIES}
                xKey="day"
                height={240}
                formatX={shortDay}
                formatY={(v) => formatNumber(Math.round(v))}
              />
              {activityTotal === 0 && (
                <p className="mt-2 text-center text-xs text-muted">No traveller activity in this period yet.</p>
              )}
            </Card>

            <Card>
              <CardHeader
                icon={BarChart3}
                title="Revenue by month"
                description={`Paid invoices · ${formatMoney(sixMonthRevenue)} over 6 months`}
              />
              <BarChart
                data={revenueByMonth}
                height={240}
                color={CHART_COLORS.success}
                formatValue={(v) => formatMoney(v, "USD", { compact: true })}
              />
              {sixMonthRevenue === 0 && (
                <p className="mt-2 text-center text-xs text-muted">
                  No paid invoices yet — revenue appears once you mark an invoice paid.
                </p>
              )}
            </Card>
          </div>

          {/* `items-start` — without it, CSS Grid's default `stretch`
             makes both cells match the taller one's height every time one
             sits noticeably taller than the other (e.g. ApprovalsQueue's
             empty-state illustration vs. a short 2-row agencies table),
             leaving dead blank space inside the shorter card instead of
             each card just being exactly as tall as its own content. */}
          {data.main_agency && <MainAgencyCard block={data.main_agency} days={days} />}

          <div className="grid items-start gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <TopAgenciesCard agencies={data.top_agencies} days={days} />
            </div>
            <ApprovalsQueue
              agencies={data.pending_agencies}
              totalPending={data.agencies.pending}
              onApprove={(a) => setConfirm(approveSpec({ id: a.id, name: a.name }, reload))}
            />
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader
                icon={Activity}
                title="Recent activity"
                description="The latest traveller actions across every agency"
              />
              <ActivityFeed events={data.recent_activity} />
            </Card>
            <div className="space-y-6">
              <LowCreditCard agencies={data.low_credit_agencies} />
              <WhatsAppRequestsCard />
              <DestinationsCard
                destinations={data.top_destinations}
                directSearches={data.direct_searches}
                days={days}
              />
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}
