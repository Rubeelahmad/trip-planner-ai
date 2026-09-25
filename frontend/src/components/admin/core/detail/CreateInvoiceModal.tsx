"use client";

import { useState } from "react";
import { Receipt } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal, Select, Tabs } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, type Agency, type Plan } from "@/lib/b2bApi";
import { BILLING_LABELS, formatMoney, formatNumber, planPriceSuffix } from "@/lib/format";
import { parseMoneyToCents, parseWholeNumber, plural } from "../utils";

const MAX_CENTS = 100_000_000;
const MAX_CREDITS = 10_000_000;

type Mode = "plan" | "custom";

interface Errors {
  plan?: string;
  amount?: string;
  credits?: string;
  description?: string;
  currency?: string;
}

function periodFor(billing: Plan["billing_type"] | null | undefined): string | null {
  return billing === "monthly" ? "one month" : billing === "annual" ? "one year" : null;
}

export default function CreateInvoiceModal({
  agency,
  plans,
  open,
  onClose,
  onDone,
}: {
  agency: Agency;
  plans: Plan[];
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const defaultPlanId = String(agency.plan_id ?? plans.find((p) => p.is_active)?.id ?? "");
  const [mode, setMode] = useState<Mode>(plans.length ? "plan" : "custom");
  const [planId, setPlanId] = useState(defaultPlanId);
  const [amount, setAmount] = useState("");
  const [credits, setCredits] = useState("");
  const [description, setDescription] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [errors, setErrors] = useState<Errors>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const plan = plans.find((p) => String(p.id) === planId) ?? null;
  const amountCents = amount.trim() ? parseMoneyToCents(amount) : null;
  const creditsN = credits.trim() ? parseWholeNumber(credits) : null;

  // What the invoice will look like, for the summary line.
  const preview =
    mode === "plan"
      ? plan
        ? {
            amount: amountCents ?? plan.price_cents,
            currency: plan.currency,
            credits: creditsN ?? plan.included_credits,
            period: periodFor(plan.billing_type),
          }
        : null
      : amountCents !== null
        ? { amount: amountCents, currency: currency.trim().toUpperCase() || "USD", credits: creditsN ?? 0, period: null }
        : null;

  function clearError(key: keyof Errors) {
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  function validate(): Errors {
    const e: Errors = {};
    if (amount.trim() && (amountCents === null || amountCents > MAX_CENTS))
      e.amount = "Enter an amount like 149 or 149.50 (up to 1,000,000).";
    if (credits.trim() && (creditsN === null || creditsN > MAX_CREDITS))
      e.credits = `Enter a whole number of credits (up to ${formatNumber(MAX_CREDITS)}).`;
    if (mode === "plan") {
      if (!plan) e.plan = "Choose a plan.";
    } else {
      const d = description.trim();
      if (!d) e.description = "Describe what this invoice is for.";
      else if (d.length > 300) e.description = "Keep the description to 300 characters or fewer.";
      if (!amount.trim()) e.amount = "Enter the amount to invoice.";
      if (!/^[A-Za-z]{3}$/.test(currency.trim())) e.currency = "Use a 3-letter code, like USD.";
    }
    return e;
  }

  function close() {
    if (busy) return;
    setMode(plans.length ? "plan" : "custom");
    setPlanId(defaultPlanId);
    setAmount("");
    setCredits("");
    setDescription("");
    setCurrency("USD");
    setErrors({});
    setApiError(null);
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    setApiError(null);
    if (Object.values(found).some(Boolean)) return;
    setBusy(true);
    try {
      const invoice =
        mode === "plan" && plan
          ? await adminApi.createInvoice({
              agency_id: agency.id,
              plan_id: plan.id,
              amount_cents: amountCents ?? undefined,
              credits: creditsN ?? undefined,
            })
          : await adminApi.createInvoice({
              agency_id: agency.id,
              plan_id: null,
              description: description.trim(),
              amount_cents: amountCents,
              credits: creditsN ?? 0,
              currency: currency.trim().toUpperCase(),
            });
      toast.success(`Invoice #${invoice.id} created — awaiting payment`);
      setBusy(false);
      onDone();
      close();
    } catch (err) {
      setBusy(false);
      setApiError(err instanceof Error ? err.message : "Could not create the invoice.");
    }
  }

  const sortedPlans = [...plans].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);

  return (
    <Modal
      open={open}
      onClose={close}
      title="Create invoice"
      description={`Bill ${agency.name}. Credits and plan period are applied only when you mark it paid.`}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="create-invoice-form" loading={busy} icon={Receipt}>
            Create invoice
          </Button>
        </>
      }
    >
      <form id="create-invoice-form" onSubmit={submit} noValidate className="space-y-5">
        {apiError && <ErrorNotice message={apiError} />}
        <Tabs
          value={mode}
          onChange={(m) => {
            setMode(m);
            setErrors({});
          }}
          options={[
            { value: "plan", label: "From a plan" },
            { value: "custom", label: "Custom" },
          ]}
        />

        {mode === "plan" ? (
          <>
            {plans.length === 0 ? (
              <p className="rounded-xl border border-border bg-background/60 p-3 text-xs text-muted">
                There are no pricing plans yet. Create one under Plans &amp; pricing, or use a custom invoice.
              </p>
            ) : (
              <Field label="Plan" htmlFor="inv-plan" error={errors.plan}>
                <Select
                  id="inv-plan"
                  value={planId}
                  onChange={(e) => {
                    setPlanId(e.target.value);
                    clearError("plan");
                  }}
                  error={errors.plan}
                >
                  <option value="" disabled>
                    Choose a plan…
                  </option>
                  {sortedPlans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {`${p.name} — ${formatMoney(p.price_cents, p.currency)}${planPriceSuffix(p.billing_type)} · ${formatNumber(p.included_credits)} credits${p.is_active ? "" : " (inactive)"}`}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={`Override amount (${plan?.currency ?? "USD"})`}
                htmlFor="inv-amount"
                error={errors.amount}
                hint={plan ? `Default ${formatMoney(plan.price_cents, plan.currency)}` : "Optional"}
              >
                <Input
                  id="inv-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    clearError("amount");
                  }}
                  error={errors.amount}
                  placeholder={plan ? String(plan.price_cents / 100) : ""}
                  className="tabular-nums"
                />
              </Field>
              <Field
                label="Override credits"
                htmlFor="inv-credits"
                error={errors.credits}
                hint={plan ? `Default ${formatNumber(plan.included_credits)}` : "Optional"}
              >
                <Input
                  id="inv-credits"
                  inputMode="numeric"
                  value={credits}
                  onChange={(e) => {
                    setCredits(e.target.value);
                    clearError("credits");
                  }}
                  error={errors.credits}
                  placeholder={plan ? String(plan.included_credits) : ""}
                  className="tabular-nums"
                />
              </Field>
            </div>
          </>
        ) : (
          <>
            <Field label="Description" htmlFor="inv-description" error={errors.description}>
              <Input
                id="inv-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  clearError("description");
                }}
                error={errors.description}
                maxLength={300}
                placeholder="e.g. 1,000 extra credits — peak season top-up"
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-[1fr_1fr_96px]">
              <Field label="Amount" htmlFor="inv-custom-amount" error={errors.amount}>
                <Input
                  id="inv-custom-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    clearError("amount");
                  }}
                  error={errors.amount}
                  placeholder="0.00"
                  className="tabular-nums"
                />
              </Field>
              <Field label="Credits granted" htmlFor="inv-custom-credits" error={errors.credits} hint="Optional">
                <Input
                  id="inv-custom-credits"
                  inputMode="numeric"
                  value={credits}
                  onChange={(e) => {
                    setCredits(e.target.value);
                    clearError("credits");
                  }}
                  error={errors.credits}
                  placeholder="0"
                  className="tabular-nums"
                />
              </Field>
              <Field label="Currency" htmlFor="inv-currency" error={errors.currency}>
                <Input
                  id="inv-currency"
                  value={currency}
                  onChange={(e) => {
                    setCurrency(e.target.value.toUpperCase());
                    clearError("currency");
                  }}
                  error={errors.currency}
                  maxLength={3}
                  className="uppercase"
                />
              </Field>
            </div>
          </>
        )}

        {preview && (
          <div className="rounded-xl border border-border bg-background/60 p-4 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-muted">Invoice total</span>
              <span className="text-lg font-bold tabular-nums">{formatMoney(preview.amount, preview.currency)}</span>
            </div>
            <p className="mt-1 text-xs text-muted">
              When marked paid: grants {plural(preview.credits, "credit")}
              {preview.period && plan
                ? ` and sets/extends their ${plan.name} (${BILLING_LABELS[plan.billing_type].toLowerCase()}) period by ${preview.period}`
                : ""}
              .
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}
