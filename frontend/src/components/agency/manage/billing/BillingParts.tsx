"use client";

import clsx from "clsx";
import {
  AlertTriangle,
  BedDouble,
  CalendarClock,
  Check,
  Coins,
  FileDown,
  Gift,
  Plane,
  RotateCcw,
  Sparkles,
  TrendingDown,
  type LucideIcon,
} from "lucide-react";
import { Badge, Button, Card, ErrorNotice, Skeleton } from "@/components/ui";
import type { Agency, Invoice, Plan, PublicPlans } from "@/lib/b2bApi";
import { BILLING_LABELS, formatDate, formatMoney, formatNumber, planPriceSuffix } from "@/lib/format";
import { AdminOnlyHint } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

// --- helpers (module level so render stays pure) ----------------------------------

export function isFuture(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t > Date.now();
}

export function creditsLabel(n: number): string {
  return `${formatNumber(n)} credit${n === 1 ? "" : "s"}`;
}

/** Price per credit with enough precision to compare plans ($0.163). */
export function costPerCredit(plan: Plan): string | null {
  if (plan.included_credits <= 0) return null;
  const amount = plan.price_cents / 100 / plan.included_credits;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: plan.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: amount < 1 ? 3 : 2,
    }).format(amount);
  } catch {
    return `${plan.currency} ${amount.toFixed(3)}`;
  }
}

export function creditsPeriodLabel(plan: Plan): string {
  if (plan.billing_type === "monthly") return `${creditsLabel(plan.included_credits)} every month`;
  if (plan.billing_type === "annual") return `${creditsLabel(plan.included_credits)} per year`;
  return `${creditsLabel(plan.included_credits)}, one-time`;
}

type CreditCosts = PublicPlans["credit_costs"];

/** "1 credit per AI trip search · 1 credit per plan download · Flight & hotel searches: free" */
export function creditCostSummary(c: CreditCosts): string {
  const parts: string[] = [];
  parts.push(c.trip_search > 0 ? `${creditsLabel(c.trip_search)} per AI trip search` : "AI trip searches: free");
  parts.push(c.plan_download > 0 ? `${creditsLabel(c.plan_download)} per plan download` : "Plan downloads: free");
  if (c.flight_search === 0 && c.hotel_search === 0) parts.push("Flight & hotel searches: free");
  else if (c.flight_search === c.hotel_search) parts.push(`${creditsLabel(c.flight_search)} per flight or hotel search`);
  else {
    parts.push(c.flight_search > 0 ? `${creditsLabel(c.flight_search)} per flight search` : "Flight searches: free");
    parts.push(c.hotel_search > 0 ? `${creditsLabel(c.hotel_search)} per hotel search` : "Hotel searches: free");
  }
  return parts.join(" · ");
}

// --- hero ----------------------------------------------------------------------

function HeroStat({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-border/80 bg-surface/80 px-3.5 py-3">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold text-muted">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </p>
      <div className="mt-1 text-sm font-semibold">{children}</div>
    </div>
  );
}

