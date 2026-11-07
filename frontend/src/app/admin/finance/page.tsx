"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, Ban, BadgeCheck, CheckCircle2, ExternalLink, Landmark, Plus, RefreshCw, ShieldAlert, Wallet } from "lucide-react";
import {
  Badge, Button, Card, CardHeader, EmptyState, ErrorNotice, Field, Input, Modal, Notice, PageHeader, Select, Skeleton, Table, TD, TH, THead, TR, Tabs, type BadgeTone,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/core/shared";
import { BookingsTable } from "@/components/bookings/BookingsTable";
import { financeApi, type EarningsSummary, type PlatformPosition, type Settlement } from "@/lib/financeApi";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

type Tab = "overview" | "bookings" | "settlements" | "reconciliation" | "arrangement";
const TABS: { value: Tab; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "bookings", label: "Bookings" },
  { value: "settlements", label: "Settlements" },
  { value: "reconciliation", label: "Reconciliation" },
  { value: "arrangement", label: "Payment arrangement" },
];

const money = (minor: number, currency: string) => formatMoney(Number(minor), currency);

function Figures({ s, title }: { s: EarningsSummary | PlatformPosition; title: string }) {
  const platform = s as Partial<PlatformPosition>;
  const rows: [string, number, string][] = [
    ["Calculated (accrued)", s.accrued_minor, "What the policy says was earned. Not cash."],
    ["Reversed by refunds", s.reversed_minor, "Taken back in the refunded proportion."],
    ["Pending", s.pending_minor, "Not payable yet: supplier unconfirmed, refund or dispute open, hotel stay not over."],
    ["Payable", s.payable_minor, "Eligible and not yet in a settlement."],
    ["In a draft settlement", s.in_settlement_minor, "Locked to a settlement that is not paid yet."],
    ["Paid", s.paid_minor, "In a settlement marked paid with a bank reference."],
    ["Net balance owed", s.balance_minor, "Accrued less reversed less paid. Negative: owed back."],
  ];
  return (
    <Card>
      <CardHeader icon={Wallet} title={`${title} (${s.currency})`} description="Ledger figures, not bank balances." />
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([label, value, help]) => (
          <div key={label}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{money(value, s.currency)}</dd>
            <p className="text-[11px] leading-snug text-muted">{help}</p>
          </div>
        ))}
        {platform.received_minor !== undefined && (
          <>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Actually received</dt>
              <dd className="text-lg font-semibold tabular-nums">{money(platform.received_minor, s.currency)}</dd>
              <p className="text-[11px] leading-snug text-muted">Money you recorded as received against a bank statement.</p>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Expected, not yet received</dt>
              <dd className="text-lg font-semibold tabular-nums">{money(platform.expected_not_received_minor ?? 0, s.currency)}</dd>
              <p className="text-[11px] leading-snug text-muted">Accrued less reversed less received.</p>
            </div>
          </>
        )}
      </dl>
    </Card>
  );
}

function ReceiptForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [currency, setCurrency] = useState("USD");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [on, setOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  function review() {
    setError(null);
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) return setError("Enter the amount received as a positive number.");
    if (currency.trim().length !== 3) return setError("Use a 3-letter currency code.");
    if (reference.trim().length < 3) return setError("Enter the bank reference.");
    const minor = Math.round(value * 100);
    setConfirm({
      title: "Record money received?",
      confirmLabel: "Record receipt",
      icon: Landmark,
      body: <p className="text-sm">Record <strong>{money(minor, currency.toUpperCase())}</strong> as actually received (reference <strong>{reference.trim()}</strong>). This reduces the platform&apos;s &quot;expected, not yet received&quot; figure and is audited. Only record money that is on a bank statement.</p>,
      run: async () => {
        await financeApi.recordReceipt({ currency: currency.toUpperCase(), amount_minor: minor, reference: reference.trim(), note: note.trim() || undefined, received_on: on || undefined });
        toast.success("Receipt recorded");
        onSaved();
        onClose();
      },
    });
  }

  return (
    <Modal open onClose={onClose} title="Record money received" description="Platform fees are only reconciled once real money is recorded." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={review}>Review</Button></>}>
      <div className="space-y-3">
        {error && <ErrorNotice message={error} />}
        <div className="grid gap-3 sm:grid-cols-[7rem_1fr]">
          <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} /></Field>
          <Field label="Amount received"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></Field>
        </div>
        <Field label="Bank reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} /></Field>
        <Field label="Received on (optional)"><Input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </Modal>
  );
}

