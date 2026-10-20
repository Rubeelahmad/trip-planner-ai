"use client";

import { useId, useState } from "react";
import clsx from "clsx";
import { Eye, Info, Save, Sparkles } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal, Notice, Select, Textarea, Toggle } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { adminApi, type BillingType, type Plan } from "@/lib/b2bApi";
import { centsToInput, formatPerCredit, parseMoney, parseWhole } from "@/components/admin/ops/utils";
import PlanCard from "./PlanCard";

const NAME_MIN = 2;
const NAME_MAX = 80;
const CODE_MAX = 60;
const DESCRIPTION_MAX = 500;
const FEATURES_MAX = 20;
const INT32 = { min: -2_147_483_648, max: 2_147_483_647 };

const BILLING_OPTIONS: { value: BillingType; label: string }[] = [
  { value: "monthly", label: "Monthly subscription" },
  { value: "annual", label: "Annual subscription" },
  { value: "credits", label: "One-time credit pack" },
];

interface FormState {
  code: string;
  /** Until the admin types a code, it's suggested from the name + billing type. */
  codeTouched: boolean;
  name: string;
  billing: BillingType;
  price: string;
  currency: string;
  credits: string;
  description: string;
  features: string;
  sortOrder: string;
  feeBps: string;
  seats: string;
  active: boolean;
}

type PlanValues = Omit<Plan, "id" | "created_at">;
type FieldKey = "code" | "name" | "price" | "currency" | "credits" | "description" | "features" | "sortOrder" | "feeBps" | "seats";
type Errors = Partial<Record<FieldKey, string>>;

function initialForm(plan: Plan | null, defaultSortOrder: number): FormState {
  if (!plan) {
    return {
      code: "",
      codeTouched: false,
      name: "",
      billing: "monthly",
      price: "",
      currency: "USD",
      credits: "",
      description: "",
      features: "",
      sortOrder: String(defaultSortOrder),
      feeBps: "",
      seats: "",
      active: true,
    };
  }
  return {
    code: plan.code,
    codeTouched: true,
    name: plan.name,
    billing: plan.billing_type,
    price: centsToInput(plan.price_cents),
    currency: plan.currency,
    credits: String(plan.included_credits),
    description: plan.description,
    features: plan.features.join("\n"),
    sortOrder: String(plan.sort_order),
    feeBps: plan.platform_fee_bps == null ? "" : String(plan.platform_fee_bps),
    seats: plan.max_team_seats == null ? "" : String(plan.max_team_seats),
    active: plan.is_active,
  };
}

function suggestCode(name: string, billing: BillingType): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!base) return "";
  const suffix = billing === "monthly" ? "monthly" : billing === "annual" ? "annual" : "pack";
  const code = base.split("-").includes(suffix) ? base : `${base}-${suffix}`;
  return code.slice(0, CODE_MAX).replace(/-+$/, "");
}

