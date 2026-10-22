"use client";

import { useState } from "react";
import clsx from "clsx";
import { ChevronDown, Lock, Percent } from "lucide-react";
import { Badge, Card, CardHeader, ErrorNotice, Skeleton } from "@/components/ui";
import { BASE_LABEL, PRODUCT_LABEL, PolicyHistoryList, exampleBreakdown, formatBps } from "@/components/commissions/commissionUtils";
import { financeApi } from "@/lib/financeApi";
import { formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const EXAMPLE_SUPPLIER_MINOR = 100_000; // 1,000.00
const EXAMPLE_CURRENCY = "USD";

/**
 * The rates Plan To Travel applies to this agency's bookings, READ-ONLY. An agency cannot choose, edit or override a commission:
 * the Super Admin's commission policy decides, the server enforces it, and every booking keeps the rates it was quoted at.
 */
export default function AgencyCommissionCard() {
  const { data, error, reload } = useApi(() => financeApi.agencyCommissions(), []);
  const [historyOpen, setHistoryOpen] = useState(false);

  if (!data) {
    return (
      <Card>
        <CardHeader icon={Percent} title="Your commission" description="The markup added to the supplier price on your bookings." />
        {error ? <ErrorNotice message={error} onRetry={reload} /> : <div className="space-y-3" aria-label="Loading commission rates"><Skeleton className="h-20 w-full" /><Skeleton className="h-12 w-full" /></div>}
      </Card>
    );
  }

  const flight = data.current.flight;
  const ex = exampleBreakdown(EXAMPLE_SUPPLIER_MINOR, flight.agency_bps, flight.platform_bps);
  const money = (minor: number) => formatMoney(minor, EXAMPLE_CURRENCY);

  return (
    <Card>
      <CardHeader
        icon={Percent}
        title="Your commission"
        description="Set by Plan To Travel. You can see these rates but not change them."
        action={<Badge tone="neutral"><Lock className="h-3 w-3" aria-hidden /> Read-only</Badge>}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {(["flight", "hotel"] as const).map((product) => {
          const r = data.current[product];
          return (
            <div key={product} className="rounded-2xl border border-border bg-surface p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{PRODUCT_LABEL[product]}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatBps(r.combined_bps)}</p>
              <p className="text-xs text-muted">combined markup on the supplier price</p>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between"><dt className="text-muted">Your agency commission</dt><dd className="font-semibold tabular-nums">{formatBps(r.agency_bps)}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Platform commission</dt><dd className="font-semibold tabular-nums">{formatBps(r.platform_bps)}</dd></div>
              </dl>
              <p className="mt-2 text-[11px] text-muted">Calculated on {BASE_LABEL[r.commission_base] ?? r.commission_base}.</p>
            </div>
          );
        })}
      </div>
      <p className="mt-4 rounded-xl bg-foreground/4 p-3 text-xs leading-relaxed text-muted">
        Example: on a {money(EXAMPLE_SUPPLIER_MINOR)} flight, your commission is {money(ex.agency)} and the platform&apos;s is {money(ex.platform)}, so the customer pays{" "}
        <strong className="text-foreground">{money(ex.total)}</strong> (taxes and fees, if any, are extra). The two rates are two parts of one markup, not two separate markups.
        Bookings already made keep the rates they were quoted at. To discuss your rates, contact Plan To Travel.
      </p>
      <button
        type="button"
        onClick={() => setHistoryOpen((o) => !o)}
        aria-expanded={historyOpen}
        className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline"
      >
        <ChevronDown className={clsx("h-4 w-4 transition-transform", historyOpen && "rotate-180")} aria-hidden />
        Rate history
      </button>
      {historyOpen && <div className="mt-3"><PolicyHistoryList rows={data.history} /></div>}
    </Card>
  );
}
