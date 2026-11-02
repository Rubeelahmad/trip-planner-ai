"use client";

import { useState } from "react";
import clsx from "clsx";
import { ArrowRight, BedDouble, Check, Coins, FileDown, Gift, MessageSquareText, Plane, Sparkles, Star, Tag } from "lucide-react";
import { Badge, EmptyState, ErrorNotice, Skeleton, Tabs } from "@/components/ui";
import type { BillingType, Plan, PublicPlans } from "@/lib/b2bApi";
import { BILLING_LABELS, formatMoney, formatNumber, planPriceSuffix } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import ButtonLink from "./ButtonLink";
import Reveal from "./Reveal";

const TAB_ORDER: BillingType[] = ["monthly", "annual", "credits"];

/** Cost per credit needs more precision than formatMoney's 2 decimals
 * (e.g. $0.0993 would otherwise read as $0.10). */
function perCredit(plan: Plan): string {
  if (!plan.included_credits) return "—";
  const amount = plan.price_cents / 100 / plan.included_credits;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: plan.currency || "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: amount < 1 ? 3 : 2,
    }).format(amount);
  } catch {
    return `${plan.currency} ${amount.toFixed(3)}`;
  }
}

/** The subscription plan to highlight: the middle monthly plan (upper
 * middle for an even count), else the middle annual plan. */
function recommendedPlanId(groups: Record<BillingType, Plan[]>): number | null {
  const list = groups.monthly.length ? groups.monthly : groups.annual;
  if (!list.length) return null;
  return list[Math.floor(list.length / 2)].id;
}