export function CreditsHero({
  agency,
  usedLast30,
  usageLoading,
  usageError,
  pricing,
  pricingError,
  onRetryPricing,
}: {
  agency: Agency;
  usedLast30: number | undefined;
  usageLoading: boolean;
  usageError: string | null;
  pricing: PublicPlans | undefined;
  pricingError: string | null;
  onRetryPricing: () => void;
}) {
  const { t } = useLanguage();
  const balance = agency.credits_balance;
  const active = agency.status === "active";
  const low = active && balance < 20;
  const periodActive = isFuture(agency.current_period_end);
  const perDay = usedLast30 && usedLast30 > 0 ? usedLast30 / 30 : 0;
  const daysLeft = perDay > 0 ? Math.floor(balance / perDay) : null;

  const COST_ROWS: { key: keyof CreditCosts; label: string; detail: string; icon: LucideIcon }[] = [
    { key: "trip_search", label: t("billing.costTripSearch"), detail: t("billing.costTripSearchDetail"), icon: Sparkles },
    { key: "plan_download", label: t("billing.costPlanDownload"), detail: t("billing.costPlanDownloadDetail"), icon: FileDown },
    { key: "flight_search", label: t("billing.costFlightSearch"), detail: t("billing.costFlightSearchDetail"), icon: Plane },
    { key: "hotel_search", label: t("billing.costHotelSearch"), detail: t("billing.costHotelSearchDetail"), icon: BedDouble },
  ];

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="relative overflow-hidden bg-linear-to-br from-brand/12 via-brand/5 to-accent/12 p-6 sm:p-7">
          <div className="absolute -right-16 -top-16 h-48 w-48 rounded-full bg-brand/8" aria-hidden />
          <div className="relative">
            <p className="flex items-center gap-2 text-xs font-semibold text-muted">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand text-white">
                <Coins className="h-4 w-4" />
              </span>
              {t("billing.creditsBalance")}
            </p>
            <p className="mt-3 text-5xl font-bold tracking-tight tabular-nums sm:text-6xl">{formatNumber(balance)}</p>
            <p className="mt-1 text-sm text-muted">
              {t("billing.creditsAvailable")}
              {daysLeft !== null && active && (
                <>
                  {" · "}
                  <span className="text-foreground/80">
                    {t("billing.about")} {formatNumber(daysLeft)} {daysLeft === 1 ? t("billing.day") : t("billing.daysWord")} {t("billing.atYourPace")}
                  </span>
                </>
              )}
            </p>
            {low && (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t("billing.runningLow")}
              </p>
            )}

            <div className="mt-6 grid gap-2.5 sm:grid-cols-3">
              <HeroStat icon={Sparkles} label={t("billing.currentPlan")}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate">{agency.plan_name ?? t("billing.noPlanYet")}</span>
                  {agency.plan_billing_type && (
                    <Badge tone="brand">{BILLING_LABELS[agency.plan_billing_type] ?? agency.plan_billing_type}</Badge>
                  )}
                </span>
              </HeroStat>
              <HeroStat icon={CalendarClock} label={t("billing.billingPeriod")}>
                {agency.current_period_end ? (
                  <span title={formatDate(agency.current_period_end, { weekday: "short" })}>
                    {periodActive ? t("billing.currentPeriodEnds") : t("billing.periodEnded")}{" "}
                    {formatDate(agency.current_period_end)}
                  </span>
                ) : (
                  <span className="text-muted">{t("billing.noActiveSubscription")}</span>
                )}
              </HeroStat>
              <HeroStat icon={TrendingDown} label={t("billing.usedLast30")}>
                {usageLoading ? (
                  <Skeleton className="h-5 w-16" />
                ) : usageError ? (
                  <span className="text-muted" title={usageError}>
                    {t("billing.unavailable")}
                  </span>
                ) : (
                  <span className="tabular-nums">{creditsLabel(usedLast30 ?? 0)}</span>
                )}
              </HeroStat>
            </div>
          </div>
        </div>

        <div className="border-t border-border p-6 sm:p-7 lg:border-l lg:border-t-0">
          <h2 className="text-sm font-semibold">{t("billing.howCreditsWork")}</h2>
          {pricingError && !pricing ? (
            <div className="mt-3">
              <ErrorNotice message={pricingError} onRetry={onRetryPricing} />
            </div>
          ) : !pricing ? (
            <div className="mt-4 space-y-3">
              <Skeleton className="h-4 w-4/5" />
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          ) : (
            <>
              <p className="mt-1 text-xs leading-relaxed text-muted">{creditCostSummary(pricing.credit_costs)}</p>
              <ul className="mt-4 space-y-1">
                {COST_ROWS.map((row) => {
                  const cost = pricing.credit_costs[row.key];
                  return (
                    <li key={row.key} className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-foreground/3">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
                        <row.icon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{row.label}</span>
                        <span className="block text-[11px] leading-snug text-muted">{row.detail}</span>
                      </span>
                      {cost > 0 ? (
                        <Badge tone="brand">{creditsLabel(cost)}</Badge>
                      ) : (
                        <Badge tone="success">{t("billing.free")}</Badge>
                      )}
                    </li>
                  );
                })}
              </ul>
              <ul className="mt-4 space-y-2 border-t border-border pt-4 text-[11px] leading-relaxed text-muted">
                <li className="flex gap-2">
                  <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t("billing.refundNote")}
                </li>
                <li className="flex gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t("billing.zeroCreditsNote")}
                </li>
                {pricing.trial_credits > 0 && (
                  <li className="flex gap-2">
                    <Gift className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {agency.trial_credits_granted
                      ? `${t("billing.trialAddedPrefix")} ${creditsLabel(pricing.trial_credits)} ${t("billing.trialAddedSuffix")}`
                      : `${t("billing.trialPendingPrefix")} ${creditsLabel(pricing.trial_credits)} ${t("billing.trialPendingSuffix")}`}
                  </li>
                )}
              </ul>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

export function CreditsHeroSkeleton() {
  return (
    <Card padded={false} className="overflow-hidden">
      <div className="grid gap-6 p-6 sm:p-7 lg:grid-cols-2">
        <div className="space-y-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-14 w-40" />
          <div className="grid gap-2.5 sm:grid-cols-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        </div>
        <div className="space-y-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-4/5" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      </div>
    </Card>
  );
}

// --- plan card --------------------------------------------------------------------

export function PlanCard({
  plan,
  isCurrent,
  bestValue,
  pendingInvoice,
  canManage,
  onChoose,
}: {
  plan: Plan;
  isCurrent: boolean;
  bestValue: boolean;
  pendingInvoice: Invoice | undefined;
  canManage: boolean;
  onChoose: () => void;
}) {
  const { t } = useLanguage();
  const perCredit = costPerCredit(plan);
  const subscription = plan.billing_type !== "credits";
  const cta = subscription ? (isCurrent ? t("billing.renewPlan") : t("billing.choosePlan")) : t("overview.buyCredits");

  return (
    <Card
      className={clsx(
        "flex flex-col transition",
        isCurrent ? "border-brand/50 ring-2 ring-brand/25" : "hover:border-brand/30"
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="mr-auto text-base font-semibold">{plan.name}</h3>
        {isCurrent && (
          <Badge tone="brand" dot>
            {t("billing.currentPlanBadge")}
          </Badge>
        )}
        {bestValue && !isCurrent && <Badge tone="success">{t("billing.bestValue")}</Badge>}
      </div>

      <p className="mt-3 flex items-baseline gap-1">
        <span className="text-3xl font-bold tracking-tight tabular-nums">
          {formatMoney(plan.price_cents, plan.currency)}
        </span>
        <span className="text-sm text-muted">{planPriceSuffix(plan.billing_type).trim()}</span>
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-brand">
          <Coins className="h-3.5 w-3.5" />
          <span className="tabular-nums">{creditsPeriodLabel(plan)}</span>
        </span>
        {perCredit && <span className="tabular-nums text-muted">{perCredit} {t("billing.perCredit")}</span>}
      </div>

      {plan.description && <p className="mt-3 text-sm leading-relaxed text-muted">{plan.description}</p>}

      {plan.features.length > 0 && (
        <ul className="mt-4 space-y-2 border-t border-border pt-4">
          {plan.features.map((feature, i) => (
            <li key={`${i}-${feature}`} className="flex items-start gap-2 text-sm">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success/12 text-success">
                <Check className="h-3 w-3" strokeWidth={3} />
              </span>
              <span className="text-foreground/85">{feature}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-auto pt-5">
        {pendingInvoice && (
          <p className="mb-2 text-[11px] font-medium text-warning">
            {t("billing.invoice")} #{pendingInvoice.id} {t("billing.forThis")} {subscription ? t("billing.planWord") : t("billing.packWord")} {t("billing.awaitingPayment")}.
          </p>
        )}
        <Button
          className="w-full"
          variant={isCurrent ? "secondary" : "primary"}
          icon={subscription ? Sparkles : Coins}
          onClick={onChoose}
          disabled={!canManage}
        >
          {cta}
        </Button>
        {!canManage && (
          <AdminOnlyHint className="mt-2">{t("billing.adminOnlyBuy")}</AdminOnlyHint>
        )}
      </div>
    </Card>
  );
}
