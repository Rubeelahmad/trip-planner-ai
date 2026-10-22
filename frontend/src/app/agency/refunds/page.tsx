"use client";

import { useState } from "react";
import { CheckCircle2, Clock, Info, RefreshCw, RotateCcw, ShieldAlert } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Notice, PageHeader, Select, Skeleton, Tabs, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { RelativeTime } from "@/components/agency/insights/shared";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import RefundDetailModal, { AGENCY_REFUND_BANNER } from "@/components/refunds/RefundDetailModal";
import { RefundStatusBadge, formatDue, isAwaitingReview, isOverdue, money, reviewHours } from "@/components/refunds/refundShared";
import { paymentsApi, type BookingCase } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { useWhatsAppRealtime } from "@/lib/whatsappRealtime";

const CASE_LABEL: Record<BookingCase["kind"], { title: string; action: string }> = {
  ticketing_failed: { title: "Paid, flight not ticketed", action: "The fare changed before ticketing. Rebook at the current fare, or open a refund request for the Plan To Travel team to decide. Do not leave it: they have paid." },
  hotel_confirmation: { title: "Paid, confirm the hotel", action: "Contact the customer to confirm the hotel. Send a separate payment link on WhatsApp if one is needed." },
  payment_unconfirmed: { title: "Payment not confirmed", action: "We could not confirm this booking after payment. Check it before telling the customer anything." },
};

