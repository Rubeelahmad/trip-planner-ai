"use client";

import { useState } from "react";
import { Download, Wallet } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorNotice, Notice, PageHeader, Skeleton, Table, TD, TH, THead, TR } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import AgencyCommissionCard from "@/components/commissions/AgencyCommissionCard";
import { Pagination } from "@/components/agency/insights/shared";
import { authRequest } from "@/lib/b2bApi";
import { financeApi, formatBps, type FeePeriod, type FeePosition } from "@/lib/financeApi";
import { formatDate, formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import { useDashboard } from "@/components/dashboard/DashboardShell";

const PAGE = 15;

function PositionCard({ p }: { p: FeePosition }) {
  const items: { label: string; help: string; minor: number }[] = [
    { label: "Platform fees charged", help: "What Plan To Travel's fee comes to on your bookings. Not a payment request until it is invoiced.", minor: p.accrued_minor },
    { label: "Reversed", help: "Taken back because a booking was refunded or not confirmed by the supplier.", minor: p.reversed_minor },
    { label: "Paid to Plan To Travel", help: "Payments Plan To Travel has recorded as received from you.", minor: p.paid_minor },
    { label: "Outstanding", help: "Charged, less reversed, less paid.", minor: p.outstanding_minor },
  ];
  return (
    <Card>
      <CardHeader icon={Wallet} title={`Platform fees in ${p.currency}`} description="Ledger figures, not a bank balance." />
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((d) => (
          <div key={d.label}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{d.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatMoney(d.minor, p.currency)}</dd>
            <p className="text-[11px] leading-snug text-muted">{d.help}</p>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function PeriodTable({ title, rows, yearly }: { title: string; rows: FeePeriod[]; yearly?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <Card className="p-0">
      <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">{title}</h2></div>
      <div className="overflow-x-auto">
        <Table>
          <THead><TH>{yearly ? "Year" : "Month"}</TH><TH>Charged</TH><TH>Reversed</TH><TH>Net</TH></THead>
          <tbody>
            {rows.map((r) => (
              <TR key={`${r.period}-${r.currency}`}>
                <TD className="whitespace-nowrap">{new Date(r.period).toLocaleDateString(undefined, yearly ? { year: "numeric" } : { year: "numeric", month: "long" })}</TD>
                <TD className="tabular-nums">{formatMoney(r.accrued_minor, r.currency)}</TD>
                <TD className="tabular-nums">{formatMoney(r.reversed_minor, r.currency)}</TD>
                <TD className="font-semibold tabular-nums">{formatMoney(r.net_minor, r.currency)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  );
}

/** The agency's own earning (its markup): earned, payable, paid and reversed, per currency, from the earnings ledger. Ledger figures, not a bank balance. */
function MarkupEarnings() {
  const earnings = useApi(() => financeApi.agencyEarnings(), []);
  const settlements = useApi(() => financeApi.agencySettlements(), []);
  if (earnings.error) return <ErrorNotice message={earnings.error} onRetry={earnings.reload} />;
  if (!earnings.data) return <Skeleton className="h-32 w-full" />;
  if (earnings.data.summary.length === 0) return null;
  return (
    <>
      {earnings.data.summary.map((e) => (
        <Card key={e.currency}>
          <CardHeader icon={Wallet} title={`Your earnings in ${e.currency}`} description="Your markup on paid bookings. Ledger figures, not a bank balance." />
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            {([["Earned", e.accrued_minor], ["Payable now", e.payable_minor], ["Paid to you", e.paid_minor], ["Reversed by refunds", e.reversed_minor]] as const).map(([label, minor]) => (
              <div key={label}><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="text-lg font-semibold tabular-nums">{formatMoney(Number(minor), e.currency)}</dd></div>
            ))}
          </dl>
        </Card>
      ))}
      {settlements.data && settlements.data.settlements.length > 0 && (
        <Card className="p-0">
          <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">Payouts to you</h2></div>
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>#</TH><TH>Amount</TH><TH>Status</TH><TH>Payment reference</TH><TH>Paid on</TH></THead>
              <tbody>
                {settlements.data.settlements.map((x) => (
                  <TR key={x.id}>
                    <TD className="tabular-nums">{x.id}</TD>
                    <TD className="font-semibold tabular-nums">{formatMoney(x.total_minor, x.currency)}</TD>
                    <TD><Badge tone={x.status === "paid" ? "success" : x.status === "draft" ? "warning" : "neutral"}>{x.status === "draft" ? "Being prepared" : x.status === "paid" ? "Paid" : "Cancelled"}</Badge></TD>
                    <TD className="font-mono text-xs">{x.reference ?? "—"}</TD>
                    <TD className="text-xs">{x.paid_at ? formatDate(x.paid_at) : "—"}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
    </>
  );
}

export default function AgencyPlatformFeesPage() {
  const { agency } = useDashboard();
  const overview = useApi(() => financeApi.agencyPlatformFees(), []);
  const [offset, setOffset] = useState(0);
  const entries = useApi(() => financeApi.agencyFeeEntries({ limit: PAGE, offset }), [offset]);
  const [downloading, setDownloading] = useState(false);

  async function download() {
    setDownloading(true);
    try {
      const res = await authRequest(financeApi.agencyFeeStatementPath());
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "platform-fee-statement.csv";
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
        title="Earnings, Fees & Charges"
        description="Your rates, your markup earnings and payouts, and the platform fee on each booking. Everything here is read-only."
        actions={<Button variant="secondary" icon={Download} loading={downloading} onClick={() => void download()}>Statement (CSV)</Button>}
      />
      {agency?.is_platform_owned ? (
        <Notice tone="info" icon={Wallet} title="The main website: platform fee only">
          Travellers on the main website pay the airline or hotel price plus the main-website fee, and nothing else. There is no agency markup here, so there are no markup earnings or payouts.
          If a booking is cancelled, the fee is not refunded.
        </Notice>
      ) : (
      <Notice tone="info" icon={Wallet} title="What you earn, and what Plan To Travel charges">
        Travellers pay the airline or hotel price, plus your markup (your earning), plus Plan To Travel&apos;s platform fee. If a booking is cancelled, your markup is refunded in proportion to the
        supplier refund and the platform fee is not refunded. Your earnings are paid out by Plan To Travel; each payout is listed below with its payment reference.
      </Notice>
      )}

      <AgencyCommissionCard />
      <MarkupEarnings />

      {overview.error ? (
        <ErrorNotice message={overview.error} onRetry={overview.reload} />
      ) : !overview.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          {overview.data.position.length === 0 ? (
            <Card><EmptyState icon={Wallet} title="No platform fees yet" description="A fee appears here once a booking you made is paid and confirmed." /></Card>
          ) : (
            overview.data.position.map((p) => <PositionCard key={p.currency} p={p} />)
          )}
          <PeriodTable title="By month" rows={overview.data.monthly} />
          <PeriodTable title="By year" rows={overview.data.yearly} yearly />
          {overview.data.payments.length > 0 && (
            <Card className="p-0">
              <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">Payments you have made</h2></div>
              <div className="overflow-x-auto">
                <Table>
                  <THead><TH>Received on</TH><TH>Amount</TH><TH>Reference</TH><TH>Note</TH></THead>
                  <tbody>
                    {overview.data.payments.map((r) => (
                      <TR key={r.id}>
                        <TD className="whitespace-nowrap text-xs">{formatDate(r.received_on)}</TD>
                        <TD className="font-semibold tabular-nums">{formatMoney(r.amount_minor, r.currency)}</TD>
                        <TD className="font-mono text-xs">{r.reference}</TD>
                        <TD className="text-xs text-muted">{r.note ?? "—"}</TD>
                      </TR>
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card>
          )}
        </>
      )}

      <Card className="p-0">
        <div className="border-b border-border p-4">
          <h2 className="text-sm font-semibold">Fee transactions</h2>
          <p className="text-xs text-muted">Every charge and every reversal, with the booking it belongs to.</p>
        </div>
        {entries.error ? (
          <div className="p-4"><ErrorNotice message={entries.error} onRetry={entries.reload} /></div>
        ) : !entries.data ? (
          <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : entries.data.items.length === 0 ? (
          <EmptyState icon={Wallet} title="Nothing here" description="No fee transactions yet." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <THead><TH>Booking</TH><TH>Product</TH><TH>Type</TH><TH>Rate</TH><TH>Amount</TH><TH>Date</TH></THead>
                <tbody>
                  {entries.data.items.map((e) => (
                    <TR key={e.id}>
                      <TD className="font-mono text-xs">{e.public_ref}</TD>
                      <TD className="capitalize">{e.product}</TD>
                      <TD><Badge tone={e.entry_type === "accrual" ? "info" : "warning"}>{e.entry_type === "accrual" ? "Charged" : "Reversed"}</Badge></TD>
                      <TD className="tabular-nums">{e.rate_bps != null ? formatBps(e.rate_bps) : "—"}</TD>
                      <TD className="font-semibold tabular-nums">{formatMoney(e.amount_minor, e.currency)}</TD>
                      <TD className="whitespace-nowrap text-xs">{formatDate(e.created_at)}</TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </div>
            <div className="p-4"><Pagination offset={offset} limit={PAGE} total={entries.data.total} onChange={setOffset} busy={entries.loading} noun="transactions" /></div>
          </>
        )}
      </Card>
    </div>
  );
}