export default function PricingSection({
  data,
  loading,
  error,
  onRetry,
}: {
  data: PublicPlans | undefined;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState<BillingType | null>(null);

  const TAB_LABELS: Record<BillingType, string> = {
    monthly: t("billing.monthly"),
    annual: t("billing.annual"),
    credits: t("billing.creditPacks"),
  };

  if (!data) {
    if (error)
      return (
        <ErrorNotice
          message={t("forAgencies.pricing.loadError").replace("{error}", error)}
          onRetry={onRetry}
        />
      );
    return <PricingSkeleton />;
  }

  const groups: Record<BillingType, Plan[]> = { monthly: [], annual: [], credits: [] };
  for (const plan of data.plans) {
    if (plan.is_active && groups[plan.billing_type]) groups[plan.billing_type].push(plan);
  }
  const tabs = TAB_ORDER.filter((bt) => groups[bt].length > 0);

  if (!tabs.length) {
    return (
      <div className="rounded-2xl border border-border bg-surface">
        <EmptyState
          icon={Tag}
          title={t("forAgencies.pricing.updatingTitle")}
          description={t("forAgencies.pricing.updatingDescription")}
          action={
            <ButtonLink href="/signup" trailingIcon={ArrowRight}>
              {t("forAgencies.pricing.createAccount")}
            </ButtonLink>
          }
        />
      </div>
    );
  }

  // Derived, not synced: falls back to the first tab that has plans.
  const active = selected && groups[selected].length ? selected : tabs[0];
  const plans = groups[active];
  const recommended = recommendedPlanId(groups);

  return (
    <div>
      {error && (
        <div className="mb-6">
          <ErrorNotice message={error} onRetry={onRetry} />
        </div>
      )}

      {tabs.length > 1 && (
        <div className="mb-10 flex justify-center">
          <Tabs
            value={active}
            onChange={setSelected}
            options={tabs.map((bt) => ({ value: bt, label: TAB_LABELS[bt], count: groups[bt].length }))}
            className="shadow-sm"
          />
        </div>
      )}

      <div
        className={clsx(
          // phones: the plans sit in a swipeable row (one card is about a screen tall, three stacked is three screens)
          "-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4 [scrollbar-width:none] md:mx-auto md:grid md:snap-none md:gap-6 md:overflow-visible md:px-0 md:pb-0 [&::-webkit-scrollbar]:hidden",
          plans.length === 1 && "max-w-md",
          plans.length === 2 && "max-w-4xl md:grid-cols-2",
          plans.length >= 3 && "md:grid-cols-2 lg:grid-cols-3",
          loading && "opacity-70 transition-opacity"
        )}
      >
        {plans.map((plan, i) => (
          <Reveal key={plan.id} delay={i * 100} className="h-full w-[86%] max-w-sm shrink-0 snap-center md:w-auto md:max-w-none">
            <PlanCard plan={plan} recommended={plan.id === recommended} />
          </Reveal>
        ))}
      </div>

      <p className="mt-6 text-center text-xs text-muted">{t("forAgencies.pricing.approvalNote")}</p>

      <CreditExplainer data={data} />
    </div>
  );
}

function PlanCard({ plan, recommended }: { plan: Plan; recommended: boolean }) {
  const { t } = useLanguage();
  const billing = plan.billing_type;
  const CREDIT_PERIOD: Record<BillingType, string> = {
    monthly: t("forAgencies.pricing.everyMonth"),
    annual: t("forAgencies.pricing.perYear"),
    credits: t("forAgencies.pricing.oneTime"),
  };
  return (
    <div
      className={clsx(
        "relative flex h-full flex-col rounded-2xl border bg-surface p-6 transition sm:p-7",
        recommended
          ? "border-brand shadow-xl shadow-brand/10 ring-1 ring-brand"
          : "border-border shadow-sm hover:border-brand/30 hover:shadow-md"
      )}
    >
      {recommended && (
        <span className="absolute -top-3 left-6 inline-flex items-center gap-1 rounded-full bg-brand px-2.5 py-1 text-[11px] font-semibold text-brand-foreground shadow-sm">
          <Star className="h-3 w-3 fill-current" aria-hidden />
          {t("forAgencies.pricing.recommended")}
        </span>
      )}

      <div className="flex items-start justify-between gap-3">
        <h3 className="text-lg font-semibold tracking-tight">{plan.name}</h3>
        <Badge tone={billing === "credits" ? "info" : "brand"}>{BILLING_LABELS[billing] ?? billing}</Badge>
      </div>
      {plan.description && <p className="mt-1.5 text-sm leading-relaxed text-muted">{plan.description}</p>}

      <div className="mt-6 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-4xl font-bold tracking-tight tabular-nums">{formatMoney(plan.price_cents, plan.currency)}</span>
        <span className="text-sm font-medium text-muted">{planPriceSuffix(billing).trim()}</span>
      </div>
      <p className="mt-1 min-h-[1rem] text-xs text-muted tabular-nums">
        {billing === "annual"
          ? t("forAgencies.pricing.aboutPerMonthBilledYearly").replace(
              "{amount}",
              formatMoney(Math.round(plan.price_cents / 12), plan.currency)
            )
          : billing === "credits"
            ? t("forAgencies.pricing.payOnceNoSubscription")
            : t("forAgencies.pricing.billedMonthly")}
      </p>

      <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border">
        <div className="bg-background px-3.5 py-3">
          <dt className="text-[11px] font-medium text-muted">{t("forAgencies.pricing.includedCredits")}</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums">
            {formatNumber(plan.included_credits)}{" "}
            <span className="text-xs font-normal text-muted">{CREDIT_PERIOD[billing]}</span>
          </dd>
        </div>
        <div className="bg-background px-3.5 py-3">
          <dt className="text-[11px] font-medium text-muted">{t("forAgencies.pricing.costPerCredit")}</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums">{perCredit(plan)}</dd>
        </div>
      </dl>

      {plan.features.length > 0 && (
        <ul className="mt-6 flex-1 space-y-2.5 text-sm">
          {plan.features.map((feature) => (
            <li key={feature} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-success/12 text-success">
                <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
              </span>
              <span className="text-foreground/85">{feature}</span>
            </li>
          ))}
        </ul>
      )}

      <ButtonLink
        href="/signup"
        size="lg"
        variant={recommended ? "primary" : "secondary"}
        trailingIcon={ArrowRight}
        className="mt-7 w-full"
        aria-label={t("forAgencies.pricing.getStartedWith").replace("{plan}", plan.name)}
      >
        {t("forAgencies.pricing.getStarted")}
      </ButtonLink>
    </div>
  );
}

function PricingSkeleton() {
  const { t } = useLanguage();
  return (
    <div aria-busy="true" aria-label={t("forAgencies.pricing.loadingPlans")}>
      <div className="mb-10 flex justify-center">
        <Skeleton className="h-10 w-72 rounded-xl" />
      </div>
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-2xl border border-border bg-surface p-7">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="mt-3 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-2/3" />
            <Skeleton className="mt-7 h-9 w-32" />
            <Skeleton className="mt-6 h-16 w-full rounded-xl" />
            <div className="mt-6 space-y-3">
              {[0, 1, 2, 3].map((j) => (
                <Skeleton key={j} className="h-3 w-5/6" />
              ))}
            </div>
            <Skeleton className="mt-8 h-12 w-full rounded-xl" />
          </div>
        ))}
      </div>
    </div>
  );
}

