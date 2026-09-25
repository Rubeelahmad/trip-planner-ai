"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import { Building2, Coins, FilePlus2, Info, Tags } from "lucide-react";
import { Badge, Button, ErrorNotice, Field, Input, Modal, Notice, Select, Skeleton, Tabs } from "@/components/ui";
import { AGENCY_STATUS_META } from "@/components/dashboard/status";
import { toast } from "@/components/ui/toast";
import { adminApi, type BillingType, type Invoice, type Plan } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { BILLING_LABELS, formatDate, formatMoney, formatNumber, planPriceSuffix } from "@/lib/format";
import { centsToInput, parseMoney, parseWhole } from "@/components/admin/ops/utils";

type Mode = "plan" | "custom";
type Errors = Partial<Record<"agency" | "plan" | "amount" | "credits" | "description" | "currency", string>>;

const DESCRIPTION_MAX = 300;
const BILLING_GROUPS: { type: BillingType; label: string }[] = [
  { type: "monthly", label: "Monthly subscriptions" },
  { type: "annual", label: "Annual subscriptions" },
  { type: "credits", label: "Credit packs" },
];

function planOptionLabel(p: Plan) {
  return `${p.name} — ${formatMoney(p.price_cents, p.currency)}${planPriceSuffix(p.billing_type)} · ${formatNumber(
    p.included_credits
  )} credits${p.is_active ? "" : " (hidden)"}`;
}

function periodNote(p: Plan) {
  if (p.billing_type === "monthly") return "Paying it starts or extends the agency's plan by one month.";
  if (p.billing_type === "annual") return "Paying it starts or extends the agency's plan by one year.";
  return "A one-time top-up — it doesn't change the agency's plan or billing period.";
}

