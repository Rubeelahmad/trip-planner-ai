"use client";

import { useState } from "react";
import { Download, Wallet } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorNotice, Notice, PageHeader, Skeleton, Table, TD, TH, THead, TR, Tabs, type BadgeTone } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import AgencyCommissionCard from "@/components/commissions/AgencyCommissionCard";
import { Pagination } from "@/components/agency/insights/shared";
import { authRequest } from "@/lib/b2bApi";
import { financeApi, formatBps, type EarningStatus, type EarningsSummary } from "@/lib/financeApi";
import { formatDate, formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const PAGE = 15;

const STATUS: Record<EarningStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pending", tone: "neutral" },
  payable: { label: "Payable", tone: "info" },
  in_settlement: { label: "In a settlement", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
};

const DEFINITIONS: { key: keyof EarningsSummary; label: string; help: string }[] = [
  { key: "accrued_minor", label: "Calculated", help: "What the commission policy says your bookings earned. Not money yet." },
  { key: "pending_minor", label: "Pending", help: "Earned, but not payable yet: the airline or hotel is not confirmed, a refund or dispute is open, or the hotel stay is not over." },
  { key: "payable_minor", label: "Payable", help: "Earned and eligible, waiting to be paid to you by Plan To Travel." },
  { key: "in_settlement_minor", label: "In a settlement", help: "Included in a payout that is being prepared. Not paid until it shows a payment reference." },
  { key: "paid_minor", label: "Paid", help: "Included in a payout that Plan To Travel has marked paid, with a payment reference." },
  { key: "reversed_minor", label: "Reversed", help: "Taken back because a booking was refunded, in the refunded proportion." },
  { key: "balance_minor", label: "Net balance", help: "Calculated less reversed less paid. A negative figure means money is owed back to Plan To Travel." },
];

function SummaryCard({ s }: { s: EarningsSummary }) {
  return (
    <Card>
      <CardHeader icon={Wallet} title={`Earnings in ${s.currency}`} description="Ledger figures, not a bank balance." />
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {DEFINITIONS.map((d) => (
          <div key={d.key}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{d.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatMoney(Number(s[d.key]), s.currency)}</dd>
            <p className="text-[11px] leading-snug text-muted">{d.help}</p>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export default function AgencyEarningsPage() {
  const overview = useApi(() => financeApi.agencyEarnings(), []);
  const [status, setStatus] = useState<EarningStatus | "all">("all");
  const [offset, setOffset] = useState(0);
  const entries = useApi(() => financeApi.agencyEntries({ status: status === "all" ? "" : status, limit: PAGE, offset }), [status, offset]);
  const settlements = useApi(() => financeApi.agencySettlements(), []);
  const [downloading, setDownloading] = useState(false);

  async function download(settlementId?: number) {
    setDownloading(true);
    try {
      const res = await authRequest(financeApi.agencyStatementPath(settlementId));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `commission-statement${settlementId ? `-${settlementId}` : ""}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not download the statement.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Earnings"
        description="What your bookings earn you, and when it is paid. Everything here is read-only."
        actions={<Button variant="secondary" icon={Download} loading={downloading} onClick={() => void download()}>Statement (CSV)</Button>}
      />
      <Notice tone="info" icon={Wallet} title="Calculated is not the same as paid">
        An earning is calculated when a booking is paid, becomes payable once the airline or hotel side is confirmed (hotels: after the stay), and counts as paid only when Plan To Travel records the payment with a reference.
      </Notice>

      <AgencyCommissionCard />

      {overview.error ? (
        <ErrorNotice message={overview.error} onRetry={overview.reload} />
      ) : !overview.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          {overview.data.booking_value.length > 0 && (
            <Card>
              <CardHeader title="Booking value collected" description="What your customers paid on bookings that were completed." />
              <div className="flex flex-wrap gap-6">
                {overview.data.booking_value.map((b) => (
                  <div key={b.currency}>
                    <p className="text-2xl font-semibold tabular-nums">{formatMoney(Number(b.paid_minor), b.currency)}</p>
                    <p className="text-xs text-muted">{b.bookings} booking{b.bookings === 1 ? "" : "s"}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}
          {overview.data.summary.length === 0 ? (
            <Card><EmptyState icon={Wallet} title="No earnings yet" description="Earnings appear here once a customer pays for a booking." /></Card>
          ) : (
            overview.data.summary.map((s) => <SummaryCard key={s.currency} s={s} />)
          )}
        </>
      )}

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
          <h2 className="text-sm font-semibold">Earnings by booking</h2>
          <Tabs<EarningStatus | "all">
            value={status}
            onChange={(v) => { setStatus(v); setOffset(0); }}
            options={[{ value: "all", label: "All" }, { value: "pending", label: "Pending" }, { value: "payable", label: "Payable" }, { value: "in_settlement", label: "In a settlement" }, { value: "paid", label: "Paid" }]}
          />
        </div>
        {entries.error ? (
          <div className="p-4"><ErrorNotice message={entries.error} onRetry={entries.reload} /></div>
        ) : !entries.data ? (
          <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : entries.data.items.length === 0 ? (
          <EmptyState icon={Wallet} title="Nothing here" description="No earnings match this filter." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <THead><TH>Booking</TH><TH>Customer</TH><TH>Type</TH><TH>Rate</TH><TH>Amount</TH><TH>Status</TH><TH>Date</TH><TH>Payment ref.</TH></THead>
                <tbody>
                  {entries.data.items.map((e) => (
                    <TR key={e.id}>
                      <TD className="font-mono text-xs">{e.public_ref}</TD>
                      <TD>{e.customer ?? "—"}</TD>
                      <TD>{e.entry_type === "accrual" ? "Earned" : "Reversed (refund)"}</TD>
                      <TD className="tabular-nums">{e.rate_bps != null ? formatBps(e.rate_bps) : "—"}</TD>
                      <TD className="font-semibold tabular-nums">{formatMoney(Number(e.amount_minor), e.currency)}</TD>
                      <TD><Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge></TD>
                      <TD className="whitespace-nowrap text-xs">{formatDate(e.created_at)}</TD>
                      <TD className="font-mono text-xs">{e.settlement_reference ?? "—"}</TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </div>
            <div className="p-4"><Pagination offset={offset} limit={PAGE} total={entries.data.total} onChange={setOffset} busy={entries.loading} noun="earnings" /></div>
          </>
        )}
      </Card>

      <Card className="p-0">
        <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">Settlements</h2><p className="text-xs text-muted">Payouts of your earnings. A draft is being prepared and is not paid.</p></div>
        {settlements.error ? (
          <div className="p-4"><ErrorNotice message={settlements.error} onRetry={settlements.reload} /></div>
        ) : !settlements.data ? (
          <div className="p-4"><Skeleton className="h-10 w-full" /></div>
        ) : settlements.data.settlements.length === 0 ? (
          <EmptyState icon={Wallet} title="No settlements yet" description="When Plan To Travel pays out your earnings, each payout is listed here with its payment reference." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>#</TH><TH>Amount</TH><TH>Status</TH><TH>Payment reference</TH><TH>Created</TH><TH>Paid on</TH><TH /></THead>
              <tbody>
                {settlements.data.settlements.map((s) => (
                  <TR key={s.id}>
                    <TD className="tabular-nums">{s.id}</TD>
                    <TD className="font-semibold tabular-nums">{formatMoney(s.total_minor, s.currency)}</TD>
                    <TD><Badge tone={s.status === "paid" ? "success" : s.status === "draft" ? "warning" : "neutral"}>{s.status === "draft" ? "Being prepared" : s.status === "paid" ? "Paid" : "Cancelled"}</Badge></TD>
                    <TD className="font-mono text-xs">{s.reference ?? "—"}</TD>
                    <TD className="text-xs">{formatDate(s.created_at)}</TD>
                    <TD className="text-xs">{s.paid_at ? formatDate(s.paid_at) : "—"}</TD>
                    <TD><Button size="sm" variant="ghost" icon={Download} onClick={() => void download(s.id)} disabled={downloading}>Statement</Button></TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </div>
  );
}
