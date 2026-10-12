"use client";

import clsx from "clsx";
import { History, Receipt, RotateCcw, XCircle } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, KeyValue, Notice, Table, TD, TH, THead, TR } from "@/components/ui";
import { InvoiceStatusBadge } from "@/components/dashboard/status";
import type { Agency, CreditTransaction, Invoice, Plan, RefundRequest } from "@/lib/b2bApi";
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
import { useLanguage } from "@/lib/i18n/LanguageProvider";

// --- invoices -----------------------------------------------------------------------

const REFUND_STATUS_META: Record<RefundRequest["status"], { label: string; tone: "warning" | "success" | "danger" | "info" | "neutral" }> = {
  pending: { label: "Refund pending", tone: "warning" },
  processing: { label: "Refund processing", tone: "info" },
  refunded: { label: "Refunded", tone: "success" },
  rejected: { label: "Refund declined", tone: "danger" },
  failed: { label: "Refund failed", tone: "danger" },
  cancelled: { label: "Refund cancelled", tone: "neutral" },
};

export function InvoicesTable({
  invoices,
  canManage,
  canPayOnline,
  payBusyId,
  refundRequestsByInvoice,
  refundEligible,
  onPayNow,
  onCancel,
  onRequestRefund,
  onBrowsePlans,
}: {
  invoices: Invoice[];
  canManage: boolean;
  /** Whether a real online checkout (Stripe or Paddle, whichever is
   * primary) is configured — shows "Pay now" on pending, agency-created
   * invoices instead of only "Cancel". */
  canPayOnline: boolean;
  /** The invoice id currently mid-checkout (for that row's button spinner), or null. */
  payBusyId: number | null;
  /** This agency's own refund requests, keyed by invoice id — a paid
   * invoice with one already on file shows its status instead of a second
   * "Request refund" button (only one open request per invoice at a time;
   * see the backend's partial unique index). */
  refundRequestsByInvoice: Map<number, RefundRequest>;
  /** Whether a super admin has enabled this agency for refunds at all — an
   * allowlist, off by default. Hides "Request refund" entirely (rather
   * than showing it and letting the request fail) when false. */
  refundEligible: boolean;
  onPayNow: (invoice: Invoice) => void;
  onCancel: (invoice: Invoice) => void;
  onRequestRefund: (invoice: Invoice) => void;
  onBrowsePlans: () => void;
}) {
  const { t } = useLanguage();
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader
          icon={Receipt}
          title={t("billing.invoices")}
          description={invoices.length >= 50 ? t("billing.invoices50") : t("billing.invoicesAll")}
        />
      </div>
      {invoices.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title={t("billing.noInvoicesTitle")}
          description={t("billing.noInvoicesBody")}
          action={
            <Button variant="secondary" onClick={onBrowsePlans}>
              {t("billing.browsePlans")}
            </Button>
          }
          className="pt-4"
        />
      ) : (
        <Table>
          <THead>
            <TH>{t("billing.colInvoice")}</TH>
            <TH>{t("billing.colDescription")}</TH>
            <TH className="text-right">{t("billing.colAmount")}</TH>
            <TH className="text-right">{t("billing.colCredits")}</TH>
            <TH>{t("leads.colStatus")}</TH>
            <TH>{t("billing.colCreated")}</TH>
            <TH>{t("billing.colPaid")}</TH>
            {canManage && (
              <TH className="text-right">
                <span className="sr-only">{t("billing.colActions")}</span>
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
                        {canPayOnline && (
                          <Button
                            size="sm"
                            loading={payBusyId === inv.id}
                            disabled={payBusyId !== null && payBusyId !== inv.id}
                            onClick={() => onPayNow(inv)}
                          >
                            {t("billing.payNow")}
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
                            {t("common.cancel")}
                          </Button>
                        )}
                      </div>
                    )}
                    {inv.status === "paid" &&
                      inv.source === "agency" &&
                      (() => {
                        const refund = refundRequestsByInvoice.get(inv.id);
                        if (!refund || refund.status === "rejected" || refund.status === "failed" || refund.status === "cancelled") {
                          // No "Request refund" button at all when this agency
                          // isn't enabled for refunds — not just disabled, since
                          // a disabled button invites a click into an error the
                          // agency can't do anything about. An existing refund's
                          // status (below) still shows regardless, since that's
                          // a historical record, not a new action being offered.
                          return refundEligible ? (
                            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => onRequestRefund(inv)}>
                              Request refund
                            </Button>
                          ) : null;
                        }
                        return (
                          <span title={refund.review_note ?? undefined}>
                            <Badge tone={REFUND_STATUS_META[refund.status].tone}>
                              {REFUND_STATUS_META[refund.status].label}
                            </Badge>
                          </span>
                        );
                      })()}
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
  const { t } = useLanguage();
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader
          icon={History}
          title={t("billing.creditHistory")}
          description={transactions.length >= 50 ? t("billing.creditHistory50") : t("billing.creditHistoryAll")}
        />
      </div>
      {transactions.length === 0 ? (
        <EmptyState
          icon={History}
          title={t("billing.noCreditActivityTitle")}
          description={t("billing.noCreditActivityBody")}
          className="pt-4"
        />
      ) : (
        <Table>
          <THead>
            <TH>{t("billing.colDate")}</TH>
            <TH>{t("billing.colReason")}</TH>
            <TH>{t("billing.colReference")}</TH>
            <TH className="text-right">{t("billing.colChange")}</TH>
            <TH className="text-right">{t("billing.colBalanceAfter")}</TH>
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
  canPayOnline,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  plan: Plan | null;
  agency: Agency;
  existingInvoice: Invoice | undefined;
  /** Whether a real online checkout (Stripe or Paddle, whichever is
   * primary) is configured — changes both the copy and what actually
   * happens on confirm (pay by card now vs. create an invoice the team
   * confirms manually). Deliberately gateway-neutral copy throughout this
   * modal — which processor is behind the scenes can change (Super Admin
   * setting) without this needing to branch on it. */
  canPayOnline: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useLanguage();
  const subscription = plan ? plan.billing_type !== "credits" : false;
  const periodLabel = plan?.billing_type === "annual" ? t("billing.months12") : t("billing.month1");
  const periodEnd = agency.current_period_end;
  const extends_ = isFuture(periodEnd);

  return (
    <ConfirmModal
      open={plan !== null}
      onClose={onClose}
      title={plan ? `${subscription ? t("billing.choose") : t("billing.buyThe")} ${plan.name}` : ""}
      description={canPayOnline ? t("billing.payOnNextScreen") : t("billing.checkDetails")}
      confirmLabel={canPayOnline ? t("billing.continueToPayment") : existingInvoice ? t("leadCapture.continue") : t("billing.createInvoice")}
      busy={busy}
      error={error}
      onConfirm={onConfirm}
    >
      {plan && (
        <>
          <div className="rounded-xl border border-border bg-background px-4 py-2">
            <KeyValue label={t("billing.plan")}>{plan.name}</KeyValue>
            <KeyValue label={t("billing.billingLabel")}>
              {subscription ? `${BILLING_LABELS[plan.billing_type]} ${t("billing.subscription")}` : t("billing.oneTimePack")}
            </KeyValue>
            <KeyValue label={t("billing.price")}>
              <span className="tabular-nums">
                {formatMoney(plan.price_cents, plan.currency)}
                <span className="font-normal text-muted">{planPriceSuffix(plan.billing_type)}</span>
              </span>
            </KeyValue>
            <KeyValue label={t("billing.creditsAddedOnPayment")}>
              <span className="tabular-nums text-success">+{formatNumber(plan.included_credits)}</span>
            </KeyValue>
          </div>

          {existingInvoice && (
            <Notice tone="info" title={`${t("billing.invoice")} #${existingInvoice.id} ${t("billing.awaitingPayment")}`}>
              {t("billing.alreadyCheckedOut")} {subscription ? t("billing.planWord") : t("billing.packWord")}
              {canPayOnline ? ` ${t("billing.continuingStripe")}` : ` ${t("billing.keepExistingOpen")}`}
            </Notice>
          )}

          <div>
            <p className="mb-2 text-xs font-semibold text-foreground">{t("billing.whatHappensNext")}</p>
            <ol className="space-y-2 text-xs leading-relaxed text-foreground/80">
              <li className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  1
                </span>
                <span>
                  {canPayOnline
                    ? `${t("billing.step1Stripe")} ${formatMoney(plan.price_cents, plan.currency)}.`
                    : `${t("billing.step1Manual")} ${formatMoney(plan.price_cents, plan.currency)} ${t("billing.markedAwaiting")}.`}
                </span>
              </li>
              <li className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  2
                </span>
                <span>{canPayOnline ? t("billing.step2Stripe") : t("billing.step2Manual")}</span>
              </li>
              <li className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-bold text-brand">
                  3
                </span>
                <span>
                  {t("billing.step3Prefix")} {creditsLabel(plan.included_credits)} {t("billing.step3Suffix")}
                  {subscription
                    ? extends_
                      ? `, ${t("billing.planSetTo")} ${plan.name} ${t("billing.andCurrentPeriod")} ${formatDate(periodEnd)}) ${t("billing.extendedBy")} ${periodLabel}.`
                      : `, ${t("billing.andYour")} ${plan.name} ${t("billing.planRunsFor")} ${periodLabel}.`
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