export default function NewInvoiceModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (invoice: Invoice) => void;
}) {
  const agenciesQ = useApi(() => adminApi.agencies(), []);
  const plansQ = useApi(() => adminApi.plans(), []);
  const { run, busy, error } = useMutation(adminApi.createInvoice);

  const [agencyId, setAgencyId] = useState("");
  const [mode, setMode] = useState<Mode>("plan");
  const [planId, setPlanId] = useState("");
  const [planAmount, setPlanAmount] = useState("");
  const [planCredits, setPlanCredits] = useState("");
  const [planDescription, setPlanDescription] = useState("");
  const [customDescription, setCustomDescription] = useState("");
  const [customAmount, setCustomAmount] = useState("");
  const [customCredits, setCustomCredits] = useState("0");
  const [currency, setCurrency] = useState("USD");
  const [errors, setErrors] = useState<Errors>({});

  const ids = {
    agency: useId(),
    plan: useId(),
    planAmount: useId(),
    planCredits: useId(),
    planDescription: useId(),
    customDescription: useId(),
    customAmount: useId(),
    customCredits: useId(),
    currency: useId(),
  };

  const agencies = useMemo(
    () => [...(agenciesQ.data?.agencies ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [agenciesQ.data]
  );
  const plans = plansQ.data?.plans ?? [];
  const agency = agencies.find((a) => String(a.id) === agencyId) ?? null;
  const plan = plans.find((p) => String(p.id) === planId) ?? null;

  function clear(...keys: (keyof Errors)[]) {
    setErrors((e) => {
      const next = { ...e };
      for (const k of keys) delete next[k];
      return next;
    });
  }

  // What the invoice will look like, for the summary line and the request.
  const preview = (() => {
    if (mode === "plan") {
      if (!plan) return null;
      const amount = parseMoney(planAmount);
      const credits = parseWhole(planCredits);
      return {
        amountCents: amount.value ?? plan.price_cents,
        credits: credits.value ?? plan.included_credits,
        currency: plan.currency,
      };
    }
    const amount = parseMoney(customAmount);
    const credits = parseWhole(customCredits);
    if (amount.value === null) return null;
    return {
      amountCents: amount.value,
      credits: credits.value ?? 0,
      currency: /^[A-Za-z]{3}$/.test(currency.trim()) ? currency.trim().toUpperCase() : "USD",
    };
  })();

  async function submit() {
    const next: Errors = {};
    if (!agency) next.agency = "Choose the agency to invoice.";

    let body: Parameters<typeof adminApi.createInvoice>[0] | null = null;
    if (mode === "plan") {
      if (!plan) next.plan = "Choose a plan.";
      const amount = parseMoney(planAmount);
      const credits = parseWhole(planCredits);
      const description = planDescription.trim();
      if (amount.error) next.amount = amount.error;
      if (credits.error) next.credits = credits.error;
      if (description.length > DESCRIPTION_MAX) next.description = `Keep it under ${DESCRIPTION_MAX} characters.`;
      if (agency && plan && !amount.error && !credits.error && !next.description) {
        // The server's default description quotes the plan's own credit count,
        // so spell out an overridden one instead.
        const fallback =
          credits.value !== null && credits.value !== plan.included_credits
            ? `${plan.name} (${formatNumber(credits.value)} credits)`
            : null;
        body = {
          agency_id: agency.id,
          plan_id: plan.id,
          amount_cents: amount.value,
          credits: credits.value,
          description: description || fallback,
        };
      }
    } else {
      const description = customDescription.trim();
      const amount = parseMoney(customAmount);
      const credits = parseWhole(customCredits);
      const cur = currency.trim().toUpperCase();
      if (!description) next.description = "Describe what the invoice is for.";
      else if (description.length > DESCRIPTION_MAX) next.description = `Keep it under ${DESCRIPTION_MAX} characters.`;
      if (amount.error) next.amount = amount.error;
      else if (amount.value === null) next.amount = "Enter the amount to charge.";
      if (credits.error) next.credits = credits.error;
      if (!/^[A-Z]{3}$/.test(cur)) next.currency = "Use a 3-letter currency code, e.g. USD.";
      if (agency && Object.keys(next).length === 0) {
        body = {
          agency_id: agency.id,
          plan_id: null,
          description,
          amount_cents: amount.value,
          credits: credits.value ?? 0,
          currency: cur,
        };
      }
    }

    setErrors(next);
    if (Object.keys(next).length || !body) return;
    const invoice = await run(body);
    if (!invoice) return;
    toast.success(
      `Invoice #${invoice.id} created for ${invoice.agency_name} — ${formatMoney(invoice.amount_cents, invoice.currency)}.`
    );
    onCreated(invoice);
  }

  const loadingRefs = !agenciesQ.data || !plansQ.data;
  const refsError = agenciesQ.error || plansQ.error;

  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title="New invoice"
      description="Raise a pending invoice for an agency. Nothing changes until you mark it paid."
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon={FilePlus2} loading={busy} disabled={loadingRefs} onClick={submit}>
            Create invoice
          </Button>
        </>
      }
    >
      {refsError && (
        <div className="mb-4">
          <ErrorNotice
            message={refsError}
            onRetry={() => {
              agenciesQ.reload();
              plansQ.reload();
            }}
          />
        </div>
      )}

      {loadingRefs && !refsError ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading agencies and plans">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : loadingRefs ? null : (
        <div className="space-y-5">
          {/* Agency */}
          {agencies.length === 0 ? (
            <Notice tone="warning" icon={Building2} title="No agencies yet">
              Invoices are raised against an agency.{" "}
              <Link href="/admin/agencies" className="font-semibold underline underline-offset-2">
                Add or approve an agency
              </Link>{" "}
              first.
            </Notice>
          ) : (
            <Field
              label="Agency"
              htmlFor={ids.agency}
              error={errors.agency}
              hint={
                agency
                  ? `${agency.plan_name ? `On ${agency.plan_name}` : "No plan yet"}${
                      agency.current_period_end ? ` until ${formatDate(agency.current_period_end)}` : ""
                    } · ${formatNumber(agency.credits_balance)} credits in balance`
                  : undefined
              }
            >
              <Select
                id={ids.agency}
                value={agencyId}
                onChange={(e) => {
                  setAgencyId(e.target.value);
                  clear("agency");
                }}
                error={errors.agency}
              >
                <option value="">Select an agency…</option>
                {agencies.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.status !== "active" ? ` (${AGENCY_STATUS_META[a.status].label.toLowerCase()})` : ""}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {/* Mode */}
          <div>
            <p className="mb-1.5 text-xs font-semibold text-foreground/80">Invoice type</p>
            <Tabs<Mode>
              value={mode}
              onChange={(m) => {
                setMode(m);
                setErrors({});
              }}
              options={[
                { value: "plan", label: "From a plan" },
                { value: "custom", label: "Custom amount" },
              ]}
            />
          </div>

          {mode === "plan" ? (
            plans.length === 0 ? (
              <Notice tone="info" icon={Tags} title="No plans yet">
                <Link href="/admin/plans" className="font-semibold underline underline-offset-2">
                  Create a plan
                </Link>{" "}
                or switch to a custom amount.
              </Notice>
            ) : (
              <div className="space-y-4">
                <Field label="Plan" htmlFor={ids.plan} error={errors.plan}>
                  <Select
                    id={ids.plan}
                    value={planId}
                    onChange={(e) => {
                      setPlanId(e.target.value);
                      clear("plan", "amount", "credits");
                    }}
                    error={errors.plan}
                  >
                    <option value="">Select a plan…</option>
                    {BILLING_GROUPS.map((g) => {
                      const group = plans.filter((p) => p.billing_type === g.type);
                      if (group.length === 0) return null;
                      return (
                        <optgroup key={g.type} label={g.label}>
                          {group.map((p) => (
                            <option key={p.id} value={p.id}>
                              {planOptionLabel(p)}
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </Select>
                </Field>

                {plan && (
                  <div className="flex flex-col gap-3 rounded-xl border border-border bg-background p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold">{plan.name}</p>
                        <Badge tone={plan.billing_type === "credits" ? "info" : "brand"}>
                          {BILLING_LABELS[plan.billing_type]}
                        </Badge>
                        {!plan.is_active && <Badge tone="warning">Hidden from agencies</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-muted">{periodNote(plan)}</p>
                    </div>
                    <div className="shrink-0 text-left sm:text-right">
                      <p className="text-base font-bold tabular-nums">
                        {formatMoney(plan.price_cents, plan.currency)}
                        <span className="text-xs font-medium text-muted">{planPriceSuffix(plan.billing_type)}</span>
                      </p>
                      <p className="text-xs text-muted tabular-nums">
                        {formatNumber(plan.included_credits)} credits
                      </p>
                    </div>
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label={`Amount override (${plan?.currency ?? "USD"}, optional)`}
                    htmlFor={ids.planAmount}
                    error={errors.amount}
                    hint={plan ? `Leave empty to charge ${formatMoney(plan.price_cents, plan.currency)}.` : undefined}
                  >
                    <Input
                      id={ids.planAmount}
                      inputMode="decimal"
                      value={planAmount}
                      onChange={(e) => {
                        setPlanAmount(e.target.value);
                        clear("amount");
                      }}
                      placeholder={plan ? centsToInput(plan.price_cents) : "e.g. 149"}
                      error={errors.amount}
                    />
                  </Field>
                  <Field
                    label="Credits override (optional)"
                    htmlFor={ids.planCredits}
                    error={errors.credits}
                    hint={plan ? `Leave empty to grant ${formatNumber(plan.included_credits)}.` : undefined}
                  >
                    <Input
                      id={ids.planCredits}
                      inputMode="numeric"
                      value={planCredits}
                      onChange={(e) => {
                        setPlanCredits(e.target.value);
                        clear("credits");
                      }}
                      placeholder={plan ? String(plan.included_credits) : "e.g. 1500"}
                      error={errors.credits}
                    />
                  </Field>
                </div>
                <Field
                  label="Description (optional)"
                  htmlFor={ids.planDescription}
                  error={errors.description}
                  hint="Shown on the agency's invoice. Defaults to the plan name and its credits."
                >
                  <Input
                    id={ids.planDescription}
                    value={planDescription}
                    maxLength={DESCRIPTION_MAX + 50}
                    onChange={(e) => {
                      setPlanDescription(e.target.value);
                      clear("description");
                    }}
                    placeholder={plan ? `${plan.name} (${formatNumber(plan.included_credits)} credits)` : ""}
                    error={errors.description}
                  />
                </Field>
              </div>
            )
          ) : (
            <div className="space-y-4">
              <Field
                label="Description"
                htmlFor={ids.customDescription}
                error={errors.description}
                hint="Shown on the agency's invoice."
              >
                <Input
                  id={ids.customDescription}
                  value={customDescription}
                  maxLength={DESCRIPTION_MAX + 50}
                  onChange={(e) => {
                    setCustomDescription(e.target.value);
                    clear("description");
                  }}
                  placeholder="e.g. Peak-season credit top-up"
                  error={errors.description}
                  aria-required
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
                <Field label="Amount" htmlFor={ids.customAmount} error={errors.amount}>
                  <Input
                    id={ids.customAmount}
                    inputMode="decimal"
                    value={customAmount}
                    onChange={(e) => {
                      setCustomAmount(e.target.value);
                      clear("amount");
                    }}
                    placeholder="e.g. 250"
                    error={errors.amount}
                    aria-required
                  />
                </Field>
                <Field label="Credits to grant" htmlFor={ids.customCredits} error={errors.credits}>
                  <Input
                    id={ids.customCredits}
                    inputMode="numeric"
                    value={customCredits}
                    onChange={(e) => {
                      setCustomCredits(e.target.value);
                      clear("credits");
                    }}
                    placeholder="0"
                    error={errors.credits}
                  />
                </Field>
                <Field label="Currency" htmlFor={ids.currency} error={errors.currency}>
                  <Input
                    id={ids.currency}
                    value={currency}
                    maxLength={3}
                    onChange={(e) => {
                      setCurrency(e.target.value.toUpperCase());
                      clear("currency");
                    }}
                    className="uppercase"
                    error={errors.currency}
                  />
                </Field>
              </div>
            </div>
          )}

          {agency && preview && (
            <div className="flex items-start gap-2.5 rounded-xl bg-brand/6 px-3.5 py-3 text-xs leading-relaxed text-foreground/80">
              <Coins className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
              <p>
                Creates a pending invoice for{" "}
                <strong className="tabular-nums">{formatMoney(preview.amountCents, preview.currency)}</strong> to{" "}
                <strong>{agency.name}</strong>
                {preview.credits > 0 ? (
                  <>
                    {" "}
                    that grants <strong className="tabular-nums">{formatNumber(preview.credits)} credits</strong> once
                    paid
                  </>
                ) : (
                  " with no credits attached"
                )}
                . It appears on their billing page right away.
              </p>
            </div>
          )}

          <p className="flex items-start gap-2 text-[11px] text-muted">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            Payments are confirmed manually — mark the invoice paid once the money is received.
          </p>

          {error && <ErrorNotice message={error} />}
        </div>
      )}
    </Modal>
  );
}
