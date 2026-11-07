"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, ExternalLink } from "lucide-react";
import { Button, Card, CardHeader } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, beginActingSession, type PlatformOverview } from "@/lib/b2bApi";
import { formatMoney, formatNumber } from "@/lib/format";

/** Opens the platform's own agency dashboard in this tab, as an explicit acting session. */
export function useOpenMainAgencyDashboard() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      beginActingSession(await adminApi.startMainAgencySession());
      router.push("/agency");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not open the main agency dashboard.");
      setBusy(false);
    }
  };
  return { open, busy };
}

const ROWS: { key: keyof PlatformOverview["current"]; label: string }[] = [
  { key: "sessions", label: "Sessions" },
  { key: "trip_searches", label: "AI trip requests" },
  { key: "flight_searches", label: "Flight searches" },
  { key: "hotel_searches", label: "Hotel searches" },
  { key: "new_leads", label: "New leads" },
  { key: "plans_downloaded", label: "Plans downloaded" },
];

/** Plan To Travel's own website next to everyone else: main-agency figures, the independent agencies'
 * (platform total minus the main agency, so nothing is counted twice) and a way into its dashboard. */
export function MainAgencyCard({ block, days }: { block: NonNullable<PlatformOverview["main_agency"]>; days: number }) {
  const { open, busy } = useOpenMainAgencyDashboard();
  const mine = block.overview.current;
  return (
    <Card>
      <CardHeader
        icon={Building2}
        title={`${block.agency.name} · main website`}
        description={`Last ${days} days: the platform's own site, set against the independent agencies`}
        action={
          <Button size="sm" icon={ExternalLink} loading={busy} onClick={open}>
            Open dashboard
          </Button>
        }
      />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="py-1.5 font-semibold">Metric</th>
              <th className="py-1.5 text-right font-semibold">Main website</th>
              <th className="py-1.5 text-right font-semibold">Independent agencies</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ROWS.map((r) => (
              <tr key={r.key}>
                <td className="py-1.5">{r.label}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums">{formatNumber(mine[r.key] ?? 0)}</td>
                <td className="py-1.5 text-right tabular-nums text-muted">{formatNumber(block.independent_current[r.key] ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 rounded-xl bg-background px-3 py-2 text-xs">
        <p className="font-semibold">Booking revenue on the main website</p>
        {block.bookings.by_currency.length === 0 ? (
          <p className="mt-0.5 text-muted">No bookings yet. Every direct booking&apos;s markup is your revenue; no credits are used on this site.</p>
        ) : (
          <ul className="mt-1 space-y-0.5">
            {block.bookings.by_currency.map((b) => (
              <li key={b.currency} className="flex justify-between gap-3 tabular-nums">
                <span className="text-muted">{b.booking_count} booking{b.booking_count === 1 ? "" : "s"} · {formatMoney(b.total_value_cents, b.currency)} sold</span>
                <span className="font-semibold">{formatMoney(b.ledger_agency_markup_cents, b.currency)} revenue</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="mt-2 text-[11px] text-muted">Platform total = main website + independent agencies. Visitors and leads are counted once.</p>
    </Card>
  );
}
