"use client";

import { useState } from "react";
import clsx from "clsx";
import {
  AlertTriangle,
  Ban,
  Check,
  Info,
  Percent,
  RefreshCw,
  RotateCcw,
  Wallet,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  PageHeader,
  Skeleton,
  StatCard,
  Table,
  Tabs,
  TD,
  TH,
  THead,
  Textarea,
  TR,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Pagination, RelativeTime } from "@/components/agency/insights/shared";
import { adminApi, type RefundPolicy, type RefundRequest, type RefundRequestStatus } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatMoney, formatNumber } from "@/lib/format";

const WALLET_REASON_LABEL: Record<string, string> = {
  transaction_earnings: "Payment received",
  refund_earnings: "Refund sent",
};

function PaddleWalletCard() {
  const wallet = useApi(() => adminApi.paddleWallet({ limit: 8 }), []);
  const balance = wallet.data?.balance;
  const ledger = wallet.data?.ledger ?? [];

  return (
    <Card>
      <CardHeader
        icon={Wallet}
        title="Paddle wallet (estimated)"
        description="Our own running total, not Paddle's — Paddle's API has no live balance endpoint. Built from each confirmed payment's and refund's real wallet impact, tracked from when this feature shipped."
      />
      {wallet.error ? (
        <ErrorNotice message={wallet.error} onRetry={wallet.reload} />
      ) : !wallet.data ? (
        <Skeleton className="h-16 w-40" />
      ) : (
        <>
          <StatCard
            label="Estimated balance"
            value={formatMoney(balance!.balance_cents, balance!.currency)}
            icon={Wallet}
            tone="brand"
          />
          {ledger.length > 0 && (
            <div className="mt-4 space-y-1.5 border-t border-border pt-3">
              {ledger.map((entry) => (
                <div key={entry.id} className="flex items-center justify-between text-xs">
                  <span className="text-muted">{WALLET_REASON_LABEL[entry.reason] ?? entry.reason}</span>
                  <span className={clsx("tabular-nums font-medium", entry.delta_cents >= 0 ? "text-success" : "text-danger")}>
                    {entry.delta_cents >= 0 ? "+" : ""}
                    {formatMoney(entry.delta_cents, balance!.currency)}
                  </span>
                  <RelativeTime iso={entry.created_at} className="text-muted" />
                </div>
              ))}
            </div>
          )}
          <p className="mt-3 flex items-start gap-1.5 text-xs text-muted">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Can drift from Paddle&apos;s real books if something happens on their side outside our system (e.g. a
            chargeback) — check Paddle&apos;s own dashboard for the authoritative number.
          </p>
        </>
      )}
    </Card>
  );
}

const PAGE_SIZE = 50;
type StatusTab = RefundRequestStatus | "all";
const TABS: { value: StatusTab; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "processing", label: "Processing" },
  { value: "refunded", label: "Refunded" },
  { value: "rejected", label: "Rejected" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "All" },
];

const STATUS_TONE: Record<RefundRequestStatus, "warning" | "success" | "danger" | "info" | "neutral"> = {
  pending: "warning",
  processing: "info",
  refunded: "success",
  rejected: "danger",
  failed: "danger",
  cancelled: "neutral",
};

