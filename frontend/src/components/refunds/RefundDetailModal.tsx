"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Info, RefreshCw, RotateCcw, Send } from "lucide-react";
import { Badge, Button, ErrorNotice, Field, Input, Modal, Notice, Select, Skeleton, Textarea } from "@/components/ui";
import { formatMoney } from "@/lib/format";
import { toast } from "@/components/ui/toast";
import { RelativeTime } from "@/components/agency/insights/shared";
import { paymentsApi, type CustomerRefundStatus, type RefundDetail } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { RefundStatusBadge, SUPPLIER_CANCELLATION, formatDue, isAwaitingReview, isOverdue, money } from "./refundShared";

export const AGENCY_REFUND_BANNER = "Refund decisions are made by the Plan To Travel team. You can add information to help them decide.";

type AdminAction = "start_review" | "request_info" | "reject" | "approve" | "retry" | "mark_refunded";

const ACTION_LABEL: Record<AdminAction, string> = {
  start_review: "Start the review",
  request_info: "Ask for more information",
  reject: "Decline the request",
  approve: "Approve and refund",
  retry: "Retry the refund",
  mark_refunded: "Mark as refunded manually",
};

/** What the backend lets the Super Admin do from each status (booking_refunds.decide). */
const ACTIONS_FOR: Partial<Record<CustomerRefundStatus, AdminAction[]>> = {
  requested: ["start_review", "request_info", "reject", "approve"],
  under_review: ["approve", "request_info", "reject"],
  needs_info: ["approve", "reject"],
  failed: ["retry", "mark_refunded"],
  processing: ["mark_refunded"],
};

const EVENT_LABEL: Record<string, string> = {
  requested: "Request submitted",
  review_started: "Review started by the Plan To Travel team",
  info_requested: "More information requested",
  agency_responded: "Agency replied",
  rejected: "Request declined",
  approved: "Approved",
  execution_started: "Sent to the payment provider",
  provider_refund_adopted: "Refund found at the payment provider",
  provider_refund_created: "Refund created at the payment provider",
  succeeded: "Refund confirmed by the payment provider",
  failed: "Refund failed",
  supplier_quote: "Airline cancellation quote requested",
  supplier_cancellation_confirmed: "Airline order cancelled",
  supplier_cancellation_failed: "Airline cancellation failed (nothing was approved)",
  retried: "Refund retried after a failure",
  marked_refunded_manually: "Marked as refunded outside the platform",
  earnings_reversal_failed: "Platform fee reversal needs attention",
  credit_note_failed: "Credit note could not be issued automatically",
  ledger_reversal_failed: "Platform fee adjustment needs attention",
};

const ACTOR_LABEL: Record<string, string> = { super_admin: "Plan To Travel team", agency_user: "Agency", customer: "Customer" };

function eventNote(h: RefundDetail["history"][number]): string | null {
  const d = h.detail ?? {};
  if (typeof d.note === "string") return d.note;
  if (h.event === "failed" && typeof d.reason === "string") return d.reason;
  return null;
}