function Overview() {
  const [agencyId, setAgencyId] = useState("");
  const agencies = useApi(() => financeApi.agencies(), []);
  const overview = useApi(() => financeApi.overview(agencyId ? Number(agencyId) : undefined), [agencyId]);
  const [receipt, setReceipt] = useState(false);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Agency" className="min-w-56">
          <Select value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
            <option value="">All agencies</option>
            {(agencies.data?.agencies ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Button variant="secondary" icon={Plus} onClick={() => setReceipt(true)}>Record money received</Button>
      </div>
      {overview.error ? <ErrorNotice message={overview.error} onRetry={overview.reload} /> : !overview.data ? <Skeleton className="h-48 w-full" /> : (
        <>
          <Notice tone="info" icon={Wallet} title="Ledger, not bank">{overview.data.note}</Notice>
          {overview.data.open_reconciliation_findings > 0 && (
            <Notice tone="warning" icon={ShieldAlert} title={`${overview.data.open_reconciliation_findings} reconciliation finding${overview.data.open_reconciliation_findings === 1 ? "" : "s"} to look at`}>
              Open the Reconciliation tab. Findings are read-only: nothing is changed for you.
            </Notice>
          )}
          {overview.data.booking_value.length > 0 && (
            <Card>
              <CardHeader title="Booking value collected" description="What customers paid on completed bookings." />
              <div className="flex flex-wrap gap-6">
                {overview.data.booking_value.map((b) => <div key={b.currency}><p className="text-2xl font-semibold tabular-nums">{money(Number(b.paid_minor), b.currency)}</p><p className="text-xs text-muted">{b.bookings} booking{b.bookings === 1 ? "" : "s"}</p></div>)}
              </div>
            </Card>
          )}
          {overview.data.agency_earnings.map((s) => <Figures key={`a-${s.currency}`} s={s} title="Agency earnings" />)}
          {overview.data.platform_earnings.map((s) => <Figures key={`p-${s.currency}`} s={s} title="Platform earnings" />)}
          {overview.data.agency_earnings.length === 0 && overview.data.platform_earnings.length === 0 && <Card><EmptyState icon={Wallet} title="No earnings yet" description="They appear once customers pay for bookings." /></Card>}
        </>
      )}
      {receipt && <ReceiptForm onClose={() => setReceipt(false)} onSaved={overview.reload} />}
    </div>
  );
}

const SETTLEMENT_TONE: Record<Settlement["status"], BadgeTone> = { draft: "warning", paid: "success", cancelled: "neutral" };

function Settlements() {
  const [agencyId, setAgencyId] = useState("");
  const agencies = useApi(() => financeApi.agencies(), []);
  const list = useApi(() => financeApi.settlements(agencyId ? Number(agencyId) : undefined), [agencyId]);
  const [creating, setCreating] = useState(false);
  const [cAgency, setCAgency] = useState("");
  const [cCurrency, setCCurrency] = useState("USD");
  const [cNote, setCNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<Settlement | null>(null);
  const [reference, setReference] = useState("");
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  function create() {
    setError(null);
    if (!cAgency) return setError("Choose an agency.");
    if (cCurrency.trim().length !== 3) return setError("Use a 3-letter currency code.");
    setConfirm({
      title: "Create a draft settlement?",
      confirmLabel: "Create draft",
      icon: Landmark,
      body: <p className="text-sm">Everything currently <strong>payable</strong> to this agency in {cCurrency.toUpperCase()} is gathered into a draft and locked to it. <strong>Nothing is paid by creating it</strong>: it counts as paid only when you mark it paid with the bank reference.</p>,
      run: async () => {
        await financeApi.createSettlement({ agency_id: Number(cAgency), currency: cCurrency.toUpperCase(), note: cNote.trim() || undefined });
        toast.success("Draft settlement created");
        setCreating(false);
        setCNote("");
        list.reload();
      },
    });
  }

  function markPaid(s: Settlement) {
    const ref = reference.trim();
    if (ref.length < 3) return toast.error("Enter the payment reference first.");
    setConfirm({
      title: "Mark this settlement as paid?",
      confirmLabel: "Mark as paid",
      tone: "success",
      icon: BadgeCheck,
      body: <p className="text-sm">Confirms that <strong>{money(s.total_minor, s.currency)}</strong> was paid to <strong>{s.agency_name}</strong> with reference <strong>{ref}</strong>. The earnings will then show as paid to the agency. This cannot be undone.</p>,
      run: async () => {
        await financeApi.markSettlementPaid(s.id, ref);
        toast.success("Settlement marked paid");
        setPaying(null);
        setReference("");
        list.reload();
      },
    });
  }

  function cancel(s: Settlement) {
    setConfirm({
      title: "Cancel this draft?",
      confirmLabel: "Cancel draft",
      tone: "danger",
      icon: Ban,
      body: <p className="text-sm">The earnings in it become payable again. Nothing has been paid.</p>,
      run: async () => {
        await financeApi.cancelSettlement(s.id);
        toast.success("Draft cancelled");
        list.reload();
      },
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Agency" className="min-w-56">
          <Select value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
            <option value="">All agencies</option>
            {(agencies.data?.agencies ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Button icon={Plus} onClick={() => setCreating(true)}>Create settlement</Button>
      </div>
      <Card className="p-0">
        {list.error ? <div className="p-4"><ErrorNotice message={list.error} onRetry={list.reload} /></div> : !list.data ? <div className="p-4"><Skeleton className="h-24 w-full" /></div> : list.data.settlements.length === 0 ? (
          <EmptyState icon={Landmark} title="No settlements" description="Create one to pay an agency what is payable to it." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>#</TH><TH>Agency</TH><TH>Amount</TH><TH>Entries</TH><TH>Status</TH><TH>Payment reference</TH><TH>Created</TH><TH>Paid</TH><TH /></THead>
              <tbody>
                {list.data.settlements.map((s) => (
                  <TR key={s.id}>
                    <TD className="tabular-nums">{s.id}</TD>
                    <TD>{s.agency_name}</TD>
                    <TD className="font-semibold tabular-nums">{money(s.total_minor, s.currency)}</TD>
                    <TD className="tabular-nums">{s.entries ?? "—"}</TD>
                    <TD><Badge tone={SETTLEMENT_TONE[s.status]}>{s.status === "draft" ? "Draft (not paid)" : s.status === "paid" ? "Paid" : "Cancelled"}</Badge></TD>
                    <TD className="font-mono text-xs">{s.reference ?? "—"}</TD>
                    <TD className="text-xs">{formatDate(s.created_at)}</TD>
                    <TD className="text-xs">{s.paid_at ? formatDateTime(s.paid_at) : "—"}</TD>
                    <TD className="whitespace-nowrap text-end">
                      {s.status === "draft" && (
                        <div className="inline-flex gap-1.5">
                          <Button size="sm" variant="secondary" onClick={() => { setPaying(s); setReference(""); }}>Mark paid</Button>
                          <Button size="sm" variant="ghost" onClick={() => cancel(s)}>Cancel</Button>
                        </div>
                      )}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>

      {creating && (
        <Modal open onClose={() => setCreating(false)} title="Create a settlement" description="Gathers everything payable to one agency in one currency into a draft." footer={<><Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button><Button onClick={create}>Review</Button></>}>
          <div className="space-y-3">
            {error && <ErrorNotice message={error} />}
            <Field label="Agency"><Select value={cAgency} onChange={(e) => setCAgency(e.target.value)}><option value="">Choose an agency</option>{(agencies.data?.agencies ?? []).filter((a) => !a.is_platform_owned).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
            <Field label="Currency"><Input value={cCurrency} onChange={(e) => setCCurrency(e.target.value)} maxLength={3} /></Field>
            <Field label="Note (optional)"><Input value={cNote} onChange={(e) => setCNote(e.target.value)} maxLength={500} /></Field>
          </div>
        </Modal>
      )}
      {paying && (
        <Modal open onClose={() => setPaying(null)} title={`Mark settlement #${paying.id} as paid`} description={`${paying.agency_name} · ${money(paying.total_minor, paying.currency)}`} footer={<><Button variant="secondary" onClick={() => setPaying(null)}>Cancel</Button><Button onClick={() => markPaid(paying)}>Review</Button></>}>
          <Field label="Payment reference" hint="The bank transfer id. Required: this is what turns the earnings into paid."><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} autoFocus /></Field>
        </Modal>
      )}
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

const SEVERITY: Record<string, BadgeTone> = { high: "danger", medium: "warning", low: "neutral" };

function Reconciliation() {
  const result = useApi(() => financeApi.reconciliation(), []);
  return (
    <div className="space-y-4">
      <Notice tone="info" icon={ShieldAlert} title="Read-only">
        Reconciliation compares our records with each other and reports differences. It never edits, deletes or rewrites a financial record: a person decides what to do.
      </Notice>
      <div><Button variant="secondary" icon={RefreshCw} onClick={result.reload} loading={result.loading}>Run again</Button></div>
      {result.error ? <ErrorNotice message={result.error} onRetry={result.reload} /> : !result.data ? <Skeleton className="h-32 w-full" /> : result.data.findings.length === 0 ? (
        <Card><EmptyState icon={CheckCircle2} title="Nothing to reconcile" description={`All ${result.data.checks.length} checks passed.`} /></Card>
      ) : (
        <Card className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>Severity</TH><TH>Check</TH><TH>Reference</TH><TH>Detail</TH></THead>
              <tbody>
                {result.data.findings.map((f, i) => (
                  <TR key={`${f.check}-${f.reference}-${i}`}>
                    <TD><Badge tone={SEVERITY[f.severity] ?? "neutral"}>{f.severity}</Badge></TD>
                    <TD><p className="font-medium">{f.title}</p><p className="font-mono text-[11px] text-muted">{f.check}</p></TD>
                    <TD className="font-mono text-xs">{f.reference}</TD>
                    <TD className="max-w-md text-xs text-muted">{f.detail}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}

const OPTION_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  available_to_us: { label: "Available", tone: "success" },
  requires_duffel_approval: { label: "Needs Duffel approval", tone: "warning" },
  closed_to_new_customers: { label: "Closed to new customers", tone: "danger" },
  requires_accreditation: { label: "Needs accreditation", tone: "warning" },
  implemented_unverified: { label: "Built, not verified", tone: "info" },
};

function Arrangement() {
  const data = useApi(() => financeApi.arrangement(), []);
  const yes = (v: boolean, good: boolean) => <Badge tone={v === good ? "success" : "warning"}>{v ? "Yes" : "No"}</Badge>;
  if (data.error) return <ErrorNotice message={data.error} onRetry={data.reload} />;
  if (!data.data) return <Skeleton className="h-64 w-full" />;
  const a = data.data;
  const c = a.current_configuration;
  return (
    <div className="space-y-4">
      <Notice tone={c.live_checkout_enabled && !c.sandbox ? "success" : "warning"} icon={AlertTriangle} title={c.live_checkout_enabled ? (c.sandbox ? "Test payments only" : "Live checkout is enabled") : "Live checkout is disabled"}>
        Provider: <strong>{c.travel_payment_provider}</strong> · environment: {c.environment} · settlement verified: {c.settlement_verified ? "yes" : "no"} · Paddle is not used for travel.
        <br />Supplier payment in code: {c.supplier_payment_method_in_code}.
      </Notice>
      <Card>
        <CardHeader icon={ShieldAlert} title="Blockers" description={`What is not verified, as read on ${a.checked_on}. Re-check the sources before relying on it.`} />
        <ul className="list-disc space-y-1.5 ps-5 text-sm">{a.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        {a.options.map((o) => {
          const st = OPTION_STATUS[o.status] ?? { label: o.status, tone: "neutral" as const };
          return (
            <Card key={o.id}>
              <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{o.name}</h3><Badge tone={st.tone}>{st.label}</Badge></div>
              <p className="mt-2 text-sm text-muted">{o.summary}</p>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div><dt className="text-muted">Needs prefunded balance</dt><dd>{yes(o.needs_prefunded_balance, false)}</dd></div>
                <div><dt className="text-muted">Carries our markup</dt><dd>{yes(o.supports_our_markup, true)}</dd></div>
                <div><dt className="text-muted">Duffel collects the customer&apos;s payment</dt><dd>{yes(o.duffel_collects_customer_payment, true)}</dd></div>
              </dl>
              <ul className="mt-3 list-disc space-y-1 ps-5 text-xs text-muted">{o.implications.map((i) => <li key={i}>{i}</li>)}</ul>
              <p className="mt-2 break-all text-[11px] text-muted">Source: {o.source}</p>
            </Card>
          );
        })}
      </div>
      <Card>
        <CardHeader title="Hotels" description={`Status: ${a.hotels.status.replace(/_/g, " ")}`} />
        <p className="text-sm text-muted">{a.hotels.summary}</p>
      </Card>
      <Card>
        <CardHeader icon={ExternalLink} title="Next steps" />
        <ol className="list-decimal space-y-1.5 ps-5 text-sm">{a.next_steps.map((n) => <li key={n}>{n}</li>)}</ol>
      </Card>
    </div>
  );
}

function FinanceView() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const raw = params.get("tab");
  const tab = useMemo<Tab>(() => (TABS.some((t) => t.value === raw) ? (raw as Tab) : "overview"), [raw]);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Finance"
        description="Platform fees, legacy commission records, settlements and reconciliation across every agency. Ledger figures are not bank balances. Agencies no longer earn commissions: settlements here are history from the old model."
        actions={<Link href="/admin/commissions" className="text-sm font-semibold text-brand hover:underline">Platform fees</Link>}
      />
      <Tabs<Tab> value={tab} onChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })} options={TABS} />
      {tab === "overview" && <Overview />}
      {tab === "bookings" && <BookingsTable mode="admin" />}
      {tab === "settlements" && <Settlements />}
      {tab === "reconciliation" && <Reconciliation />}
      {tab === "arrangement" && <Arrangement />}
    </div>
  );
}

export default function AdminFinancePage() {
  return (
    <Suspense fallback={null}>
      <FinanceView />
    </Suspense>
  );
}
