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
        <CardHeader icon={Percent} title="Your rates" description="What travellers pay on top of the airline or hotel price on your bookings." />
        {error ? <ErrorNotice message={error} onRetry={reload} /> : <div className="space-y-3" aria-label="Loading platform fee"><Skeleton className="h-20 w-full" /><Skeleton className="h-12 w-full" /></div>}
      </Card>
    );
  }

  const money = (minor: number) => formatMoney(minor, EXAMPLE_CURRENCY);
  const flightFee = exampleFee(EXAMPLE_SUPPLIER_MINOR, data.current.flight.platform_fee_bps);
  const flightMarkup = exampleFee(EXAMPLE_SUPPLIER_MINOR, data.current.flight.agency_markup_bps);

  return (
    <Card>
      <CardHeader
        icon={Percent}
        title="Your rates"
        description="Set by Plan To Travel. You can see these rates but not change them."
        action={<Badge tone="neutral"><Lock className="h-3 w-3" aria-hidden /> Read-only</Badge>}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {(["flight", "hotel"] as const).map((product) => {
          const r = data.current[product];
          return (
            <div key={product} className="rounded-2xl border border-border bg-surface p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{PRODUCT_LABEL[product]}</p>
              <dl className="mt-2 space-y-1 text-sm">
                {!data.is_main_site && (
                  <div className="flex justify-between"><dt className="text-muted">Your markup (your earning)</dt><dd className="font-semibold tabular-nums">{formatBps(r.agency_markup_bps)}</dd></div>
                )}
                <div className="flex justify-between"><dt className="text-muted">{data.is_main_site ? "Main-website fee (Plan To Travel)" : "Platform fee (Plan To Travel)"}</dt><dd className="font-semibold tabular-nums">{formatBps(r.platform_fee_bps)}</dd></div>
              </dl>
              <p className="mt-2 text-[11px] text-muted">Calculated on {BASE_LABEL[r.fee_base] ?? r.fee_base}.</p>
            </div>
          );
        })}
      </div>
      {data.is_main_site ? (
        <p className="mt-4 rounded-xl bg-foreground/4 p-3 text-xs leading-relaxed text-muted">
          Example: on a {money(EXAMPLE_SUPPLIER_MINOR)} flight booked on the main website, the traveller pays the airline price plus the main-website fee ({money(flightFee)}).
          There is no agency markup on the main website. The fee is not refunded if the booking is cancelled.
        </p>
      ) : (
      <p className="mt-4 rounded-xl bg-foreground/4 p-3 text-xs leading-relaxed text-muted">
        Example: on a {money(EXAMPLE_SUPPLIER_MINOR)} flight booking, your traveller pays the airline price plus your markup ({money(flightMarkup)}) plus Plan To Travel&apos;s platform fee
        ({money(flightFee)}). Your markup is your earning and is refunded in proportion if the airline refunds; the platform fee is never refunded. Bookings already made keep the
        rates they were quoted at. To discuss your rates, contact Plan To Travel.
      </p>
      )}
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