function RefundPolicySection({ policy, onSaved }: { policy: RefundPolicy; onSaved: (updated: RefundPolicy) => void }) {
  const [feePct, setFeePct] = useState((policy.fee_bps / 100).toString());
  const [platformFeePct, setPlatformFeePct] = useState((policy.platform_fee_bps / 100).toString());
  const [windowDays, setWindowDays] = useState(String(policy.window_days));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const feeBps = Math.round(Number(feePct) * 100);
  const platformFeeBps = Math.round(Number(platformFeePct) * 100);
  const days = Number(windowDays);
  const valid =
    Number.isFinite(feeBps) && feeBps >= 0 && feeBps <= 10_000 &&
    Number.isFinite(platformFeeBps) && platformFeeBps >= 0 && platformFeeBps <= 10_000 &&
    Number.isInteger(days) && days >= 1 && days <= 365;
  const dirty = feeBps !== policy.fee_bps || platformFeeBps !== policy.platform_fee_bps || days !== policy.window_days;

  async function save() {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await adminApi.setRefundPolicy({ fee_bps: feeBps, platform_fee_bps: platformFeeBps, window_days: days });
      onSaved(updated);
      toast.success("Refund policy updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader
        icon={Percent}
        title="Refund policy"
        description="Applies to every refund going forward. Two separate fees are deducted from the cash refunded (never from credits clawed back): a pass-through of the gateway's own non-refundable fee, plus Plan To Travel's own fixed service fee."
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label="Fallback processing fee %"
          htmlFor="refund-fee-pct"
          hint="NOT used for Paddle/Stripe refunds — those are calculated automatically from the real transaction, guaranteeing our service fee below. This % only applies to a manually-paid invoice (no gateway at all) or if the gateway's own API can't be reached."
        >
          <Input
            id="refund-fee-pct"
            type="number"
            min={0}
            max={100}
            step={0.1}
            value={feePct}
            onChange={(e) => setFeePct(e.target.value)}
          />
        </Field>
        <Field label="Service fee" htmlFor="refund-platform-fee-pct" hint="Plan To Travel's own fee, on top of the above.">
          <Input
            id="refund-platform-fee-pct"
            type="number"
            min={0}
            max={100}
            step={0.1}
            value={platformFeePct}
            onChange={(e) => setPlatformFeePct(e.target.value)}
          />
        </Field>
        <Field label="Refund window (days)" htmlFor="refund-window-days" hint="How long after payment an invoice stays refund-eligible.">
          <Input
            id="refund-window-days"
            type="number"
            min={1}
            max={365}
            step={1}
            value={windowDays}
            onChange={(e) => setWindowDays(e.target.value)}
          />
        </Field>
      </div>
      {error && (
        <div className="mt-3">
          <ErrorNotice message={error} />
        </div>
      )}
      <div className="mt-4 flex justify-end border-t border-border pt-3">
        <Button size="sm" onClick={save} loading={busy} disabled={!valid || !dirty}>
          Save
        </Button>
      </div>
    </Card>
  );
}

type ReviewAction = "approve" | "reject" | "cancel";

const ACTION_COPY: Record<ReviewAction, { title: string; confirmLabel: string; confirmVariant: "primary" | "danger"; placeholder: string }> = {
  approve: {
    title: "Approve refund",
    confirmLabel: "Approve & start refund",
    confirmVariant: "primary",
    placeholder: "Internal note…",
  },
  reject: {
    title: "Reject refund request",
    confirmLabel: "Reject request",
    confirmVariant: "danger",
    placeholder: "Let the agency know why…",
  },
  cancel: {
    title: "Cancel refund request",
    confirmLabel: "Cancel request",
    confirmVariant: "danger",
    placeholder: "Why this is being cancelled…",
  },
};

function ReviewModal({
  request,
  action,
  onClose,
  onDone,
}: {
  request: RefundRequest | null;
  action: ReviewAction | null;
  onClose: () => void;
  onDone: (updated: RefundRequest) => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (!request || !action) return;
    setBusy(true);
    setError(null);
    try {
      const updated =
        action === "approve"
          ? await adminApi.approveRefundRequest(request.id, note.trim() || undefined)
          : action === "reject"
          ? await adminApi.rejectRefundRequest(request.id, note.trim() || undefined)
          : await adminApi.cancelRefundRequest(request.id, note.trim() || undefined);
      onDone(updated);
      toast.success(
        action === "approve"
          ? "Refund approved — awaiting gateway confirmation before credits/invoice update."
          : action === "reject"
          ? "Refund request rejected."
          : "Refund request cancelled."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete this action — please try again.");
    } finally {
      setBusy(false);
    }
  }

  const copy = action ? ACTION_COPY[action] : null;

  return (
    <Modal
      open={request !== null && action !== null}
      onClose={onClose}
      title={copy?.title ?? ""}
      description={request ? `${request.agency_name} · Invoice #${request.invoice_id}` : ""}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Back
          </Button>
          <Button variant={copy?.confirmVariant ?? "primary"} onClick={confirm} loading={busy}>
            {copy?.confirmLabel}
          </Button>
        </>
      }
    >
      {request && (
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-background px-4 py-3 text-sm">
            <p className="text-muted">{request.reason}</p>
          </div>
          {action === "approve" && (
            <div className="space-y-1.5 text-sm">
              <p>
                Credits clawback: <span className="font-semibold tabular-nums">{formatNumber(request.credits_clawback)}</span>
              </p>
              <p>
                Gross refund: <span className="tabular-nums">{formatMoney(request.gross_refund_cents, request.invoice_currency)}</span>
              </p>
              <p className="text-muted">
                − Est. processing fee: <span className="tabular-nums">{formatMoney(request.fee_cents, request.invoice_currency)}</span>
                {" · "}− Service fee: <span className="tabular-nums">{formatMoney(request.platform_fee_cents, request.invoice_currency)}</span>
              </p>
              <p>
                Net refund:{" "}
                <span className="font-semibold tabular-nums">
                  {formatMoney(request.net_refund_cents, request.invoice_currency)}
                </span>
              </p>
              <p className="flex items-start gap-1.5 text-xs text-muted">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {request.invoice_payment_gateway
                  ? "This moves the request to “processing” and creates the gateway refund — credits, the invoice, and the plan only update once the gateway confirms it actually completed (use Sync or wait for the webhook)."
                  : "This invoice has no payment gateway on file (it was marked paid manually) — approving moves it to “processing”; you must send the money back yourself, then use “Mark refunded” to update credits/invoice/plan."}
              </p>
            </div>
          )}
          {action === "cancel" && (
            <p className="flex items-start gap-1.5 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Cancelling here does NOT reverse a refund that may already be in flight at the gateway — if a gateway
              refund was already created, check it there directly before telling the agency it was cancelled.
            </p>
          )}
          <Field label="Note (optional)" htmlFor="refund-review-note">
            <Textarea
              id="refund-review-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder={copy?.placeholder}
            />
          </Field>
          {error && <ErrorNotice message={error} />}
        </div>
      )}
    </Modal>
  );
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-border/70" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-3.5 flex-1" />
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}

export default function AdminRefundsPage() {
  const [tab, setTab] = useState<StatusTab>("pending");
  const [offset, setOffset] = useState(0);
  const [review, setReview] = useState<{ request: RefundRequest; action: ReviewAction } | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);

  const policy = useApi(() => adminApi.refundPolicy(), []);
  const list = useApi(
    () => adminApi.refundRequests({ status: tab === "all" ? null : tab, limit: PAGE_SIZE, offset }),
    [tab, offset]
  );

  const rows = list.data?.requests ?? [];
  const total = list.data?.total ?? 0;

  function changeTab(next: StatusTab) {
    setTab(next);
    setOffset(0);
  }

  function applyUpdated(updated: RefundRequest) {
    if (!list.data) return;
    list.setData({
      requests: list.data.requests.map((r) => (r.id === updated.id ? updated : r)),
      total: list.data.total,
    });
  }

  function handleReviewed(updated: RefundRequest) {
    setReview(null);
    applyUpdated(updated);
  }

  async function handleSync(request: RefundRequest) {
    setSyncingId(request.id);
    try {
      const updated = await adminApi.syncRefundRequest(request.id);
      applyUpdated(updated);
      if (updated.status === "processing") {
        toast.info("Still waiting on the gateway — no change yet.");
      } else {
        toast.success(`Refund request is now ${updated.status}.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not check status — please try again.");
    } finally {
      setSyncingId(null);
    }
  }

  async function handleMarkRefunded(request: RefundRequest) {
    setSyncingId(request.id);
    try {
      const updated = await adminApi.markRefundRequestRefunded(request.id);
      applyUpdated(updated);
      toast.success("Marked refunded — credits/invoice/plan updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not complete this action — please try again.");
    } finally {
      setSyncingId(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Refunds"
        description="Agency-requested refunds on paid invoices — every one needs your approval before anything is actually refunded."
      />

      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          {policy.error ? (
            <ErrorNotice message={policy.error} onRetry={policy.reload} />
          ) : !policy.data ? (
            <Card>
              <Skeleton className="h-5 w-48" />
              <Skeleton className="mt-2 h-3 w-64" />
            </Card>
          ) : (
            <RefundPolicySection policy={policy.data} onSaved={policy.setData} />
          )}
        </div>
        <div className="lg:col-span-2">
          <PaddleWalletCard />
        </div>
      </div>

      {list.error && (
        <div className="mb-4">
          <ErrorNotice message={list.error} onRetry={list.reload} />
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        <div className="border-b border-border px-4 py-4 sm:px-5">
          <Tabs value={tab} onChange={changeTab} options={TABS} />
        </div>

        {!list.data ? (
          <TableSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={RotateCcw}
            title={tab === "pending" ? "No refund requests pending" : "No refund requests"}
            description={tab === "pending" ? "You're all caught up." : "Nothing matches this filter yet."}
          />
        ) : (
          <Table>
            <THead>
              <TH>Agency</TH>
              <TH>Invoice</TH>
              <TH className="text-right">Credits</TH>
              <TH className="text-right">Net refund</TH>
              <TH className="text-right">Gateway fee</TH>
              <TH>Status</TH>
              <TH>Requested</TH>
              <TH>
                <span className="sr-only">Actions</span>
              </TH>
            </THead>
            <tbody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD>
                    <span className="font-medium">{r.agency_name}</span>
                  </TD>
                  <TD>
                    <p className="max-w-60 truncate text-sm" title={r.invoice_description}>
                      {r.invoice_description}
                    </p>
                    <p className="text-xs text-muted">
                      #{r.invoice_id} · {formatMoney(r.invoice_amount_cents, r.invoice_currency)}
                      {r.invoice_payment_gateway ? ` · ${r.invoice_payment_gateway}` : " · manual"}
                    </p>
                  </TD>
                  <TD className="text-right tabular-nums">{formatNumber(r.credits_clawback)}</TD>
                  <TD className="text-right tabular-nums font-semibold">
                    {formatMoney(r.net_refund_cents, r.invoice_currency)}
                  </TD>
                  <TD className="text-right text-xs">
                    {r.actual_gateway_fee_cents !== null ? (
                      <span
                        className="tabular-nums"
                        title={`Our estimate was ${formatMoney(r.fee_cents, r.invoice_currency)} — this is what the gateway actually kept.`}
                      >
                        {formatMoney(r.actual_gateway_fee_cents, r.invoice_currency)}
                      </span>
                    ) : (
                      <span className="tabular-nums text-muted" title="Estimate — confirmed once the gateway finalizes this refund.">
                        ~{formatMoney(r.fee_cents, r.invoice_currency)}
                      </span>
                    )}
                  </TD>
                  <TD>
                    <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>
                  </TD>
                  <TD>
                    <RelativeTime iso={r.created_at} className="text-xs text-muted" />
                  </TD>
                  <TD className="text-right">
                    {r.status === "pending" && (
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="success" icon={Check} onClick={() => setReview({ request: r, action: "approve" })}>
                          Approve
                        </Button>
                        <Button size="sm" variant="ghost" icon={X} onClick={() => setReview({ request: r, action: "reject" })}>
                          Reject
                        </Button>
                      </div>
                    )}
                    {r.status === "processing" && (
                      <div className="flex justify-end gap-1.5">
                        {r.gateway_refund_id ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={RefreshCw}
                            loading={syncingId === r.id}
                            onClick={() => handleSync(r)}
                          >
                            Check status
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="success"
                            icon={Check}
                            loading={syncingId === r.id}
                            onClick={() => handleMarkRefunded(r)}
                          >
                            Mark refunded
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" icon={Ban} onClick={() => setReview({ request: r, action: "cancel" })}>
                          Cancel
                        </Button>
                      </div>
                    )}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <div className="mt-4">
        <Pagination offset={offset} limit={PAGE_SIZE} total={total} onChange={setOffset} noun="requests" />
      </div>

      <ReviewModal
        request={review?.request ?? null}
        action={review?.action ?? null}
        onClose={() => setReview(null)}
        onDone={handleReviewed}
      />
    </div>
  );
}
