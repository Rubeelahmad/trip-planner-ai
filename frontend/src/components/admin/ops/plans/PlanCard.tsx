"use client";

import type { ReactNode } from "react";
import clsx from "clsx";
import { Check, Coins, EyeOff } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui";
import type { BillingType } from "@/lib/b2bApi";
import { BILLING_LABELS, formatMoney, formatNumber, planPriceSuffix } from "@/lib/format";
import { formatPerCredit } from "@/components/admin/ops/utils";

export interface PlanCardData {
  name: string;
  billing_type: BillingType;
  price_cents: number;
  currency: string;
  included_credits: number;
  description: string;
  features: string[];
  is_active: boolean;
}

export const BILLING_TONES: Record<BillingType, BadgeTone> = {
  monthly: "brand",
  annual: "success",
  credits: "info",
};

function creditsCaption(billing: BillingType) {
  return billing === "monthly" ? "credits / month" : billing === "annual" ? "credits / year" : "credits, one-time";
}

/**
 * A plan rendered like a public pricing-table column. Used for the admin
 * plan grid (with `footer` controls) and the live preview in the plan form.
 */
export default function PlanCard({
  plan,
  footer,
  topRight,
  className,
}: {
  plan: PlanCardData;
  footer?: ReactNode;
  topRight?: ReactNode;
  className?: string;
}) {
  // Falls back while a currency code is only half typed in the live preview.
  const currency = /^[A-Z]{3}$/.test(plan.currency) ? plan.currency : "USD";
  const perCredit = formatPerCredit(plan.price_cents, plan.included_credits, currency);
  const features = plan.features.filter((f) => f.trim());

  return (
    <div
      className={clsx(
        "relative flex h-full flex-col rounded-2xl border bg-surface p-5 shadow-[0_1px_2px_rgba(20,10,20,0.04)] transition",
        plan.is_active ? "border-border" : "border-dashed border-foreground/20",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={BILLING_TONES[plan.billing_type]}>{BILLING_LABELS[plan.billing_type]}</Badge>
          {!plan.is_active && (
            <Badge tone="warning">
              <EyeOff className="h-3 w-3" aria-hidden />
              Hidden from agencies
            </Badge>
          )}
        </div>
        {topRight}
      </div>

      <div className={clsx("flex flex-1 flex-col", !plan.is_active && "opacity-60")}>
        <h3 className="mt-4 text-lg font-bold tracking-tight">{plan.name || "Untitled plan"}</h3>
        {plan.description ? (
          <p className="mt-1 text-sm leading-relaxed text-muted">{plan.description}</p>
        ) : (
          <p className="mt-1 text-sm italic text-muted/70">No description</p>
        )}

        <div className="mt-5 flex flex-wrap items-baseline gap-x-1">
          <span className="text-3xl font-extrabold tracking-tight tabular-nums">
            {plan.price_cents === 0 ? "Free" : formatMoney(plan.price_cents, currency)}
          </span>
          {plan.price_cents > 0 && (
            <span className="text-sm font-medium text-muted">{planPriceSuffix(plan.billing_type)}</span>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-linear-to-br from-brand/8 to-accent/6 px-3 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-sm">
            <Coins className="h-4 w-4 text-brand" aria-hidden />
            <strong className="tabular-nums">{formatNumber(plan.included_credits)}</strong>
            <span className="text-foreground/75">{creditsCaption(plan.billing_type)}</span>
          </span>
          <span className="text-xs font-semibold text-muted tabular-nums">
            {perCredit ? (plan.price_cents === 0 ? "Free credits" : `${perCredit} per credit`) : "No credits included"}
          </span>
        </div>

        {features.length > 0 && (
          <ul className="mt-5 space-y-2.5 text-sm">
            {features.map((f, i) => (
              <li key={`${i}-${f}`} className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success/12 text-success">
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
                </span>
                <span className="text-foreground/85">{f}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {footer && <div className="mt-6 border-t border-border pt-4">{footer}</div>}
    </div>
  );
}