export default function AgencyRefundsPage() {
  const { isAgencyAdmin } = useDashboard();
  const [tab, setTab] = useState<"refunds" | "attention">("refunds");
  const [scope, setScope] = useState<"active" | "all">("active");
  const [open, setOpen] = useState<number | null>(null);
  const refunds = useApi(() => paymentsApi.refunds(scope === "all" ? "" : "active"), [scope]);
  const cases = useApi(() => paymentsApi.cases("active"), []);
  // A new request, decision or case appears without a refresh.
  useWhatsAppRealtime((event) => {
    if (event.type === "refund_update" || event.type === "booking_update") {
      refunds.reload();
      cases.reload();
    }
  });

  const needsReply = refunds.data?.refunds.filter((r) => r.status === "needs_info").length ?? 0;
  const attention = cases.data?.cases.length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader title="Refunds & paid bookings" description="Customers who paid and need something from you: refund requests, flights that couldn't be ticketed, hotels to confirm." />
      <Notice tone="info" icon={Info}>{AGENCY_REFUND_BANNER}</Notice>
      {!isAgencyAdmin && <Notice tone="info" title="Limited access">Only your agency&apos;s admin can start refund requests and close cases. You can still view requests and reply with information.</Notice>}

      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { value: "refunds", label: "Refund requests", count: needsReply || undefined },
          { value: "attention", label: "Needs attention", count: attention || undefined },
        ]}
      />

      {tab === "refunds" && (
        <>
          <div className="flex items-center gap-3">
            <Select value={scope} onChange={(e) => setScope(e.target.value as "active" | "all")} className="w-48" aria-label="Show">
              <option value="active">Open requests</option>
              <option value="all">All requests</option>
            </Select>
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={refunds.reload}>Refresh</Button>
          </div>
          {refunds.error ? (
            <ErrorNotice message={refunds.error} onRetry={refunds.reload} />
          ) : !refunds.data ? (
            <Skeleton className="h-40" />
          ) : refunds.data.refunds.length === 0 ? (
            <EmptyState icon={RotateCcw} title="No refund requests" description="When a customer asks for their money back it will appear here. Every request is decided by the Plan To Travel team, and nothing is refunded until it approves." />
          ) : (
            <div className="space-y-3">
              {refunds.data.refunds.map((r) => (
                <Card key={r.id}>
                  <button type="button" onClick={() => setOpen(r.id)} className="flex w-full flex-wrap items-center justify-between gap-3 text-start">
                    <div className="min-w-0">
                      <p className="font-semibold">{r.customer_name || "Customer"} <span className="font-mono text-xs font-normal text-muted">{r.public_ref}</span></p>
                      <p className="mt-0.5 line-clamp-1 text-sm text-muted">{r.reason}</p>
                      {isAwaitingReview(r) && r.review_due_at && <p className="mt-1 flex items-center gap-1 text-xs text-muted"><Clock className="h-3 w-3" aria-hidden /> We&apos;ll update the customer within {reviewHours(r)} hours (by {formatDue(r.review_due_at)}).</p>}
                      {r.status === "needs_info" && <p className="mt-1 text-xs font-semibold text-warning">The Plan To Travel team needs information. Open it to reply.</p>}
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-semibold tabular-nums">{money(r.approved_cents ?? r.requested_cents, r.currency)}</span>
                      {isOverdue(r) && <Badge tone="danger">Review overdue</Badge>}
                      <RefundStatusBadge status={r.status} />
                      <RelativeTime iso={r.requested_at} className="text-xs text-muted" />
                    </div>
                  </button>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "attention" && (
        <>
          {cases.error ? (
            <ErrorNotice message={cases.error} onRetry={cases.reload} />
          ) : !cases.data ? (
            <Skeleton className="h-40" />
          ) : cases.data.cases.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="Nothing needs attention" description="Every paid booking is confirmed. Cases appear here the moment a customer pays and something still needs a person." />
          ) : (
            <div className="space-y-3">
              {cases.data.cases.map((c) => (
                <CaseCard key={c.id} item={c} canAct={isAgencyAdmin} onChanged={cases.reload} onRefundStarted={(id) => { refunds.reload(); setTab("refunds"); setOpen(id); }} />
              ))}
            </div>
          )}
        </>
      )}

      {open !== null && <RefundDetailModal id={open} role="agency" onClose={() => setOpen(null)} onChanged={() => { refunds.reload(); cases.reload(); }} />}
    </div>
  );
}

function CaseCard({ item, canAct, onChanged, onRefundStarted }: { item: BookingCase; canAct: boolean; onChanged: () => void; onRefundStarted: (refundId: number) => void }) {
  const [resolving, setResolving] = useState(false);
  const [resolution, setResolution] = useState("rebooked");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const meta = CASE_LABEL[item.kind];

  async function startRefund() {
    if (!window.confirm("Open a refund request for this customer? Nothing is refunded yet: the Plan To Travel team reviews every request and decides.")) return;
    setBusy(true);
    try {
      const r = await paymentsApi.startRefundForCase(item.id, {});
      toast.success("Refund request sent to the Plan To Travel team. Nothing is refunded until it approves.");
      onRefundStarted(r.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open the refund request.");
    } finally {
      setBusy(false);
    }
  }

  async function update(status: "in_progress" | "resolved") {
    setBusy(true);
    try {
      await paymentsApi.updateCase(item.id, { status, resolution: status === "resolved" ? resolution : undefined, note: note.trim() || undefined });
      toast.success(status === "resolved" ? "Case resolved" : "Marked as in progress");
      setResolving(false);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update the case.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 text-warning" aria-hidden /> {meta.title}
            <Badge tone={item.status === "in_progress" ? "info" : "warning"}>{item.status === "in_progress" ? "In progress" : "Open"}</Badge>
          </p>
          <p className="mt-1 text-sm">{item.customer_name || "Customer"} · paid {money(item.booking_value_cents, item.booking_currency)} · <RelativeTime iso={item.opened_at} className="text-muted" /></p>
          <p className="mt-2 text-sm text-muted">{meta.action}</p>
          {item.error_message && <p className="mt-2 line-clamp-2 break-all text-xs text-danger" title={item.error_message}>Supplier said: {item.error_message}</p>}
          {(item.customer_email || item.customer_phone) && <p className="mt-2 text-xs text-muted">{[item.customer_email, item.customer_phone].filter(Boolean).join(" · ")}</p>}
          <p className="mt-1 font-mono text-[11px] text-muted">Payment {item.payment_reference}</p>
        </div>
        {canAct && !resolving && (
          <div className="flex gap-2">
            {item.status === "open" && <Button variant="secondary" size="sm" loading={busy} onClick={() => update("in_progress")}>I&apos;m on it</Button>}
            <Button variant="secondary" size="sm" icon={RotateCcw} loading={busy} onClick={startRefund}>Start a refund</Button>
            <Button size="sm" onClick={() => setResolving(true)}>Resolve…</Button>
          </div>
        )}
      </div>
      {resolving && (
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <Field label="How was it resolved?">
            <Select value={resolution} onChange={(e) => setResolution(e.target.value)}>
              <option value="rebooked">Rebooked at the current fare</option>
              <option value="refunded">Refunded the customer</option>
              <option value="confirmed">Confirmed with the customer</option>
              <option value="cancelled">Cancelled</option>
              <option value="other">Something else</option>
            </Select>
          </Field>
          <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
          <p className="text-xs text-muted">Resolving a case does not move money. To ask for a refund for a customer, open a refund request.</p>
          <div className="flex gap-2">
            <Button size="sm" loading={busy} onClick={() => update("resolved")}>Mark resolved</Button>
            <Button size="sm" variant="secondary" onClick={() => setResolving(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
