"use client";

import { useState } from "react";
import clsx from "clsx";
import { ArrowRight, BedDouble, Check, Coins, FileDown, Gift, MessageSquareText, Plane, Sparkles, Star, Tag } from "lucide-react";
import { Badge, EmptyState, ErrorNotice, Skeleton, Tabs } from "@/components/ui";
import type { BillingType, Plan, PublicPlans } from "@/lib/b2bApi";
import { BILLING_LABELS, formatMoney, formatNumber, planPriceSuffix } from "@/lib/format";
import ButtonLink from "./ButtonLink";
import Reveal from "./Reveal";

const TAB_ORDER: BillingType[] = ["monthly", "annual", "credits"];
const TAB_LABELS: Record<BillingType, string> = { monthly: "Monthly", annual: "Annual", credits: "Credit packs" };

const CREDIT_PERIOD: Record<BillingType, string> = {
  monthly: "every month",
  annual: "per year",
  credits: "one-time",
};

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
  const [selected, setSelected] = useState<BillingType | null>(null);

  if (!data) {
    if (error) return <ErrorNotice message={`We couldn't load our plans right now. ${error}`} onRetry={onRetry} />;
    return <PricingSkeleton />;
  }

  const groups: Record<BillingType, Plan[]> = { monthly: [], annual: [], credits: [] };
  for (const plan of data.plans) {
    if (plan.is_active && groups[plan.billing_type]) groups[plan.billing_type].push(plan);
  }
  const tabs = TAB_ORDER.filter((t) => groups[t].length > 0);

  if (!tabs.length) {
    return (
      <div className="rounded-2xl border border-border bg-surface">
        <EmptyState
          icon={Tag}
          title="Pricing is being updated"
          description="Our plans are being refreshed. Create your agency account now — you'll get trial credits on approval and can choose a plan from your dashboard."
          action={
            <ButtonLink href="/signup" trailingIcon={ArrowRight}>
              Create your agency account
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
            options={tabs.map((t) => ({ value: t, label: TAB_LABELS[t], count: groups[t].length }))}
            className="shadow-sm"
          />
        </div>
      )}

      <div
        className={clsx(
          "mx-auto grid gap-6",
          plans.length === 1 && "max-w-md",
          plans.length === 2 && "max-w-4xl md:grid-cols-2",
          plans.length >= 3 && "md:grid-cols-2 lg:grid-cols-3",
          loading && "opacity-70 transition-opacity"
        )}
      >
        {plans.map((plan, i) => (
          <Reveal key={plan.id} delay={i * 100} className="h-full">
            <PlanCard plan={plan} recommended={plan.id === recommended} />
          </Reveal>
        ))}
      </div>

      <p className="mt-6 text-center text-xs text-muted">
        After approval you choose a plan in your dashboard. We send an invoice, and your credits are added as soon as
        payment is confirmed.
      </p>

      <CreditExplainer data={data} />
    </div>
  );
}

function PlanCard({ plan, recommended }: { plan: Plan; recommended: boolean }) {
  const billing = plan.billing_type;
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
          Recommended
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
          ? `About ${formatMoney(Math.round(plan.price_cents / 12), plan.currency)}/month, billed yearly`
          : billing === "credits"
            ? "Pay once — no subscription"
            : "Billed monthly"}
      </p>

      <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border">
        <div className="bg-background px-3.5 py-3">
          <dt className="text-[11px] font-medium text-muted">Included credits</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums">
            {formatNumber(plan.included_credits)}{" "}
            <span className="text-xs font-normal text-muted">{CREDIT_PERIOD[billing]}</span>
          </dd>
        </div>
        <div className="bg-background px-3.5 py-3">
          <dt className="text-[11px] font-medium text-muted">Cost per credit</dt>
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
        aria-label={`Get started with ${plan.name}`}
      >
        Get started
      </ButtonLink>
    </div>
  );
}

function PricingSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading plans">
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

const CREDIT_ACTIONS: {
  key: keyof PublicPlans["credit_costs"];
  label: string;
  hint: string;
  icon: typeof Sparkles;
}[] = [
  { key: "trip_search", label: "AI trip search", hint: "A traveller asks the planner to build a trip", icon: Sparkles },
  { key: "plan_download", label: "Plan download", hint: "A traveller downloads their itinerary as a PDF", icon: FileDown },
  { key: "flight_search", label: "Flight search", hint: "A search in the Flights tab", icon: Plane },
  { key: "hotel_search", label: "Hotel search", hint: "A search in the Hotels tab", icon: BedDouble },
];

function creditCost(n: number) {
  return n === 0 ? "Free" : `${formatNumber(n)} ${n === 1 ? "credit" : "credits"}`;
}

function CreditExplainer({ data }: { data: PublicPlans }) {
  return (
    <div className="mt-14 grid gap-8 rounded-3xl border border-border bg-surface p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] lg:gap-12 lg:p-10">
      <div>
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/15 text-accent">
          <Coins className="h-5 w-5" aria-hidden />
        </span>
        <h3 className="mt-4 text-xl font-bold tracking-tight">What&apos;s a credit?</h3>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Credits measure how much travellers use your planner. They&apos;re only used when a traveller does something
          valuable — and they don&apos;t expire.
        </p>
        {data.trial_credits > 0 && (
          <div className="mt-5 flex items-start gap-3 rounded-2xl border border-brand/20 bg-brand/5 p-4">
            <Gift className="mt-0.5 h-5 w-5 shrink-0 text-brand" aria-hidden />
            <p className="text-sm">
              <span className="font-semibold">
                <span className="tabular-nums">{formatNumber(data.trial_credits)}</span> free trial credits
              </span>{" "}
              <span className="text-muted">are added to every new agency when it&apos;s approved.</span>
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
                  <Badge tone="success">Free</Badge>
                ) : (
                  <span className="shrink-0 text-sm font-semibold tabular-nums">{creditCost(cost)}</span>
                )}
              </li>
            );
          })}
          <li className="flex items-center gap-3.5 bg-background/60 px-4 py-3.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <MessageSquareText className="h-4 w-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Package enquiry</p>
              <p className="text-xs text-muted">A traveller asks about one of your packages</p>
            </div>
            <Badge tone="success">Free</Badge>
          </li>
        </ul>
      </div>
    </div>
  );
}

export { creditCost };
