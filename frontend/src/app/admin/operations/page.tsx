"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock, MessageSquareWarning, RefreshCw, RotateCcw, ShieldAlert, Webhook } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorNotice, Notice, PageHeader, Skeleton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { RelativeTime } from "@/components/agency/insights/shared";
import RefundDetailModal from "@/components/refunds/RefundDetailModal";
import { RefundStatusBadge, isOverdue } from "@/components/refunds/refundShared";
import { paymentsApi, type CustomerRefund } from "@/lib/b2bApi";
import { formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const CASE_TITLE = { ticketing_failed: "Paid, flight not ticketed", hotel_confirmation: "Paid, hotel to confirm", payment_unconfirmed: "Payment not confirmed" } as const;

function Stat({ label, value, tone, hint }: { label: string; value: number; tone: "danger" | "warning" | "neutral"; hint: string }) {
  return (
    <Card className={value > 0 && tone !== "neutral" ? (tone === "danger" ? "border-danger/40" : "border-warning/40") : undefined}>
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className="mt-1 text-3xl font-bold tabular-nums">{value}</p>
      <p className="mt-1 text-[11px] text-muted">{hint}</p>
    </Card>
  );
}

/** The financial control centre: everything across agencies that needs a person, in one queue. */
export default function AdminOperationsPage() {
  const { data, error, reload } = useApi(() => paymentsApi.operations(), []);
  const [busy, setBusy] = useState(false);
  const [openRefund, setOpenRefund] = useState<number | null>(null);

  async function reconcile() {
    setBusy(true);
    try {
      const s = await paymentsApi.reconcile();
      toast.success(`Checked ${s.payments_checked} payments, opened ${s.cases_opened} cases, synced ${s.refunds_synced} refunds.`);
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reconciliation failed.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) return <Skeleton className="h-96" />;
  const s = data.summary;
  const refundRow = (r: CustomerRefund) => (
    <li key={r.id}>
      <button type="button" onClick={() => setOpenRefund(r.id)} className="flex w-full flex-wrap items-center justify-between gap-2 py-2.5 text-start text-sm hover:bg-foreground/3">
        <span><span className="font-semibold">{r.agency_name}</span> · {r.customer_name || "Customer"} <span className="font-mono text-xs text-muted">{r.public_ref}</span></span>
        <span className="flex items-center gap-2">
          {formatMoney(r.approved_cents ?? r.requested_cents, r.currency)}
          {isOverdue(r) && <Badge tone="danger">Overdue</Badge>}
          <RefundStatusBadge status={r.status} />
        </span>
      </button>
    </li>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Operations"
        description="Payments, bookings and refunds that need a person. Nothing here moves money by itself."
        actions={<Button variant="secondary" icon={RefreshCw} loading={busy} onClick={reconcile}>Run reconciliation now</Button>}
      />
      <Notice tone="info" title="What reconciliation does">
        It asks Paddle about payments that haven&apos;t settled, queues paid-but-unfulfilled bookings, and re-checks refunds in progress. It never charges a customer, creates an airline order or issues a refund.
      </Notice>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Paid, needs action" value={s.paid_needs_action} tone="danger" hint="Customer paid; ticketing failed or hotel to confirm" />
        <Stat label="Payments processing" value={s.payments_processing} tone="warning" hint="Started, not settled for over 5 minutes" />
        <Stat label="Refunds awaiting approval" value={s.refunds_awaiting_approval} tone="warning" hint="Waiting for the Plan To Travel team to decide" />
        <Stat label="Refunds in progress" value={s.refunds_in_progress} tone="neutral" hint="Sent to Paddle, not yet confirmed" />
        <Stat label="Refunds failed" value={s.refunds_failed} tone="danger" hint="Need manual resolution" />
        <Stat label="WhatsApp send failures" value={s.whatsapp_send_failures} tone="warning" hint="Last 3 days" />
        <Stat label="Webhook problems" value={s.webhook_problems} tone="danger" hint="Failed or stuck deliveries" />
      </div>

      <Card>
        <CardHeader icon={ShieldAlert} title="Paid bookings needing action" description="Across all agencies, oldest problems first within each status." />
        {data.cases.length === 0 ? (
          <EmptyState icon={CheckCircle2} title="All clear" description="No paid booking is waiting on a person." />
        ) : (
          <ul className="divide-y divide-border">
            {data.cases.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                <div>
                  <p className="font-semibold">{CASE_TITLE[c.kind]} <Badge tone={c.status === "in_progress" ? "info" : "warning"}>{c.status.replace("_", " ")}</Badge></p>
                  <p className="text-muted">{c.agency_name} · {c.customer_name || "Customer"} · {c.booking_value_cents != null ? formatMoney(c.booking_value_cents, c.booking_currency || "USD") : "amount unknown"}</p>
                  {c.error_message && <p className="mt-1 line-clamp-1 break-all text-xs text-danger">{c.error_message}</p>}
                </div>
                <RelativeTime iso={c.opened_at} className="text-xs text-muted" />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader icon={RotateCcw} title="Refund requests" description="Open requests and refunds in progress. Open one to review it, ask for information, approve or decline." />
          {data.refunds.length === 0 ? <p className="text-sm text-muted">None.</p> : <ul className="divide-y divide-border">{data.refunds.map(refundRow)}</ul>}
          {data.failed_refunds.length > 0 && (
            <div className="mt-4 border-t border-border pt-3">
              <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-danger"><AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Failed refunds</p>
              <ul className="divide-y divide-border">{data.failed_refunds.map(refundRow)}</ul>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader icon={Webhook} title="Webhook problems" description="Payment-provider deliveries that failed or never finished." />
          {data.webhook_problems.length === 0 ? <p className="text-sm text-muted">None.</p> : (
            <ul className="divide-y divide-border text-sm">
              {data.webhook_problems.map((w) => (
                <li key={w.event_id} className="py-2.5">
                  <p className="font-semibold">{w.event_type} <span className="font-mono text-xs font-normal text-muted">{w.reference}</span></p>
                  <p className="line-clamp-2 break-all text-xs text-danger">{w.error ?? "Never finished"}</p>
                  <RelativeTime iso={w.received_at} className="text-xs text-muted" />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader icon={MessageSquareWarning} title="WhatsApp messages that failed to send" description="Customers who did not get a message, last 3 days." />
        {data.whatsapp_send_failures.length === 0 ? <p className="text-sm text-muted">None.</p> : (
          <ul className="divide-y divide-border text-sm">
            {data.whatsapp_send_failures.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                <span><span className="font-semibold">{m.agency_name ?? "Unknown agency"}</span> · {m.wa_id} · {m.kind} · <span className="text-muted">{m.preview}</span></span>
                <RelativeTime iso={m.sent_at} className="text-xs text-muted" />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="flex items-center gap-1.5 text-xs text-muted"><Clock className="h-3.5 w-3.5" aria-hidden /> The reconciler also runs by itself every couple of minutes. <Link href="/admin/bookings" className="font-semibold text-brand hover:underline">All bookings</Link> · <Link href="/admin/booking-refunds" className="font-semibold text-brand hover:underline">All customer refunds</Link></p>
      {openRefund !== null && <RefundDetailModal id={openRefund} role="admin" onClose={() => setOpenRefund(null)} onChanged={reload} />}
    </div>
  );
}
