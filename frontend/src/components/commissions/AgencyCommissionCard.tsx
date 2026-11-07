"use client";

import { useState } from "react";
import clsx from "clsx";
import { ChevronDown, Lock, Percent } from "lucide-react";
import { Badge, Card, CardHeader, ErrorNotice, Skeleton } from "@/components/ui";
import { BASE_LABEL, PRODUCT_LABEL, PolicyHistoryList, exampleFee, formatBps } from "@/components/commissions/commissionUtils";
import { financeApi } from "@/lib/financeApi";
import { formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const EXAMPLE_SUPPLIER_MINOR = 100_000; // 1,000.00
const EXAMPLE_CURRENCY = "EUR";

/**
 * The platform fee Plan To Travel charges this agency on its bookings, READ-ONLY. An agency cannot choose, edit or override it: the
 * Super Admin sets it, the server enforces it, and every booking keeps the rate it was quoted at. The agency's own customer price and
 * margin are the agency's business and are not Plan To Travel's revenue.
 */
export default function AgencyCommissionCard() {
  const { data, error, reload } = useApi(() => financeApi.agencyCommissions(), []);
  const [historyOpen, setHistoryOpen] = useState(false);

  if (!data) {
    return (
      <Card>
        <CardHeader icon={Percent} title="Your platform fee" description="What Plan To Travel charges on the bookings you make." />
        {error ? <ErrorNotice message={error} onRetry={reload} /> : <div className="space-y-3" aria-label="Loading platform fee"><Skeleton className="h-20 w-full" /><Skeleton className="h-12 w-full" /></div>}
      </Card>
    );
  }

  const money = (minor: number) => formatMoney(minor, EXAMPLE_CURRENCY);
  const flightFee = exampleFee(EXAMPLE_SUPPLIER_MINOR, data.current.flight.platform_fee_bps);

  return (
    <Card>
      <CardHeader
        icon={Percent}
        title="Your platform fee"
        description="Set by Plan To Travel. You can see these rates but not change them."
        action={<Badge tone="neutral"><Lock className="h-3 w-3" aria-hidden /> Read-only</Badge>}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {(["flight", "hotel"] as const).map((product) => {
          const r = data.current[product];
          return (
            <div key={product} className="rounded-2xl border border-border bg-surface p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{PRODUCT_LABEL[product]}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatBps(r.platform_fee_bps)}</p>
              <p className="text-xs text-muted">platform fee on the booking value</p>
              <p className="mt-2 text-[11px] text-muted">Calculated on {BASE_LABEL[r.fee_base] ?? r.fee_base}.</p>
            </div>
          );
        })}
      </div>
      <p className="mt-4 rounded-xl bg-foreground/4 p-3 text-xs leading-relaxed text-muted">
        Example: on a {money(EXAMPLE_SUPPLIER_MINOR)} flight booking, the platform fee is <strong className="text-foreground">{money(flightFee)}</strong>. It is owed by your agency to
        Plan To Travel and is not added to your customer&apos;s price. What you charge your customer, and any margin you keep, is yours. Bookings already made keep the rate they were
        quoted at. To discuss your rates, contact Plan To Travel.
      </p>
      <button
        type="button"
        onClick={() => setHistoryOpen((o) => !o)}
        aria-expanded={historyOpen}
        className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline"
      >
        <ChevronDown className={clsx("h-4 w-4 transition-transform", historyOpen && "rotate-180")} aria-hidden />
        Fee history
      </button>
      {historyOpen && <div className="mt-3"><PolicyHistoryList rows={data.history} /></div>}
    </Card>
  );
}