function Timeline({ history, currency }: { history: RefundDetail["history"]; currency: string }) {
  if (history.length === 0) return null;
  return (
    <div className="border-t border-border pt-4">
      <p className="mb-3 text-xs font-semibold text-muted">Timeline</p>
      <ol className="space-y-3">
        {history.map((h) => {
          const note = eventNote(h);
          const approved = h.event === "approved" && typeof h.detail?.approved_cents === "number" ? money(h.detail.approved_cents as number, currency) : null;
          return (
            <li key={h.id} className="flex gap-3">
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <p className="font-medium">{EVENT_LABEL[h.event] ?? h.event.replace(/_/g, " ")}{approved ? `: ${approved}` : ""}</p>
                  <RelativeTime iso={h.created_at} className="text-xs text-muted" />
                </div>
                <p className="text-xs text-muted">{ACTOR_LABEL[h.actor_type] ?? "System"}</p>
                {note && <p className="mt-1 whitespace-pre-line rounded-xl bg-foreground/4 p-2.5 text-xs">{note}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * One refund request, for both audiences. `agency`: view, timeline, and reply with information (an agency can never decide or release money).
 * `admin`: the Super Admin's decision, the only place a refund is approved, declined or sent to the payment provider.
 */
export default function RefundDetailModal({ id, role, onClose, onChanged }: { id: number; role: "agency" | "admin"; onClose: () => void; onChanged: () => void }) {
  const isAdmin = role === "admin";
  const detail = useApi(() => (isAdmin ? paymentsApi.adminRefundDetail(id) : paymentsApi.refundDetail(id)), [id, role]);
  const [picked, setPicked] = useState<AdminAction | null>(null);
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [supplierDone, setSupplierDone] = useState(false);
  const [externalRef, setExternalRef] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const r = detail.data?.refund;
  const p = detail.data?.payment;
  const options = (isAdmin && r ? ACTIONS_FOR[r.status] : undefined) ?? [];
  const action: AdminAction | null = picked && options.includes(picked) ? picked : (options[0] ?? null);
  const remaining = p ? p.paid_cents - p.already_refunded_or_pending_cents : 0;
  // With no amount typed, approval uses the airline's figure when it is known (the customer gets the same share of what they paid
  // as the airline refunds of its price), otherwise what the customer asked for.
  const defaultCents = r ? Math.min(r.requested_cents, r.suggested_cents ?? r.requested_cents) : undefined;
  const amountCents = amount.trim() === "" ? defaultCents : Math.round(Number(amount) * 100);
  const overdue = r ? isOverdue(r) : false;

  const canSubmit =
    action === "approve"
      ? confirm && !!amountCents && Number.isFinite(amountCents) && amountCents > 0 && amountCents <= remaining
      : action === "start_review" || action === "retry"
        ? true
        : action === "mark_refunded"
          ? externalRef.trim().length >= 3
          : note.trim().length >= 3;

  async function submit() {
    if (!r || !action) return;
    setBusy(true);
    setError(null);
    try {
      await paymentsApi.decideRefund(r.id, {
        action,
        note: action === "start_review" || action === "retry" ? undefined : note.trim() || undefined,
        external_reference: action === "mark_refunded" ? externalRef.trim() : undefined,
        amount_cents: action === "approve" ? amountCents : undefined,
        confirm: action === "approve" ? confirm : undefined,
        supplier_cancellation_done: action === "approve" ? supplierDone : undefined,
      });
      toast.success(
        action === "approve" ? "Approved. The refund has been sent to the payment provider and is complete once the provider confirms it."
          : action === "reject" ? "Request declined. The customer has been told why."
            : action === "request_info" ? "Information requested."
              : action === "retry" ? "The refund was sent to the payment provider again."
                : action === "mark_refunded" ? "Recorded as refunded. The booking, credit note and platform fee were updated."
                : "Review started. The customer has been told.",
      );
      setNote("");
      setAmount("");
      setConfirm(false);
      setSupplierDone(false);
      setExternalRef("");
      setPicked(null);
      onChanged();
      detail.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the decision.");
    } finally {
      setBusy(false);
    }
  }

  async function sendReply() {
    if (!r) return;
    setBusy(true);
    setError(null);
    try {
      await paymentsApi.respondRefund(r.id, reply.trim());
      toast.success("Your reply was sent to the Plan To Travel team.");
      setReply("");
      onChanged();
      detail.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send your reply.");
    } finally {
      setBusy(false);
    }
  }

  async function getQuote() {
    if (!r) return;
    setQuoting(true);
    setError(null);
    try {
      await paymentsApi.supplierQuote(r.id);
      toast.success("Airline quote received.");
      detail.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't get the airline's quote.");
    } finally {
      setQuoting(false);
    }
  }

  async function checkStatus() {
    if (!r) return;
    setChecking(true);
    try {
      await paymentsApi.adminCheckRefund(r.id);
      toast.success("Checked with the payment provider.");
      detail.reload();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't check the refund.");
    } finally {
      setChecking(false);
    }
  }

  const canReply = !isAdmin && !!r && ["requested", "under_review", "needs_info", "approved", "processing"].includes(r.status);
  const creditNoteProblem = isAdmin && !!detail.data?.history.some((h) => h.event === "credit_note_failed");

  return (
    <Modal
      open
      onClose={onClose}
      title={r ? `Refund request ${r.public_ref}` : "Refund request"}
      description={r ? [r.customer_name ?? "Customer", r.customer_email, isAdmin ? r.agency_name : null].filter(Boolean).join(" · ") : undefined}
      icon={RotateCcw}
      size="lg"
      footer={
        isAdmin && r && action ? (
          <>
            <Button variant="secondary" onClick={onClose}>Close</Button>
            <Button onClick={submit} loading={busy} disabled={!canSubmit} variant={action === "reject" ? "danger" : "primary"}>
              {ACTION_LABEL[action]}
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>Close</Button>
        )
      }
    >
      {detail.error ? (
        <ErrorNotice message={detail.error} onRetry={detail.reload} />
      ) : !r || !p ? (
        <Skeleton className="h-48" />
      ) : (
        <div className="space-y-5 text-sm">
          {!isAdmin && <Notice tone="info" icon={Info}>{AGENCY_REFUND_BANNER}</Notice>}

          <div className="flex flex-wrap items-center gap-2">
            <RefundStatusBadge status={r.status} />
            {overdue && <Badge tone="danger">Overdue</Badge>}
            <span className="text-muted">Requested <RelativeTime iso={r.requested_at} /></span>
          </div>

          {isAwaitingReview(r) && r.review_due_at && (
            overdue ? (
              <Notice tone="danger" icon={AlertTriangle} title="Past the review deadline">
                The customer was promised an update by {formatDue(r.review_due_at)}. {isAdmin ? "Please decide or ask for information now." : "The decision is with the Plan To Travel team; adding information below can help."}
              </Notice>
            ) : (
              <p className="flex items-center gap-1.5 text-muted"><Clock className="h-4 w-4" aria-hidden /> {isAdmin ? "Review due" : "The customer has been promised an update"} by {formatDue(r.review_due_at)}.</p>
            )
          )}

          <dl className="grid gap-3 rounded-2xl border border-border bg-foreground/2.5 p-4 sm:grid-cols-2">
            <div><dt className="text-xs text-muted">Customer paid</dt><dd className="font-semibold">{money(p.paid_cents, p.currency)}</dd></div>
            <div><dt className="text-xs text-muted">Customer is asking for</dt><dd className="font-semibold">{money(r.requested_cents, r.currency)}</dd></div>
            {r.approved_cents != null && <div><dt className="text-xs text-muted">Approved amount</dt><dd className="font-semibold">{money(r.approved_cents, r.currency)}</dd></div>}
            <div><dt className="text-xs text-muted">Already refunded or in progress</dt><dd>{money(p.already_refunded_or_pending_cents, p.currency)}</dd></div>
            <div><dt className="text-xs text-muted">Still refundable</dt><dd>{money(Math.max(remaining, 0), p.currency)}</dd></div>
            <div>
              <dt className="text-xs text-muted">Booking</dt>
              <dd>{p.booking_status === "failed" ? "Flight not ticketed" : p.booking_status === "booked" ? `Ticketed${p.booking_reference ? ` (${p.booking_reference})` : ""}` : p.booking_status === "hotel_booking" ? "Hotel" : p.booking_status ?? "—"}{r.booking_reference ? ` · ${r.booking_reference}` : ""}</dd>
            </div>
            <div className="sm:col-span-2"><dt className="text-xs text-muted">Airline or hotel cancellation</dt><dd>{SUPPLIER_CANCELLATION[r.supplier_cancellation]}{r.supplier_cancellation_id ? ` (airline cancellation ${r.supplier_cancellation_id})` : ""}</dd></div>
            {r.supplier_quote && (
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">The airline would refund</dt>
                <dd className="font-semibold">
                  {r.supplier_quote.refund_amount != null ? formatMoney(Math.round(Number(r.supplier_quote.refund_amount) * 100), r.supplier_quote.refund_currency ?? r.currency) : "—"}
                  {r.suggested_cents != null && <span className="font-normal text-muted"> · so the customer is owed {money(r.suggested_cents, r.currency)} (the same share of what they paid)</span>}
                </dd>
              </div>
            )}
            {isAdmin && (
              <>
                <div><dt className="text-xs text-muted">Contact</dt><dd className="break-all">{[r.customer_email, r.customer_phone].filter(Boolean).join(" · ") || "—"}</dd></div>
                <div><dt className="text-xs text-muted">Payment</dt><dd className="break-all font-mono text-xs">{r.payment_reference}{r.provider_status ? ` · provider: ${r.provider_status}` : ""}</dd></div>
              </>
            )}
          </dl>

          <div><p className="text-xs text-muted">Customer&apos;s reason</p><p className="mt-1 whitespace-pre-line">{r.reason}</p></div>
          {r.decision_note && (
            <div>
              <p className="text-xs text-muted">{r.status === "needs_info" ? "What the Plan To Travel team asked" : r.status === "rejected" ? "Reason given to the customer" : "Decision note"}</p>
              <p className="mt-1 whitespace-pre-line rounded-xl bg-foreground/4 p-3">{r.decision_note}</p>
            </div>
          )}
          {p.ticketing_error && <p className="break-all rounded-xl bg-danger/10 p-3 text-xs text-danger">Supplier error: {p.ticketing_error}</p>}
          {r.failure_reason && <Notice tone="danger" icon={AlertTriangle} title="Refund problem">{r.failure_reason}</Notice>}

          {r.status === "approved" && (
            <Notice tone="info" icon={Clock} title="Approved, not sent yet">Approval is not the same as a completed refund. It is being sent to the payment provider.</Notice>
          )}
          {r.status === "processing" && (
            <Notice
              tone="info"
              icon={Clock}
              title="Sent to the payment provider"
              action={isAdmin ? <Button size="sm" variant="secondary" icon={RefreshCw} loading={checking} onClick={checkStatus}>Check status</Button> : undefined}
            >
              The refund has been sent to the customer&apos;s original payment method. It counts as refunded only once the payment provider confirms it.
            </Notice>
          )}
          {r.status === "succeeded" && (
            <Notice tone="success" icon={CheckCircle2} title="Refunded">The payment provider confirmed the refund. The platform fee is adjusted and a credit note is issued automatically.</Notice>
          )}
          {creditNoteProblem && <Notice tone="warning" icon={AlertTriangle} title="Credit note">The credit note could not be issued automatically when this refund completed. Check the booking&apos;s invoices.</Notice>}

          {canReply && (
            <div className="space-y-3 border-t border-border pt-4">
              <Field label="Reply with information" hint={r.status === "needs_info" ? "Answering moves the request back to review." : "For example the airline's answer or what the customer told you. This is shown to the Plan To Travel team, not to the customer."}>
                <Textarea value={reply} onChange={(e) => setReply(e.target.value)} maxLength={1000} placeholder="Add what you know that helps the team decide." />
              </Field>
              {error && <p className="text-sm text-danger">{error}</p>}
              <Button size="sm" icon={Send} loading={busy} disabled={reply.trim().length < 3} onClick={sendReply}>Send reply</Button>
            </div>
          )}

          {isAdmin && action && (
            <div className="space-y-4 border-t border-border pt-4">
              <Field label="Your decision">
                <Select value={action} onChange={(e) => { setPicked(e.target.value as AdminAction); setError(null); }}>
                  {options.map((o) => <option key={o} value={o}>{ACTION_LABEL[o]}</option>)}
                </Select>
              </Field>
              {action === "start_review" && <p className="text-muted">Marks the request as under review and tells the customer and the agency. Nothing is refunded.</p>}
              {action === "retry" && <p className="text-muted">The refund to the customer failed. Retrying sends it to the payment provider again for the same approved amount. The airline order is not cancelled a second time.</p>}
              {action === "mark_refunded" && (
                <>
                  <p className="text-muted">Use this when the money was already returned to the customer outside the platform, for example in the Paddle dashboard for a payment taken before flights and hotels moved off Paddle. Nothing is sent to any provider: the booking, credit note, commission reversal and notifications are completed.</p>
                  <Field label="Provider's refund reference" hint="For Paddle, the adjustment id (adj_...) shown on the refund in the Paddle dashboard."><Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} maxLength={200} /></Field>
                  <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
                </>
              )}
              {action === "approve" && (
                <>
                  {r.supplier_cancellation === "required" && (
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
                      <Button size="sm" variant="secondary" loading={quoting} onClick={getQuote}>Get the airline&apos;s quote</Button>
                      <span className="text-xs text-muted">Shows what the airline would refund and the customer refund it implies. Nothing is cancelled yet.</span>
                    </div>
                  )}
                  <Field label={`Amount to refund (${r.currency})`} hint={`Up to ${money(Math.max(remaining, 0), r.currency)}. Leave empty to refund ${r.suggested_cents != null && r.suggested_cents < r.requested_cents ? `the airline-based amount (${money(r.suggested_cents, r.currency)})` : `the amount asked for (${money(r.requested_cents, r.currency)})`}.`}>
                    <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={((defaultCents ?? r.requested_cents) / 100).toFixed(2)} />
                  </Field>
                  <Field label="Note to the customer and agency (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
                  {r.supplier_cancellation === "required" && (
                    <div className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3">
                      <p>This booking is still live with the airline or hotel. <strong>Approving will cancel the airline order</strong> and then refund the customer. If the airline refuses, nothing is approved.</p>
                      <label className="flex items-start gap-2">
                        <input type="checkbox" className="mt-1" checked={supplierDone} onChange={(e) => setSupplierDone(e.target.checked)} />
                        <span>I already cancelled it with the supplier myself (needed for a hotel, or if the airline order is already cancelled). Do not cancel it again.</span>
                      </label>
                    </div>
                  )}
                  <label className="flex items-start gap-2 rounded-xl border border-border p-3">
                    <input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
                    <span>I confirm I want to refund <strong>{money(amountCents != null && Number.isFinite(amountCents) ? amountCents : 0, r.currency)}</strong> to the customer&apos;s original payment method through the payment provider. This can&apos;t be undone.</span>
                  </label>
                  {amountCents != null && Number.isFinite(amountCents) && amountCents > remaining && <p className="text-xs text-danger">That is more than what is still refundable.</p>}
                </>
              )}
              {(action === "reject" || action === "request_info") && (
                <Field label={action === "reject" ? "Reason (the customer will see this)" : "What do you need to know? (the customer and the agency will see this)"}>
                  <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
                </Field>
              )}
              {error && <p className="text-sm text-danger">{error}</p>}
            </div>
          )}

          <Timeline history={detail.data?.history ?? []} currency={r.currency} />
        </div>
      )}
    </Modal>
  );
}
