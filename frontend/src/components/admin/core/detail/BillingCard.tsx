"use client";

import { useState } from "react";
import { BadgeCheck, CircleX, CreditCard, Plus, Receipt, Tags, XCircle } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  Select,
  Skeleton,
  Table,
  TD,
  TH,
  THead,
  TR,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { InvoiceStatusBadge } from "@/components/dashboard/status";
import { adminApi, type Agency, type Invoice, type Plan } from "@/lib/b2bApi";
import { BILLING_LABELS, formatDate, formatDateTime, formatMoney, formatNumber, planPriceSuffix, timeAgo } from "@/lib/format";
import type { ConfirmSpec } from "../shared";
import { isFuture, plural } from "../utils";
import CreateInvoiceModal from "./CreateInvoiceModal";

function markPaidSpec(invoice: Invoice, agencyName: string, onDone: () => void): ConfirmSpec {
  const period =
    invoice.plan_billing_type === "monthly" ? "one month" : invoice.plan_billing_type === "annual" ? "one year" : null;
  const amount = formatMoney(invoice.amount_cents, invoice.currency);
  return {
    title: `Mark invoice #${invoice.id} as paid?`,
    icon: BadgeCheck,
    tone: "success",
    confirmLabel: `Mark paid · ${amount}`,
    body: (
      <>
        <p>
          {invoice.credits > 0 ? (
            <>
              Grants <strong className="text-foreground">{plural(invoice.credits, "credit")}</strong> to {agencyName}
            </>
          ) : (
            <>Records the payment for {agencyName} (no credits attached)</>
          )}
          {period && invoice.plan_name ? (
            <>
              {" "}
              and sets/extends their <strong className="text-foreground">{invoice.plan_name}</strong> plan period by{" "}
              {period}
            </>
          ) : null}
          .
        </p>
        <p className="mt-2">
          Only do this once you&apos;ve received <strong className="text-foreground">{amount}</strong> — it
          can&apos;t be undone.
        </p>
      </>
    ),
    run: async () => {
      const paid = await adminApi.markPaid(invoice.id);
      toast.success(
        paid.credits > 0
          ? `Invoice #${paid.id} marked paid — ${plural(paid.credits, "credit")} granted`
          : `Invoice #${paid.id} marked paid`
      );
      onDone();
    },
  };
}

function cancelSpec(invoice: Invoice, onDone: () => void): ConfirmSpec {
  return {
    title: `Cancel invoice #${invoice.id}?`,
    icon: CircleX,
    tone: "danger",
    confirmLabel: "Cancel invoice",
    body: (
      <p>
        {invoice.description} ({formatMoney(invoice.amount_cents, invoice.currency)}) is voided and can no longer be
        paid. No credits are granted and their plan isn&apos;t changed.
      </p>
    ),
    run: async () => {
      await adminApi.cancelInvoice(invoice.id);
      toast.success(`Invoice #${invoice.id} cancelled`);
      onDone();
    },
  };
}

function removePlanSpec(agency: Agency, onDone: () => void): ConfirmSpec {
  return {
    title: `Remove ${agency.plan_name ?? "the plan"}?`,
    icon: XCircle,
    tone: "danger",
    confirmLabel: "Remove plan",
    body: (
      <p>
        {agency.name}&apos;s plan and paid-through date are cleared, so it no longer counts towards MRR. Credits
        they already have are kept, and paid invoices aren&apos;t refunded.
      </p>
    ),
    run: async () => {
      await adminApi.updateAgency(agency.id, { clear_plan: true });
      toast.success("Plan removed");
      onDone();
    },
  };
}

