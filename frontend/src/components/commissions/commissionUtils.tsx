import { Badge } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { formatBps, type AgencyCommissionView, type PolicyState } from "@/lib/financeApi";

export { formatBps };

/** A booking's price build-up for a worked example, in minor units. Both commissions are a share of the commission base (here the
 * supplier price), not compounded, rounded half-up like the server. Tax and payment fee are not part of it. */
export function exampleBreakdown(supplierMinor: number, agencyBps: number, platformBps: number) {
  const share = (bps: number) => Math.round((supplierMinor * bps) / 10_000);
  const agency = share(agencyBps);
  const platform = share(platformBps);
  return { supplier: supplierMinor, agency, platform, total: supplierMinor + agency + platform };
}

export const PRODUCT_LABEL: Record<string, string> = { flight: "Flights", hotel: "Hotels", all: "Flights and hotels" };
export const BASE_LABEL: Record<string, string> = {
  supplier_total: "the supplier's quoted total",
  supplier_base_excl_tax: "the base fare, without the supplier's own taxes",
};

const STATE_TONE: Record<PolicyState, "success" | "info" | "neutral" | "warning"> = { in_force: "success", scheduled: "info", ended: "neutral", cancelled: "warning" };
const STATE_LABEL: Record<PolicyState, string> = { in_force: "In force", scheduled: "Scheduled", ended: "Ended", cancelled: "Cancelled" };

export function PolicyStateBadge({ state }: { state: PolicyState }) {
  return <Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>;
}

/** The policy history an agency may see: rates and dates only (no internal notes). */
export function PolicyHistoryList({ rows }: { rows: AgencyCommissionView["history"] }) {
  if (rows.length === 0) return <p className="text-sm text-muted">No policy history yet.</p>;
  return (
    <ul className="divide-y divide-border/70 rounded-2xl border border-border">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
          <PolicyStateBadge state={r.state} />
          <span className="font-semibold">{PRODUCT_LABEL[r.product] ?? r.product}</span>
          <span className="tabular-nums">
            {formatBps(r.agency_bps)} agency + {formatBps(r.platform_bps)} platform = {formatBps(r.combined_bps)}
          </span>
          {r.is_exemption && <Badge tone="brand">Special rate</Badge>}
          <span className="text-xs text-muted sm:ms-auto">
            From {formatDateTime(r.effective_from)}
            {r.effective_to ? ` to ${formatDateTime(r.effective_to)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}
