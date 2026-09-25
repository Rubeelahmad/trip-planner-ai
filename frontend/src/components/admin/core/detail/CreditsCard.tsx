"use client";

import { useState } from "react";
import clsx from "clsx";
import { ArrowRight, Coins, Minus, Plus, SlidersHorizontal } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Table,
  Tabs,
  TD,
  TH,
  THead,
  TR,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, type Agency, type CreditTransaction } from "@/lib/b2bApi";
import { creditReasonLabel, formatDateTime, formatNumber, timeAgo } from "@/lib/format";
import { formatReference, parseWholeNumber, plural } from "../utils";

const MAX_ADJUST = 1_000_000;
const QUICK_AMOUNTS = [25, 50, 100, 500];

type Mode = "grant" | "deduct";

function AdjustCreditsModal({
  agency,
  open,
  onClose,
  onDone,
}: {
  agency: Agency;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<Mode>("grant");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; reason?: string }>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const balance = agency.credits_balance;
  const n = parseWholeNumber(amount);
  const delta = n ? (mode === "grant" ? n : -n) : 0;
  const next = balance + delta;

  function validate(): typeof errors {
    const e: typeof errors = {};
    if (n === null || n <= 0) e.amount = "Enter a whole number of credits greater than zero.";
    else if (n > MAX_ADJUST) e.amount = `You can adjust at most ${formatNumber(MAX_ADJUST)} credits at a time.`;
    else if (mode === "deduct" && n > balance)
      e.amount = `They only have ${plural(balance, "credit")} — you can deduct at most ${formatNumber(balance)}.`;
    const r = reason.trim();
    if (r.length < 3) e.reason = "Give a reason of at least 3 characters — it's saved in the ledger.";
    else if (r.length > 200) e.reason = "Keep the reason to 200 characters or fewer.";
    return e;
  }

  function close() {
    if (busy) return;
    setMode("grant");
    setAmount("");
    setReason("");
    setErrors({});
    setApiError(null);
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    setApiError(null);
    if (found.amount || found.reason || n === null) return;
    setBusy(true);
    try {
      const res = await adminApi.adjustCredits(agency.id, delta, reason.trim());
      toast.success(
        `${mode === "grant" ? "Granted" : "Deducted"} ${plural(n, "credit")} — new balance ${formatNumber(res.agency.credits_balance)}`
      );
      setBusy(false);
      onDone();
      close();
    } catch (err) {
      setBusy(false);
      setApiError(err instanceof Error ? err.message : "Could not adjust credits.");
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Adjust credits"
      description={`Manually grant or deduct credits for ${agency.name}. Every change is recorded in their ledger.`}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="adjust-credits-form"
            loading={busy}
            variant={mode === "grant" ? "primary" : "danger"}
            icon={mode === "grant" ? Plus : Minus}
          >
            {n ? `${mode === "grant" ? "Grant" : "Deduct"} ${plural(n, "credit")}` : mode === "grant" ? "Grant credits" : "Deduct credits"}
          </Button>
        </>
      }
    >
      <form id="adjust-credits-form" onSubmit={submit} noValidate className="space-y-5">
        {apiError && <ErrorNotice message={apiError} />}
        <Tabs
          value={mode}
          onChange={(m) => {
            setMode(m);
            setErrors((e) => ({ ...e, amount: undefined }));
          }}
          options={[
            { value: "grant", label: "Grant" },
            { value: "deduct", label: "Deduct" },
          ]}
        />

        <Field label="Credits" htmlFor="adjust-amount" error={errors.amount}>
          <Input
            id="adjust-amount"
            inputMode="numeric"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              if (errors.amount) setErrors((x) => ({ ...x, amount: undefined }));
            }}
            error={errors.amount}
            placeholder="0"
            className="tabular-nums"
            autoFocus
          />
        </Field>
        {mode === "grant" && (
          <div className="-mt-3 flex flex-wrap gap-1.5" aria-label="Quick amounts">
            {QUICK_AMOUNTS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => {
                  setAmount(String(q));
                  setErrors((x) => ({ ...x, amount: undefined }));
                }}
                className={clsx(
                  "rounded-lg border px-2.5 py-1 text-xs font-semibold tabular-nums transition",
                  n === q ? "border-brand bg-brand/10 text-brand" : "border-border text-muted hover:border-brand/40 hover:text-foreground"
                )}
              >
                +{q}
              </button>
            ))}
          </div>
        )}

        <Field
          label="Reason"
          htmlFor="adjust-reason"
          error={errors.reason}
          hint="Saved in the ledger together with your email, so the agency and your team can see why."
        >
          <Input
            id="adjust-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (errors.reason) setErrors((x) => ({ ...x, reason: undefined }));
            }}
            error={errors.reason}
            maxLength={200}
            placeholder={mode === "grant" ? "e.g. Goodwill top-up after a failed search" : "e.g. Correcting a duplicate grant"}
          />
        </Field>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-4 py-3 text-sm">
          <span className="text-muted">Balance</span>
          <span className="flex items-center gap-2 font-semibold tabular-nums">
            {formatNumber(balance)}
            <ArrowRight className="h-3.5 w-3.5 text-muted" aria-hidden />
            <span className={clsx(next < 0 ? "text-danger" : delta > 0 ? "text-success" : delta < 0 ? "text-warning" : "")}>
              {formatNumber(next)}
            </span>
          </span>
        </div>
      </form>
    </Modal>
  );
}