function featureLines(raw: string): string[] {
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Mirrors PlanCreate / PlanUpdate in app/platform/schemas.py. */
function validate(f: FormState, code: string, isCreate: boolean): { errors: Errors; values: PlanValues | null } {
  const errors: Errors = {};
  const name = f.name.trim();
  const currency = f.currency.trim().toUpperCase();
  const description = f.description.trim();
  const features = featureLines(f.features);
  const price = parseMoney(f.price);
  const credits = parseWhole(f.credits, { min: 0, max: 10_000_000 });
  const sort = parseWhole(f.sortOrder, INT32);
  const fee = f.feeBps.trim() === "" ? { value: null, error: undefined } : parseWhole(f.feeBps, { min: 0, max: 2000 });
  const seats = f.seats.trim() === "" ? { value: null, error: undefined } : parseWhole(f.seats, { min: 1, max: 1000 });

  if (isCreate) {
    if (code.length < 2 || code.length > CODE_MAX || !/^[a-z0-9-]+$/.test(code)) {
      errors.code = "Use 2–60 lowercase letters, digits or hyphens.";
    }
  }
  if (name.length < NAME_MIN || name.length > NAME_MAX) errors.name = `Use ${NAME_MIN}–${NAME_MAX} characters.`;
  if (price.error) errors.price = price.error;
  else if (price.value === null) errors.price = "Enter a price (0 for free).";
  if (!/^[A-Z]{3}$/.test(currency)) errors.currency = "3 letters, e.g. USD.";
  if (credits.error) errors.credits = credits.error;
  else if (credits.value === null) errors.credits = "Enter the credits included (0 is allowed).";
  if (description.length > DESCRIPTION_MAX) errors.description = `Keep it under ${DESCRIPTION_MAX} characters.`;
  if (features.length > FEATURES_MAX) errors.features = `Up to ${FEATURES_MAX} features — you have ${features.length}.`;
  if (sort.error) errors.sortOrder = sort.error;
  if (fee.error) errors.feeBps = fee.error;
  if (seats.error) errors.seats = seats.error;

  if (Object.keys(errors).length) return { errors, values: null };
  return {
    errors,
    values: {
      code,
      name,
      billing_type: f.billing,
      price_cents: price.value ?? 0,
      currency,
      included_credits: credits.value ?? 0,
      description,
      features,
      is_active: f.active,
      sort_order: sort.value ?? 0,
      platform_fee_bps: fee.value ?? null,
      max_team_seats: seats.value ?? null,
    },
  };
}

function diff(plan: Plan, v: PlanValues): Parameters<typeof adminApi.updatePlan>[1] {
  const out: Parameters<typeof adminApi.updatePlan>[1] = {};
  if (v.name !== plan.name) out.name = v.name;
  if (v.billing_type !== plan.billing_type) out.billing_type = v.billing_type;
  if (v.price_cents !== plan.price_cents) out.price_cents = v.price_cents;
  if (v.currency !== plan.currency) out.currency = v.currency;
  if (v.included_credits !== plan.included_credits) out.included_credits = v.included_credits;
  if (v.description !== plan.description) out.description = v.description;
  if (JSON.stringify(v.features) !== JSON.stringify(plan.features)) out.features = v.features;
  if (v.is_active !== plan.is_active) out.is_active = v.is_active;
  if (v.sort_order !== plan.sort_order) out.sort_order = v.sort_order;
  if (v.platform_fee_bps !== plan.platform_fee_bps) out.platform_fee_bps = v.platform_fee_bps;
  if (v.max_team_seats !== plan.max_team_seats) out.max_team_seats = v.max_team_seats;
  return out;
}

function Counter({ value, max, unit }: { value: number; max: number; unit?: string }) {
  return (
    <span className={clsx("font-normal tabular-nums", value > max ? "font-semibold text-danger" : "text-muted")}>
      {value}/{max}
      {unit ? ` ${unit}` : ""}
    </span>
  );
}

export default function PlanFormModal({
  plan,
  defaultSortOrder,
  onClose,
  onSaved,
}: {
  plan: Plan | null;
  defaultSortOrder: number;
  onClose: () => void;
  onSaved: (plan: Plan) => void;
}) {
  const isCreate = plan === null;
  const [form, setForm] = useState<FormState>(() => initialForm(plan, defaultSortOrder));
  const [showErrors, setShowErrors] = useState(false);
  const [codeTaken, setCodeTaken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const ids = {
    name: useId(),
    billing: useId(),
    code: useId(),
    price: useId(),
    currency: useId(),
    credits: useId(),
    sortOrder: useId(),
    feeBps: useId(),
    seats: useId(),
    description: useId(),
    features: useId(),
  };

  const code = isCreate ? (form.codeTouched ? form.code.trim() : suggestCode(form.name, form.billing)) : plan.code;
  const check = validate(form, code, isCreate);
  const errors: Errors = {
    ...(showErrors ? check.errors : {}),
    ...(codeTaken && codeTaken === code ? { code: "A plan with this code already exists — choose another." } : {}),
  };
  const changes = !isCreate && check.values ? diff(plan, check.values) : null;
  const unchanged = !!changes && Object.keys(changes).length === 0;
  const commercialChange =
    !!changes && (changes.price_cents !== undefined || changes.included_credits !== undefined || changes.currency !== undefined);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  // Live preview — lenient parsing so it updates while typing.
  const previewPrice = parseMoney(form.price).value ?? 0;
  const previewCredits = parseWhole(form.credits, { min: 0, max: 10_000_000 }).value ?? 0;
  const previewCurrency = /^[A-Za-z]{3}$/.test(form.currency.trim()) ? form.currency.trim().toUpperCase() : "USD";
  const perCredit = formatPerCredit(previewPrice, previewCredits, previewCurrency);
  const featureCount = featureLines(form.features).length;

  async function submit() {
    setShowErrors(true);
    setFormError(null);
    if (!check.values || (codeTaken && codeTaken === code)) return;
    if (!isCreate && unchanged) return;
    setBusy(true);
    try {
      let saved: Plan;
      if (isCreate) {
        saved = await adminApi.createPlan(check.values);
        toast.success(
          saved.is_active
            ? `“${saved.name}” created — agencies can choose it now.`
            : `“${saved.name}” created and hidden from agencies.`
        );
      } else {
        saved = await adminApi.updatePlan(plan.id, changes ?? {});
        toast.success(`“${saved.name}” saved.`);
      }
      setBusy(false);
      onSaved(saved);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status === 409) setCodeTaken(code);
      else setFormError(e instanceof Error ? e.message : "Couldn't save the plan.");
    }
  }

  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title={isCreate ? "New plan" : `Edit “${plan.name}”`}
      description={
        isCreate
          ? "Plans appear on every agency's billing page while they're active."
          : "Changes apply to invoices created from now on."
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon={isCreate ? Sparkles : Save} loading={busy} disabled={!isCreate && unchanged} onClick={submit}>
            {isCreate ? "Create plan" : unchanged ? "No changes" : "Save changes"}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-6 md:grid-cols-[minmax(0,1fr)_236px]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        noValidate
      >
        <div className="min-w-0 space-y-4">
          <Field label="Plan name" htmlFor={ids.name} error={errors.name}>
            <Input
              id={ids.name}
              value={form.name}
              maxLength={NAME_MAX + 20}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. Growth"
              error={errors.name}
              autoFocus
            />
          </Field>

          <Field label="Billing type" htmlFor={ids.billing}>
            <Select
              id={ids.billing}
              value={form.billing}
              onChange={(e) => set("billing", e.target.value as BillingType)}
            >
              {BILLING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>

          {isCreate ? (
            <Field
              label="Code"
              htmlFor={ids.code}
              error={errors.code}
              hint={
                form.codeTouched
                  ? "Lowercase letters, digits and hyphens. Can't be changed later."
                  : "Suggested from the name — edit it if you like. Can't be changed later."
              }
            >
              <Input
                id={ids.code}
                value={code}
                maxLength={CODE_MAX}
                onChange={(e) =>
                  setForm((f) => ({ ...f, code: e.target.value.toLowerCase().replace(/\s+/g, "-"), codeTouched: true }))
                }
                placeholder="growth-monthly"
                className="font-mono"
                error={errors.code}
                spellCheck={false}
                autoCapitalize="off"
              />
            </Field>
          ) : (
            <div>
              <p className="mb-1.5 text-xs font-semibold text-foreground/80">Code</p>
              <p className="rounded-xl border border-border bg-foreground/5 px-3 py-2.5 font-mono text-xs text-muted">
                {plan.code}
              </p>
              <p className="mt-1 text-[11px] text-muted">Codes are permanent once a plan exists.</p>
            </div>
          )}

          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
            <Field label="Price" htmlFor={ids.price} error={errors.price}>
              <Input
                id={ids.price}
                inputMode="decimal"
                value={form.price}
                onChange={(e) => set("price", e.target.value)}
                placeholder="149"
                error={errors.price}
              />
            </Field>
            <Field label="Currency" htmlFor={ids.currency} error={errors.currency}>
              <Input
                id={ids.currency}
                value={form.currency}
                maxLength={3}
                onChange={(e) => set("currency", e.target.value.toUpperCase())}
                className="uppercase"
                error={errors.currency}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Included credits"
              htmlFor={ids.credits}
              error={errors.credits}
              hint={
                !errors.credits && form.billing !== "credits"
                  ? `Granted each ${form.billing === "monthly" ? "month" : "year"} it's paid.`
                  : undefined
              }
            >
              <Input
                id={ids.credits}
                inputMode="numeric"
                value={form.credits}
                onChange={(e) => set("credits", e.target.value)}
                placeholder="1500"
                error={errors.credits}
              />
            </Field>
            <Field label="Sort order" htmlFor={ids.sortOrder} error={errors.sortOrder} hint="Lower shows first.">
              <Input
                id={ids.sortOrder}
                inputMode="numeric"
                value={form.sortOrder}
                onChange={(e) => set("sortOrder", e.target.value)}
                error={errors.sortOrder}
              />
            </Field>
            <Field label="Platform fee (bps)" htmlFor={ids.feeBps} error={errors.feeBps} hint="Fee on bookings. 150 = 1.5 %. Empty = the global default.">
              <Input
                id={ids.feeBps}
                inputMode="numeric"
                value={form.feeBps}
                onChange={(e) => set("feeBps", e.target.value)}
                placeholder="100"
                error={errors.feeBps}
              />
            </Field>
            <Field label="Team seats" htmlFor={ids.seats} error={errors.seats} hint="Most active team members. Empty = unlimited.">
              <Input
                id={ids.seats}
                inputMode="numeric"
                value={form.seats}
                onChange={(e) => set("seats", e.target.value)}
                placeholder="5"
                error={errors.seats}
              />
            </Field>
          </div>

          <Field
            label={
              <span className="flex items-center justify-between gap-2">
                <span>Description</span>
                <Counter value={form.description.trim().length} max={DESCRIPTION_MAX} />
              </span>
            }
            htmlFor={ids.description}
            error={errors.description}
          >
            <Textarea
              id={ids.description}
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder="Who is this plan for?"
              rows={2}
              error={errors.description}
            />
          </Field>

          <Field
            label={
              <span className="flex items-center justify-between gap-2">
                <span>Features</span>
                <Counter value={featureCount} max={FEATURES_MAX} unit="lines" />
              </span>
            }
            htmlFor={ids.features}
            error={errors.features}
            hint="One per line — shown as a checklist. Only list what the product actually does."
          >
            <Textarea
              id={ids.features}
              value={form.features}
              onChange={(e) => set("features", e.target.value)}
              placeholder={"1,500 credits every month\nItinerary PDFs with lead capture"}
              rows={5}
              error={errors.features}
            />
          </Field>

          <div className="rounded-xl border border-border bg-background px-3.5 py-3">
            <Toggle
              checked={form.active}
              onChange={(v) => set("active", v)}
              label={
                <span>
                  <span className="font-semibold">Visible to agencies</span>
                  <span className="block text-[11px] text-muted">
                    {form.active
                      ? "Shown on agencies' billing page for checkout."
                      : "Hidden from checkout. You can still invoice it manually."}
                  </span>
                </span>
              }
            />
          </div>

          {commercialChange && (
            <Notice tone="info" icon={Info}>
              Existing invoices keep their amounts and credits — the new values apply to invoices created from now
              on.
            </Notice>
          )}
          {changes?.billing_type !== undefined && (
            <Notice tone="warning" icon={Info}>
              Changing the billing type also changes how <strong>pending</strong> invoices for this plan extend an
              agency&apos;s period when they&apos;re marked paid.
            </Notice>
          )}

          {formError && <ErrorNotice message={formError} />}
          <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
        </div>

        <aside className="md:sticky md:top-0 md:self-start" aria-label="Live preview">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
            <Eye className="h-3.5 w-3.5" aria-hidden />
            Live preview
          </p>
          <PlanCard
            plan={{
              name: form.name.trim(),
              billing_type: form.billing,
              price_cents: previewPrice,
              currency: previewCurrency,
              included_credits: previewCredits,
              description: form.description.trim(),
              features: featureLines(form.features),
              is_active: form.active,
            }}
          />
          <div className="mt-3 rounded-xl border border-border bg-background px-3 py-2.5 text-xs">
            <p className="text-muted">Cost per credit</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums">
              {perCredit ? (previewPrice === 0 ? "Free" : perCredit) : "—"}
            </p>
          </div>
        </aside>
      </form>
    </Modal>
  );
}
