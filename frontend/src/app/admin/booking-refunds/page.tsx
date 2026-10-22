"use client";

import { useState } from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNotice, Notice, PageHeader, Skeleton, TD, TH, THead, TR, Table, Tabs } from "@/components/ui";
import { RelativeTime } from "@/components/agency/insights/shared";
import RefundDetailModal from "@/components/refunds/RefundDetailModal";
import { RefundStatusBadge, formatDue, isOverdue, money } from "@/components/refunds/refundShared";
import { paymentsApi } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";

const FILTERS = [
  { value: "active", label: "Active" },
  { value: "requested", label: "New" },
  { value: "under_review", label: "Under review" },
  { value: "needs_info", label: "Needs info" },
  { value: "processing", label: "Processing" },
  { value: "succeeded", label: "Completed" },
  { value: "rejected", label: "Declined" },
  { value: "failed", label: "Failed" },
] as const;

type Filter = (typeof FILTERS)[number]["value"];

/** Customer booking refunds: the Super Admin is the only one who decides. (`/admin/refunds` is the unrelated agency-plan refund page.) */
export default function AdminCustomerRefundsPage() {
  const [filter, setFilter] = useState<Filter>("active");
  const [open, setOpen] = useState<number | null>(null);
  const list = useApi(() => paymentsApi.adminRefunds(filter), [filter]);
  const rows = list.data?.refunds;
  const overdue = rows?.filter(isOverdue).length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Customer refunds"
        description="Refund requests on customer bookings. Only the Plan To Travel team decides: approving sends the refund to the customer's original payment method through Paddle."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={list.reload}>Refresh</Button>}
      />
      <Tabs value={filter} onChange={setFilter} options={FILTERS.map((f) => ({ value: f.value, label: f.label }))} />

      {overdue > 0 && (
        <Notice tone="danger" icon={AlertTriangle} title={`${overdue} ${overdue === 1 ? "request is" : "requests are"} past the review deadline`}>
          Customers were promised an update by then. Start the review, ask for information or decide.
        </Notice>
      )}

      {list.error ? (
        <ErrorNotice message={list.error} onRetry={list.reload} />
      ) : !rows ? (
        <Skeleton className="h-64" />
      ) : rows.length === 0 ? (
        <EmptyState icon={RotateCcw} title="No refunds here" description="Nothing matches this filter." />
      ) : (
        <Card className="p-0">
          <Table>
            <THead>
              <TH>Reference</TH>
              <TH>Customer</TH>
              <TH>Agency</TH>
              <TH>Booking</TH>
              <TH>Requested</TH>
              <TH>Approved</TH>
              <TH>Status</TH>
              <TH>Age</TH>
              <TH />
            </THead>
            <tbody>
              {rows.map((r) => {
                const late = isOverdue(r);
                return (
                  <TR key={r.id} onClick={() => setOpen(r.id)} className={late ? "bg-danger/4" : undefined}>
                    <TD className="whitespace-nowrap font-mono text-xs font-semibold">{r.public_ref}</TD>
                    <TD>
                      <p className="font-medium">{r.customer_name || "Customer"}</p>
                      {r.customer_email && <p className="text-xs text-muted">{r.customer_email}</p>}
                    </TD>
                    <TD>{r.agency_name}</TD>
                    <TD className="whitespace-nowrap font-mono text-xs">{r.booking_reference ?? "—"}</TD>
                    <TD className="whitespace-nowrap tabular-nums">{money(r.requested_cents, r.currency)}</TD>
                    <TD className="whitespace-nowrap tabular-nums">{money(r.approved_cents, r.currency)}</TD>
                    <TD><RefundStatusBadge status={r.status} /></TD>
                    <TD className="whitespace-nowrap">
                      <RelativeTime iso={r.requested_at} className="text-xs text-muted" />
                      {late && (
                        <p className="mt-0.5"><Badge tone="danger">Overdue</Badge> <span className="text-[11px] text-muted">due {formatDue(r.review_due_at)}</span></p>
                      )}
                    </TD>
                    <TD className="text-end">
                      <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}>Open</Button>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}

      {open !== null && <RefundDetailModal id={open} role="admin" onClose={() => setOpen(null)} onChanged={list.reload} />}
    </div>
  );
}
