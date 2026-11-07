"use client";

import Link from "next/link";
import { Percent } from "lucide-react";
import { Badge, Card, CardHeader, ErrorNotice, Skeleton } from "@/components/ui";
import { PRODUCT_LABEL } from "@/components/commissions/commissionUtils";
import { financeApi, formatBps } from "@/lib/financeApi";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

/** Super Admin: the platform fee this agency owes Plan To Travel. Rates are changed on the Platform fees page (append-only, audited);
 * this card shows what applies now, where it comes from, who set it, and what the agency owes. */
export default function PlatformFeeCard({ agencyId, isPlatformOwned }: { agencyId: number; isPlatformOwned: boolean }) {
  const { data, error, reload } = useApi(() => financeApi.agencyFeeConfig(agencyId), [agencyId]);

  if (isPlatformOwned) {
    return (
      <Card>
        <CardHeader icon={Percent} title="Platform fee" description="This is Plan To Travel's own agency." />
        <p className="text-sm text-muted">Direct bookings on the main website carry the direct-booking markup, set on the Platform fees page. No agency fee applies.</p>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader icon={Percent} title="Platform fee configuration" description="What this agency owes Plan To Travel on its bookings." />
      {error ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {(["flight", "hotel"] as const).map((product) => {
              const c = data.current[product];
              return (
                <div key={product} className="rounded-2xl border border-border bg-surface p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">{PRODUCT_LABEL[product]}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{formatBps(c.rate_bps)}</p>
                  <div className="mt-1"><Badge tone={c.uses_default ? "neutral" : "brand"}>{c.uses_default ? "Default rate" : "Custom rate"}</Badge></div>
                  <p className="mt-2 text-[11px] text-muted">
                    Effective {c.effective_from ? formatDateTime(c.effective_from) : "—"}
                    {c.set_by ? ` · set by ${c.set_by}` : ""}
                    {c.updated_at ? ` · updated ${formatDateTime(c.updated_at)}` : ""}
                  </p>
                </div>
              );
            })}
          </div>
          {data.position.length > 0 && (
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              {data.position.map((p) => (
                <div key={p.currency} className="rounded-xl bg-foreground/4 p-3">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Owed in {p.currency}</dt>
                  <dd className="font-semibold tabular-nums">{formatMoney(p.outstanding_minor, p.currency)}</dd>
                  <p className="text-[11px] text-muted">Charged {formatMoney(p.accrued_minor, p.currency)}, reversed {formatMoney(p.reversed_minor, p.currency)}, paid {formatMoney(p.paid_minor, p.currency)}</p>
                </div>
              ))}
            </dl>
          )}
          <p className="text-xs text-muted">
            A rate is never edited: a change is a new rate with its own start time, and existing bookings keep the rate they were quoted at.{" "}
            <Link href="/admin/commissions" className="font-semibold text-brand hover:underline">Change this agency&apos;s rate</Link>
          </p>
        </div>
      )}
    </Card>
  );
}