function creditCost(t: (key: string) => string, n: number) {
  if (n === 0) return t("billing.free");
  const key = n === 1 ? "forAgencies.pricing.creditCountOne" : "forAgencies.pricing.creditCount";
  return t(key).replace("{n}", formatNumber(n));
}

function CreditExplainer({ data }: { data: PublicPlans }) {
  const { t } = useLanguage();
  const CREDIT_ACTIONS: {
    key: keyof PublicPlans["credit_costs"];
    label: string;
    hint: string;
    icon: typeof Sparkles;
  }[] = [
    { key: "trip_search", label: t("forAgencies.pricing.action.tripSearch"), hint: t("forAgencies.pricing.action.tripSearchHint"), icon: Sparkles },
    { key: "plan_download", label: t("forAgencies.pricing.action.planDownload"), hint: t("forAgencies.pricing.action.planDownloadHint"), icon: FileDown },
    { key: "flight_search", label: t("forAgencies.pricing.action.flightSearch"), hint: t("forAgencies.pricing.action.flightSearchHint"), icon: Plane },
    { key: "hotel_search", label: t("forAgencies.pricing.action.hotelSearch"), hint: t("forAgencies.pricing.action.hotelSearchHint"), icon: BedDouble },
  ];
  return (
    <div className="mt-14 grid gap-8 rounded-3xl border border-border bg-surface p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] lg:gap-12 lg:p-10">
      <div>
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/15 text-accent">
          <Coins className="h-5 w-5" aria-hidden />
        </span>
        <h3 className="mt-4 text-xl font-bold tracking-tight">{t("forAgencies.pricing.whatsACredit")}</h3>
        <p className="mt-2 text-sm leading-relaxed text-muted">{t("forAgencies.pricing.whatsACreditBody")}</p>
        {data.trial_credits > 0 && (
          <div className="mt-5 flex items-start gap-3 rounded-2xl border border-brand/20 bg-brand/5 p-4">
            <Gift className="mt-0.5 h-5 w-5 shrink-0 text-brand" aria-hidden />
            <p className="text-sm">
              <span className="font-semibold">
                <span className="tabular-nums">{formatNumber(data.trial_credits)}</span>{" "}
                {t("forAgencies.pricing.freeTrialCreditsSuffix")}
              </span>{" "}
              <span className="text-muted">{t("forAgencies.pricing.addedOnApproval")}</span>
            </p>
          </div>
        )}
      </div>

      <div>
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border">
          {CREDIT_ACTIONS.map(({ key, label, hint, icon: Icon }) => {
            const cost = data.credit_costs[key];
            return (
              <li key={key} className="flex items-center gap-3.5 bg-background/60 px-4 py-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                  <Icon className="h-4 w-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{label}</p>
                  <p className="text-xs text-muted">{hint}</p>
                </div>
                {cost === 0 ? (
                  <Badge tone="success">{t("billing.free")}</Badge>
                ) : (
                  <span className="shrink-0 text-sm font-semibold tabular-nums">{creditCost(t, cost)}</span>
                )}
              </li>
            );
          })}
          <li className="flex items-center gap-3.5 bg-background/60 px-4 py-3.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <MessageSquareText className="h-4 w-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{t("forAgencies.pricing.packageEnquiry")}</p>
              <p className="text-xs text-muted">{t("forAgencies.pricing.packageEnquiryHint")}</p>
            </div>
            <Badge tone="success">{t("billing.free")}</Badge>
          </li>
        </ul>
      </div>
    </div>
  );
}

export { creditCost };