export default function BillingCard({
  agency,
  invoices,
  plans,
  plansError,
  onRetryPlans,
  onConfirm,
  onChanged,
}: {
  agency: Agency;
  invoices: Invoice[];
  plans: Plan[] | undefined;
  plansError: string | null;
  onRetryPlans: () => void;
  onConfirm: (spec: ConfirmSpec) => void;
  onChanged: () => void;
}) {
  const [selected, setSelected] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);

  const sortedPlans = [...(plans ?? [])].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const currentPlan = sortedPlans.find((p) => p.id === agency.plan_id) ?? null;
  const periodEnd = agency.current_period_end;
  const periodActive = isFuture(periodEnd);
  const selectedPlan = sortedPlans.find((p) => String(p.id) === selected) ?? null;

  async function assign() {
    if (!selectedPlan) return;
    setAssigning(true);
    try {
      await adminApi.updateAgency(agency.id, { plan_id: selectedPlan.id });
      toast.success(`Plan set to ${selectedPlan.name}`);
      setSelected("");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not assign the plan.");
    } finally {
      setAssigning(false);
    }
  }

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="px-5 pt-5">
        <CardHeader icon={CreditCard} title="Plan & billing" description="Their subscription, and every invoice raised for them" />

        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-border bg-background/60 p-4">
            <p className="text-xs font-semibold text-muted">Current plan</p>
            {agency.plan_name ? (
              <>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <p className="text-lg font-bold">{agency.plan_name}</p>
                  {agency.plan_billing_type && <Badge tone="brand">{BILLING_LABELS[agency.plan_billing_type]}</Badge>}
                </div>
                {currentPlan && (
                  <p className="text-xs text-muted tabular-nums">
                    {formatMoney(currentPlan.price_cents, currentPlan.currency)}
                    {planPriceSuffix(currentPlan.billing_type)} · {formatNumber(currentPlan.included_credits)} credits
                  </p>
                )}
              </>
            ) : (
              <p className="mt-1 text-lg font-bold text-muted">No plan</p>
            )}
            <p className="mt-3 text-xs">
              {periodEnd ? (
                periodActive ? (
                  <span className="font-medium text-success" title={formatDateTime(periodEnd)}>
                    Paid through {formatDate(periodEnd)}
                  </span>
                ) : (
                  <span className="font-medium text-warning" title={formatDateTime(periodEnd)}>
                    Period ended {formatDate(periodEnd)}
                  </span>
                )
              ) : (
                <span className="text-muted">No paid period on record</span>
              )}
            </p>
            {agency.plan_id && (
              <button
                type="button"
                onClick={() => onConfirm(removePlanSpec(agency, onChanged))}
                className="mt-3 text-xs font-semibold text-danger hover:underline"
              >
                Remove plan
              </button>
            )}
          </div>

          <div className="rounded-2xl border border-border p-4">
            {plansError ? (
              <ErrorNotice message={plansError} onRetry={onRetryPlans} />
            ) : !plans ? (
              <div className="space-y-2">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-10 w-full rounded-xl" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            ) : (
              <Field
                label="Assign plan"
                htmlFor="assign-plan"
                hint="Changes the plan on record only — it doesn't bill them or add credits. Create an invoice to charge for it."
              >
                <div className="flex gap-2">
                  <Select
                    id="assign-plan"
                    value={selected}
                    onChange={(e) => setSelected(e.target.value)}
                    className="min-w-0 flex-1"
                    disabled={sortedPlans.length === 0}
                  >
                    <option value="">{sortedPlans.length ? "Choose a plan…" : "No plans yet"}</option>
                    {sortedPlans.map((p) => (
                      <option key={p.id} value={p.id} disabled={p.id === agency.plan_id}>
                        {`${p.name} — ${formatMoney(p.price_cents, p.currency)}${planPriceSuffix(p.billing_type)}${
                          p.is_active ? "" : " (inactive)"
                        }${p.id === agency.plan_id ? " · current" : ""}`}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="secondary"
                    icon={Tags}
                    className="h-10"
                    onClick={assign}
                    loading={assigning}
                    disabled={!selectedPlan}
                  >
                    Assign
                  </Button>
                </div>
              </Field>
            )}
          </div>
        </div>

        <div className="mb-2 mt-6 flex items-center justify-between gap-3">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted">Invoices</h4>
          <Button size="sm" icon={Plus} onClick={() => setInvoiceOpen(true)} disabled={!plans && !plansError}>
            Create invoice
          </Button>
        </div>
      </div>

      {invoices.length === 0 ? (
        <EmptyState
          icon={Receipt}
          className="py-10"
          title="No invoices yet"
          description="Invoices appear here when they check out a plan, or when you raise one for them."
          action={
            <Button size="sm" variant="secondary" icon={Plus} onClick={() => setInvoiceOpen(true)} disabled={!plans && !plansError}>
              Create invoice
            </Button>
          }
        />
      ) : (
        <Table>
          <THead>
            <TH>Invoice</TH>
            <TH>Created</TH>
            <TH className="text-right">Amount</TH>
            <TH className="text-right">Credits</TH>
            <TH>Status</TH>
            <TH>
              <span className="sr-only">Actions</span>
            </TH>
          </THead>
          <tbody>
            {invoices.map((inv) => (
              <TR key={inv.id}>
                <TD>
                  <p className="font-semibold">#{inv.id}</p>
                  <p className="max-w-60 truncate text-xs text-muted" title={inv.description}>
                    {inv.description}
                  </p>
                </TD>
                <TD>
                  <span className="whitespace-nowrap text-xs text-muted" title={formatDateTime(inv.created_at)}>
                    {timeAgo(inv.created_at)}
                  </span>
                </TD>
                <TD className="text-right font-semibold tabular-nums">{formatMoney(inv.amount_cents, inv.currency)}</TD>
                <TD className="text-right tabular-nums">{formatNumber(inv.credits)}</TD>
                <TD>
                  <InvoiceStatusBadge status={inv.status} />
                  {inv.paid_at && (
                    <p className="mt-1 text-[11px] text-muted" title={formatDateTime(inv.paid_at)}>
                      {formatDate(inv.paid_at)}
                    </p>
                  )}
                </TD>
                <TD className="text-right">
                  {inv.status === "pending" && (
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="success"
                        icon={BadgeCheck}
                        onClick={() => onConfirm(markPaidSpec(inv, agency.name, onChanged))}
                      >
                        Mark paid
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => onConfirm(cancelSpec(inv, onChanged))}>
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

      {(plans || plansError) && (
        <CreateInvoiceModal
          key={sortedPlans.length}
          agency={agency}
          plans={sortedPlans}
          open={invoiceOpen}
          onClose={() => setInvoiceOpen(false)}
          onDone={onChanged}
        />
      )}
    </Card>
  );
}
