"use client";

import clsx from "clsx";
import { History, Receipt, XCircle } from "lucide-react";
import { Button, Card, CardHeader, EmptyState, KeyValue, Notice, Table, TD, TH, THead, TR } from "@/components/ui";
import { InvoiceStatusBadge } from "@/components/dashboard/status";
import type { Agency, CreditTransaction, Invoice, Plan } from "@/lib/b2bApi";
import {
  BILLING_LABELS,
  creditReasonLabel,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  planPriceSuffix,
  timeAgo,
} from "@/lib/format";
import { ConfirmModal } from "@/components/agency/manage/shared";
import { creditsLabel, isFuture } from "@/components/agency/manage/billing/BillingParts";

// --- invoices -----------------------------------------------------------------------

export function InvoicesTable({
  invoices,
  canManage,
  stripeEnabled,
  payBusyId,
  onPayNow,
  onCancel,
  onBrowsePlans,
}: {
  invoices: Invoice[];
  canManage: boolean;
  /** Whether real Stripe Checkout is configured — shows "Pay now" on
   * pending, agency-created invoices instead of only "Cancel". */
  stripeEnabled: boolean;
  /** The invoice id currently mid-checkout (for that row's button spinner), or null. */
  payBusyId: number | null;
  onPayNow: (invoice: Invoice) => void;
  onCancel: (invoice: Invoice) => void;
  onBrowsePlans: () => void;
}) {
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader
          icon={Receipt}
          title="Invoices"
          description={invoices.length >= 50 ? "Your 50 most recent invoices." : "Every plan and credit pack you've checked out."}
        />
      </div>
      {invoices.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title="No invoices yet"
          description="When you choose a plan or credit pack, its invoice appears here with its payment status."
          action={
            <Button variant="secondary" onClick={onBrowsePlans}>
              Browse plans
            </Button>
          }
          className="pt-4"
        />
      ) : (
        <Table>
          <THead>
            <TH>Invoice</TH>
            <TH>Description</TH>
            <TH className="text-right">Amount</TH>
            <TH className="text-right">Credits</TH>
            <TH>Status</TH>
            <TH>Created</TH>
            <TH>Paid</TH>
            {canManage && (
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            )}
          </THead>
          <tbody>
            {invoices.map((inv) => (
              <TR key={inv.id}>
                <TD className="font-semibold tabular-nums">#{inv.id}</TD>
                <TD className="max-w-70">
                  <p className="truncate" title={inv.description}>
                    {inv.description}
                  </p>
                  {inv.plan_billing_type && (
                    <p className="text-[11px] text-muted">{BILLING_LABELS[inv.plan_billing_type]}</p>
                  )}
                </TD>
                <TD className="whitespace-nowrap text-right font-semibold tabular-nums">
                  {formatMoney(inv.amount_cents, inv.currency)}
                </TD>
                <TD className="whitespace-nowrap text-right tabular-nums">{formatNumber(inv.credits)}</TD>
                <TD>
                  <InvoiceStatusBadge status={inv.status} />
                </TD>
                <TD className="whitespace-nowrap text-muted">
                  <span title={formatDateTime(inv.created_at)}>{timeAgo(inv.created_at)}</span>
                </TD>
                <TD className="whitespace-nowrap text-muted">
                  {inv.paid_at ? <span title={formatDateTime(inv.paid_at)}>{formatDate(inv.paid_at)}</span> : "—"}
                </TD>
                {canManage && (
                  <TD className="text-right">
                    {inv.status === "pending" && (
                      <div className="flex justify-end gap-1.5">
                        {stripeEnabled && (
                          <Button
                            size="sm"
                            loading={payBusyId === inv.id}
                            disabled={payBusyId !== null && payBusyId !== inv.id}
                            onClick={() => onPayNow(inv)}
                          >
                            Pay now
                          </Button>
                        )}
                        {inv.source === "agency" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={XCircle}
                            disabled={payBusyId === inv.id}
                            onClick={() => onCancel(inv)}
                          >
                            Cancel
                          </Button>
                        )}
                      </div>
                    )}
                  </TD>
                )}
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

// --- credit history ----------------------------------------------------------------

function referenceLabel(reference: string | null): { text: string; mono: boolean } {
  if (!reference) return { text: "—", mono: false };
  const invoice = /^invoice:(\d+)$/.exec(reference);
  if (invoice) return { text: `Invoice #${invoice[1]}`, mono: false };
  const search = /^search:(\d+)$/.exec(reference);
  if (search) return { text: `Trip #${search[1]}`, mono: false };
  const thread = /^thread:(.+)$/.exec(reference);
  if (thread) return { text: `Chat ${thread[1].replace(/-/g, "").slice(0, 8)}`, mono: true };
  return { text: reference, mono: false };
}

export function CreditHistoryTable({ transactions }: { transactions: CreditTransaction[] }) {
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader
          icon={History}
          title="Credit history"
          description={
            transactions.length >= 50
              ? "Your 50 most recent credit movements."
              : "Every credit added to or used from your balance."
          }
        />
      </div>
      {transactions.length === 0 ? (
        <EmptyState
          icon={History}
          title="No credit activity yet"
          description="Trial credits, purchases and usage from your AI planner are recorded here as they happen."
          className="pt-4"
        />
      ) : (
        <Table>
          <THead>
            <TH>Date</TH>
            <TH>Reason</TH>
            <TH>Reference</TH>
            <TH className="text-right">Change</TH>
            <TH className="text-right">Balance after</TH>
          </THead>
          <tbody>
            {transactions.map((tx) => {
              const ref = referenceLabel(tx.reference);
              return (
                <TR key={tx.id}>
                  <TD className="whitespace-nowrap text-muted">
                    <span title={formatDate(tx.created_at, { weekday: "short" })}>{formatDateTime(tx.created_at)}</span>
                  </TD>
                  <TD className="font-medium">{creditReasonLabel(tx.reason)}</TD>
                  <TD className="max-w-65 text-muted">
                    <p className={clsx("truncate", ref.mono && "font-mono text-xs")} title={tx.reference ?? undefined}>
                      {ref.text}
                    </p>
                  </TD>
                  <TD
                    className={clsx(
                      "whitespace-nowrap text-right font-semibold tabular-nums",
                      tx.delta > 0 ? "text-success" : tx.delta < 0 ? "text-danger" : "text-muted"
                    )}
                  >
                    {tx.delta > 0 ? "+" : tx.delta < 0 ? "−" : ""}
                    {formatNumber(Math.abs(tx.delta))}
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular-nums">{formatNumber(tx.balance_after)}</TD>
                </TR>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

// --- checkout confirmation ---------------------------------------------------------------

export function CheckoutModal({
  plan,
  agency,
  existingInvoice,
  stripeEnabled,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  plan: Plan | null;
  agency: Agency;
  existingInvoice: Invoice | undefined;
  /** Whether the platform has Stripe configured — changes both the copy
   * and what actually happens on confirm (redirect to pay by card vs.
   * create an invoice the team confirms manually). */
  stripeEnabled: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const subscription = plan ? plan.billing_type !== "credits" : false;
  const periodLabel = plan?.billing_type === "annual" ? "12 months" : "1 month";
  const periodEnd = agency.current_period_end;
  const extends_ = isFuture(periodEnd);

  return (
    <ConfirmModal
      open={plan !== null}
      onClose={onClose}
      title={plan ? (subscription ? `Choose ${plan.name}` : `Buy the ${plan.name}`) : ""}
      description={stripeEnabled ? "You'll pay securely by card on the next screen." : "Check the details — nothing is charged automatically."}
      confirmLabel={stripeEnabled ? "Continue to payment" : existingInvoice ? "Continue" : "Create invoice"}
      busy={busy}
      error={error}
      onConfirm={onConfirm}
    >
      {plan && (
        <>
          <div className="rounded-xl border border-border bg-background px-4 py-2">
            <KeyValue label="Plan">{plan.name}</KeyValue>
            <KeyValue label="Billing">
              {subscription ? `${BILLING_LABELS[plan.billing_type]} subscription` : "One-time credit pack"}
            </KeyValue>
            <KeyValue label="Price">
              <span className="tabular-nums">
                {formatMoney(plan.price_cents, plan.currency)}
                <span className="font-normal text-muted">{planPriceSuffix(plan.billing_type)}</span>
              </span>
            </KeyValue>
            <KeyValue label="Credits added on payment">
              <span className="tabular-nums text-success">+{formatNumber(plan.included_credits)}</span>
            </KeyValue>
          </div>

          {existingInvoice && (
            <Notice tone="info" title={`Invoice #${existingInvoice.id} is already awaiting payment`}>
              You&apos;ve already checked out this {subscription ? "plan" : "pack"}
              {stripeEnabled
                ? " — continuing takes you back to the same Stripe payment, picking up right where you left off."
                : ", so we won't create a second invoice — we'll keep the existing one open for payment."}
            </Notice>
          )}

          <div>
            <p className="mb-2 text-xs font-semibold text-foreground">What happens next</p>
            <ol className="space-y-2 text-xs leading-relaxed text-foreground/80">
              <li className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  1
                </span>
                <span>
                  {stripeEnabled
                    ? `You're taken to Stripe's secure checkout to pay ${formatMoney(plan.price_cents, plan.currency)} by card.`
                    : `We create an invoice for ${formatMoney(plan.price_cents, plan.currency)} marked "Awaiting payment".`}
                </span>
              </li>
              <li className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  2
                </span>
                <span>
                  {stripeEnabled
                    ? "Stripe confirms the payment automatically — if your connection drops mid-payment, Stripe still completes it and we pick up the confirmation the moment you're back."
                    : "The Plan To Travel team confirms your payment."}
                </span>
              </li>
              <li className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  3
                </span>
                <span>
                  The moment it&apos;s confirmed, {creditsLabel(plan.included_credits)} are added to your balance
                  {subscription
                    ? extends_
                      ? `, your plan is set to ${plan.name} and your current period (ending ${formatDate(periodEnd)}) is extended by ${periodLabel}.`
                      : `, and your ${plan.name} plan runs for ${periodLabel}.`
                    : "."}
                </span>
              </li>
            </ol>
          </div>
        </>
      )}
    </ConfirmModal>
  );
}
