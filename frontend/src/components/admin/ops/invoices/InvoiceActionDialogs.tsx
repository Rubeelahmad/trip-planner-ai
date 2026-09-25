"use client";

import { Ban, CircleCheck } from "lucide-react";
import { KeyValue } from "@/components/ui";
import { InvoiceStatusBadge } from "@/components/dashboard/status";
import { toast } from "@/components/ui/toast";
import { adminApi, type Invoice } from "@/lib/b2bApi";
import { useMutation } from "@/lib/useApi";
import { BILLING_LABELS, formatMoney, formatNumber } from "@/lib/format";
import ConfirmDialog from "@/components/admin/ops/ConfirmDialog";

function InvoiceFacts({ invoice }: { invoice: Invoice }) {
  return (
    <div className="divide-y divide-border rounded-xl border border-border bg-background px-3.5">
      <KeyValue label="Agency">{invoice.agency_name}</KeyValue>
      <KeyValue label="Description">
        <span className="break-words">{invoice.description}</span>
      </KeyValue>
      <KeyValue label="Plan">
        {invoice.plan_name
          ? `${invoice.plan_name}${invoice.plan_billing_type ? ` · ${BILLING_LABELS[invoice.plan_billing_type]}` : ""}`
          : "Custom invoice"}
      </KeyValue>
      <KeyValue label="Amount">
        <span className="tabular-nums">{formatMoney(invoice.amount_cents, invoice.currency)}</span>
      </KeyValue>
      <KeyValue label="Credits">
        <span className="tabular-nums">{formatNumber(invoice.credits)}</span>
      </KeyValue>
      <KeyValue label="Status">
        <InvoiceStatusBadge status={invoice.status} />
      </KeyValue>
    </div>
  );
}

/** What marking this invoice paid will do, in plain words. */
function paidConsequence(inv: Invoice) {
  const amount = <strong>{formatMoney(inv.amount_cents, inv.currency)}</strong>;
  const agency = <strong>{inv.agency_name}</strong>;
  const credits = <strong>{formatNumber(inv.credits)} credits</strong>;
  const period =
    inv.plan_billing_type === "monthly" ? "one month" : inv.plan_billing_type === "annual" ? "one year" : null;

  if (period && inv.plan_name) {
    return (
      <>
        Confirms payment of {amount} from {agency}
        {inv.credits > 0 ? <>, grants {credits}</> : null} and starts or extends their{" "}
        <strong>{inv.plan_name}</strong> plan period by {period}.
      </>
    );
  }
  if (inv.credits > 0) {
    return (
      <>
        Confirms payment of {amount} from {agency} and grants {credits}.{" "}
        {inv.plan_name ? "Credit packs don't change the agency's plan or billing period." : null}
      </>
    );
  }
  return (
    <>
      Confirms payment of {amount} from {agency}. No credits are attached to this invoice, so it only records the
      payment.
    </>
  );
}

export function MarkPaidDialog({
  invoice,
  onClose,
  onDone,
}: {
  invoice: Invoice;
  onClose: () => void;
  onDone: (updated: Invoice) => void;
}) {
  const { run, busy, error } = useMutation(adminApi.markPaid);

  async function confirm() {
    const updated = await run(invoice.id);
    if (!updated) return;
    toast.success(
      updated.credits > 0
        ? `Invoice #${updated.id} marked paid — ${formatNumber(updated.credits)} credits granted to ${updated.agency_name}.`
        : `Invoice #${updated.id} marked paid.`
    );
    onDone(updated);
  }

  return (
    <ConfirmDialog
      title={`Mark invoice #${invoice.id} as paid?`}
      confirmLabel="Confirm payment"
      confirmIcon={CircleCheck}
      tone="success"
      busy={busy}
      error={error}
      onConfirm={confirm}
      onClose={onClose}
    >
      <p className="text-sm leading-relaxed text-foreground/85">{paidConsequence(invoice)}</p>
      <InvoiceFacts invoice={invoice} />
      <p className="text-xs text-muted">
        Only confirm once the money has been received — a paid invoice can&apos;t be reverted from the dashboard.
      </p>
    </ConfirmDialog>
  );
}

export function CancelInvoiceDialog({
  invoice,
  onClose,
  onDone,
}: {
  invoice: Invoice;
  onClose: () => void;
  onDone: (updated: Invoice) => void;
}) {
  const { run, busy, error } = useMutation(adminApi.cancelInvoice);

  async function confirm() {
    const updated = await run(invoice.id);
    if (!updated) return;
    toast.success(`Invoice #${updated.id} for ${updated.agency_name} was cancelled.`);
    onDone(updated);
  }

  return (
    <ConfirmDialog
      title={`Cancel invoice #${invoice.id}?`}
      confirmLabel="Cancel invoice"
      cancelLabel="Keep invoice"
      confirmIcon={Ban}
      tone="danger"
      busy={busy}
      error={error}
      onConfirm={confirm}
      onClose={onClose}
    >
      <p className="text-sm leading-relaxed text-foreground/85">
        The invoice for <strong>{formatMoney(invoice.amount_cents, invoice.currency)}</strong> to{" "}
        <strong>{invoice.agency_name}</strong> is voided: no credits are granted, it can&apos;t be paid afterwards,
        and the agency sees it as cancelled in their billing history.
      </p>
      <InvoiceFacts invoice={invoice} />
    </ConfirmDialog>
  );
}