export default function CreditsCard({
  agency,
  transactions,
  onChanged,
}: {
  agency: Agency;
  transactions: CreditTransaction[];
  onChanged: () => void;
}) {
  const [adjusting, setAdjusting] = useState(false);
  const low = agency.credits_balance < 20;

  return (
    <Card padded={false} className="overflow-hidden">
      <div id="credits" className="scroll-mt-24 px-5 pt-5">
        <CardHeader
          icon={Coins}
          title="Credits"
          description="Spent on AI trip searches and plan downloads"
          action={
            <Button size="sm" icon={SlidersHorizontal} onClick={() => setAdjusting(true)}>
              Adjust credits
            </Button>
          }
        />
        <div
          className={clsx(
            "mb-5 flex flex-wrap items-end justify-between gap-3 rounded-2xl border p-4",
            low ? "border-warning/35 bg-warning/7" : "border-border bg-linear-to-br from-brand/6 to-accent/5"
          )}
        >
          <div>
            <p className="text-xs font-semibold text-muted">Current balance</p>
            <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">{formatNumber(agency.credits_balance)}</p>
          </div>
          <p className={clsx("text-xs font-medium", low ? "text-warning" : "text-muted")}>
            {agency.status === "pending" && !agency.trial_credits_granted
              ? "Their one-time trial credits are granted on approval."
              : agency.credits_balance === 0
                ? "Out of credits — AI searches on their planner are blocked."
                : low
                  ? "Running low — searches stop when this reaches zero."
                  : agency.trial_credits_granted
                    ? "Trial credits already granted."
                    : null}
          </p>
        </div>
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Ledger · latest 30 movements</h4>
      </div>

      {transactions.length === 0 ? (
        <EmptyState
          icon={Coins}
          className="py-10"
          title="No credit movements yet"
          description="Trial grants, paid invoices, usage and manual adjustments are all recorded here."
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
            {transactions.map((t) => (
              <TR key={t.id}>
                <TD>
                  <span className="whitespace-nowrap text-xs text-muted" title={formatDateTime(t.created_at)}>
                    {timeAgo(t.created_at)}
                  </span>
                </TD>
                <TD className="whitespace-nowrap font-medium">{creditReasonLabel(t.reason)}</TD>
                <TD>
                  <span className="block max-w-70 truncate text-xs text-muted" title={t.reference ?? undefined}>
                    {formatReference(t.reference) ?? "—"}
                  </span>
                </TD>
                <TD
                  className={clsx(
                    "text-right font-semibold tabular-nums",
                    t.delta > 0 ? "text-success" : t.delta < 0 ? "text-danger" : "text-muted"
                  )}
                >
                  {t.delta > 0 ? "+" : ""}
                  {formatNumber(t.delta)}
                </TD>
                <TD className="text-right tabular-nums">{formatNumber(t.balance_after)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}

      <AdjustCreditsModal agency={agency} open={adjusting} onClose={() => setAdjusting(false)} onDone={onChanged} />
    </Card>
  );
}
