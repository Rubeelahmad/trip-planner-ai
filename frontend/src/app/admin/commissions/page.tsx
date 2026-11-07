"use client";

import { useMemo, useState } from "react";
import { Banknote, CalendarClock, Percent, Plus, RefreshCw, StopCircle } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Input, Modal, Notice, PageHeader, Select, Skeleton, Table, TD, TH, THead, TR, Tabs, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/core/shared";
import { BASE_LABEL, PRODUCT_LABEL, PolicyStateBadge, exampleFee } from "@/components/commissions/commissionUtils";
import { financeApi, formatBps, type CommissionBase, type CommissionPolicy, type FeeModel, type PolicyDraft, type PolicyProduct } from "@/lib/financeApi";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const STEP = 0.05;
type Tab = "platform_fee" | "agency_markup" | "direct_markup" | "legacy";

/** A typed percentage as basis points, or an error. Steps of 0.05 % (5 basis points), 0 to the server's cap. */
function parsePct(raw: string): { bps: number; error: null } | { bps: null; error: string } {
  const text = raw.trim();
  if (!text) return { bps: null, error: "Enter the percentage." };
  const pct = Number(text);
  if (!Number.isFinite(pct) || pct < 0) return { bps: null, error: "The percentage must be a number, 0 or more." };
  if (Math.abs(pct / STEP - Math.round(pct / STEP)) > 1e-9) return { bps: null, error: `Use steps of ${STEP}% (for example 3 or 1.25).` };
  return { bps: Math.round(pct * 100), error: null };
}

/** The last policy in force for everyone cannot simply be ended (quotes would have no rate): it is replaced. */
function soleGlobal(p: CommissionPolicy, all: CommissionPolicy[]): boolean {
  return p.agency_id === null && p.state === "in_force" && !all.some((o) => o.id !== p.id && o.model === p.model && o.agency_id === null && o.state === "in_force" && (o.product === p.product || o.product === "all" || p.product === "all"));
}

const MODEL_NAME: Record<FeeModel, string> = { platform_fee: "platform fee", agency_markup: "agency markup", direct_markup: "direct-booking fee", legacy: "legacy commission" };

function PolicyForm({ model, agencies, replacing, onClose, onCreated }: { model: "platform_fee" | "agency_markup" | "direct_markup"; agencies: { id: number; name: string; is_platform_owned: boolean }[]; replacing?: CommissionPolicy | null; onClose: () => void; onCreated: () => void }) {
  const [agencyId, setAgencyId] = useState<string>(replacing?.agency_id ? String(replacing.agency_id) : "");
  const [product, setProduct] = useState<PolicyProduct>(replacing?.product ?? "all");
  const [pct, setPct] = useState(replacing?.rate_bps != null ? String(replacing.rate_bps / 100) : model === "agency_markup" ? "0" : "3");
  const [base, setBase] = useState<CommissionBase>(replacing?.commission_base ?? "supplier_total");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [exemption, setExemption] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const direct = model === "direct_markup";

  const parsed = parsePct(pct);
  const agencyName = agencyId ? agencies.find((x) => String(x.id) === agencyId)?.name : null;

  function review() {
    setError(null);
    if (parsed.error) return setError(parsed.error);
    if (reason.trim().length < 3) return setError("A reason is required: it is kept in the audit history.");
    if (exemption && !agencyId) return setError("A special rate applies to one agency: choose it, or untick the box.");
    const draft: PolicyDraft = {
      agency_id: direct ? null : agencyId ? Number(agencyId) : null, product, model, agency_bps: 0, platform_bps: parsed.bps!, commission_base: base,
      is_exemption: exemption, reason: reason.trim(),
      effective_from: from ? new Date(from).toISOString() : null, effective_to: to ? new Date(to).toISOString() : null,
    };
    setConfirm({
      title: `Create this ${MODEL_NAME[model]}?`,
      confirmLabel: "Create",
      icon: Percent,
      body: (
        <div className="space-y-2 text-sm">
          <p>
            {direct ? <>For <strong>direct bookings on the main website</strong></> : <>For <strong>{agencyName ?? "all agencies"}</strong></>}, <strong>{PRODUCT_LABEL[product].toLowerCase()}</strong>:{" "}
            <strong>{formatBps(parsed.bps!)}</strong> on {BASE_LABEL[base]}, {from ? `from ${formatDateTime(new Date(from).toISOString())}` : "starting now"}.
          </p>
          <p className="text-muted">New quotes use this rate. Bookings that already exist keep the rate they were quoted at, and their invoices and ledger rows do not change.</p>
        </div>
      ),
      run: async () => {
        await financeApi.createPolicy(draft);
        // A replacement that starts now takes over straight away; end the old one so only one policy shows as in force.
        if (replacing && !draft.effective_from) await financeApi.endPolicy(replacing.id, "Replaced by a new policy");
        toast.success(replacing ? "Replaced" : "Created");
        onCreated();
        onClose();
      },
    });
  }

  return (
    <Modal open onClose={onClose} title={replacing ? `Replace #${replacing.id}` : direct ? "New direct-booking fee" : model === "agency_markup" ? "New agency markup" : "New platform fee"} size="lg"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={review} icon={Percent}>Review and create</Button></>}>
      <div className="space-y-4">
        {error && <ErrorNotice message={error} />}
        <div className="grid gap-4 sm:grid-cols-2">
          {!direct && (
            <Field label="Applies to" htmlFor="pol-agency" hint="A rate for one agency beats the default for everyone.">
              <Select id="pol-agency" value={agencyId} onChange={(e) => { setAgencyId(e.target.value); if (!e.target.value) setExemption(false); }}>
                <option value="">All agencies (the default)</option>
                {agencies.filter((x) => !x.is_platform_owned).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Product" htmlFor="pol-product">
            <Select id="pol-product" value={product} onChange={(e) => setProduct(e.target.value as PolicyProduct)}>
              <option value="all">Flights and hotels</option>
              <option value="flight">Flights only</option>
              <option value="hotel">Hotels only</option>
            </Select>
          </Field>
          <Field label={direct ? "Platform fee on direct bookings (%)" : model === "agency_markup" ? "Agency markup (%)" : "Platform fee (%)"} htmlFor="pol-pct" error={parsed.error ?? undefined}>
            <Input id="pol-pct" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} error={parsed.error} />
          </Field>
        </div>
        <p className="rounded-xl bg-foreground/4 p-3 text-sm">
          {parsed.bps === null ? "Enter the percentage." : direct
            ? <>On a {formatMoney(100_000, "EUR")} supplier price a direct customer pays {formatMoney(100_000 + exampleFee(100_000, parsed.bps), "EUR")}. The fee is Plan To Travel revenue and is not refundable.</>
            : model === "agency_markup"
              ? <>On a {formatMoney(100_000, "EUR")} supplier price the traveller pays {formatMoney(exampleFee(100_000, parsed.bps), "EUR")} more for this agency&apos;s service. It is the agency&apos;s earning, shown separately, and is refunded in proportion to the airline or hotel refund.</>
              : <>On a {formatMoney(100_000, "EUR")} booking the traveller pays Plan To Travel {formatMoney(exampleFee(100_000, parsed.bps), "EUR")}. It is not refundable when the booking is cancelled.</>}
        </p>
        <Field label="Calculated on" htmlFor="pol-base" hint={base === "supplier_total" ? "The supplier's quoted total, taxes included." : "Only used when the supplier itemises its tax; otherwise the whole total is the base."}>
          <Select id="pol-base" value={base} onChange={(e) => setBase(e.target.value as CommissionBase)}>
            <option value="supplier_total">Supplier total (taxes included)</option>
            <option value="supplier_base_excl_tax">Base fare without the supplier&apos;s taxes</option>
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Effective from" htmlFor="pol-from" hint="Leave empty to start now. It cannot be in the past.">
            <Input id="pol-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Ends (optional)" htmlFor="pol-to">
            <Input id="pol-to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {!direct && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={exemption} disabled={!agencyId} onChange={(e) => setExemption(e.target.checked)} />
            <span>Special rate for this agency (an exemption)</span>
          </label>
        )}
        <Field label="Reason" htmlFor="pol-reason" hint="Required. Kept in the audit history.">
          <Textarea id="pol-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
      </div>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </Modal>
  );
}

function PaymentForm({ agencies, onClose, onSaved }: { agencies: { id: number; name: string; is_platform_owned: boolean }[]; onClose: () => void; onSaved: () => void }) {
  const [agencyId, setAgencyId] = useState("");
  const [currency, setCurrency] = useState("EUR");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    const value = Number(amount);
    if (!agencyId) return setError("Choose the agency that paid.");
    if (!Number.isFinite(value) || value <= 0) return setError("Enter the amount received.");
    if (reference.trim().length < 3) return setError("Enter the bank reference.");
    setBusy(true);
    try {
      await financeApi.recordReceipt({ agency_id: Number(agencyId), currency: currency.toUpperCase(), amount_minor: Math.round(value * 100), reference: reference.trim(), note: note.trim() || undefined });
      toast.success("Payment recorded");
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record the payment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Record a payment from an agency" size="md"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => void save()} loading={busy} icon={Banknote}>Record payment</Button></>}>
      <div className="space-y-4">
        {error && <ErrorNotice message={error} />}
        <p className="text-sm text-muted">Record money you have actually received towards an agency&apos;s platform fees, against your bank statement. It reduces what the agency owes.</p>
        <Field label="Agency" htmlFor="pay-agency">
          <Select id="pay-agency" value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
            <option value="">Choose an agency</option>
            {agencies.filter((x) => !x.is_platform_owned).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Currency" htmlFor="pay-currency"><Input id="pay-currency" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value)} /></Field>
          <Field label="Amount received" htmlFor="pay-amount"><Input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        </div>
        <Field label="Bank reference" htmlFor="pay-ref"><Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        <Field label="Note (optional)" htmlFor="pay-note"><Input id="pay-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function Revenue() {
  const rev = useApi(() => financeApi.platformRevenue(), []);
  const defaults = useApi(() => financeApi.feeDefaults(), []);
  if (rev.error) return <ErrorNotice message={rev.error} onRetry={rev.reload} />;
  if (!rev.data) return <Skeleton className="h-32 w-full" />;
  const revenueRows = rev.data.by_kind_and_product.filter((r) => r.is_revenue);
  const legacyRows = rev.data.by_kind_and_product.filter((r) => !r.is_revenue);
  const label = (k: string) => (k === "traveller_platform_fee" ? "Platform fee paid by travellers" : k === "platform_fee" ? "Platform fees owed by agencies (earlier model)" : "Direct-booking markup (earlier model)");
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {(["platform_fee", "direct_markup"] as const).map((m) => (
          <Card key={m}>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{m === "platform_fee" ? "Default platform fee (new agencies)" : "Default direct-booking markup"}</p>
            <div className="mt-2 flex gap-6">
              {(["flight", "hotel"] as const).map((p) => (
                <div key={p}>
                  <p className="text-2xl font-semibold tabular-nums">{defaults.data ? formatBps(defaults.data[m][p].rate_bps) : "…"}</p>
                  <p className="text-xs text-muted">{PRODUCT_LABEL[p]}</p>
                </div>
              ))}
            </div>
          </Card>
        ))}
      </div>
      <Card className="p-0">
        <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">Plan To Travel revenue</h2><p className="text-xs text-muted">Fees and direct markups only. Agency customer payments and margins are never counted here.</p></div>
        {revenueRows.length === 0 ? (
          <EmptyState icon={Percent} title="No fee revenue yet" description="It appears once a booking is paid and confirmed." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>Source</TH><TH>Product</TH><TH>Charged</TH><TH>Reversed</TH><TH>Net</TH></THead>
              <tbody>
                {revenueRows.map((r) => (
                  <TR key={`${r.kind}-${r.product}-${r.currency}`}>
                    <TD>{label(r.kind)}</TD>
                    <TD className="capitalize">{r.product}</TD>
                    <TD className="tabular-nums">{formatMoney(r.accrued_minor, r.currency)}</TD>
                    <TD className="tabular-nums">{formatMoney(r.reversed_minor, r.currency)}</TD>
                    <TD className="font-semibold tabular-nums">{formatMoney(r.net_minor, r.currency)}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
      {rev.data.fee_by_agency.length > 0 && (
        <Card className="p-0">
          <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">What agencies owe</h2><p className="text-xs text-muted">Charged less reversed less paid, per agency. Collected and outstanding fees.</p></div>
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>Agency</TH><TH>Charged</TH><TH>Reversed</TH><TH>Paid</TH><TH>Outstanding</TH></THead>
              <tbody>
                {rev.data.fee_by_agency.map((r) => (
                  <TR key={`${r.agency_id}-${r.currency}`}>
                    <TD className="font-medium">{r.agency_name}</TD>
                    <TD className="tabular-nums">{formatMoney(r.accrued_minor, r.currency)}</TD>
                    <TD className="tabular-nums">{formatMoney(r.reversed_minor, r.currency)}</TD>
                    <TD className="tabular-nums">{formatMoney(r.paid_minor, r.currency)}</TD>
                    <TD className="font-semibold tabular-nums">{formatMoney(r.outstanding_minor, r.currency)}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
      {rev.data.monthly.length > 0 && (
        <Card className="p-0">
          <div className="border-b border-border p-4"><h2 className="text-sm font-semibold">Platform fees by month</h2></div>
          <div className="overflow-x-auto">
            <Table>
              <THead><TH>Month</TH><TH>Charged</TH><TH>Reversed</TH><TH>Net</TH></THead>
              <tbody>
                {rev.data.monthly.map((r) => (
                  <TR key={`${r.period}-${r.currency}`}>
                    <TD>{new Date(r.period).toLocaleDateString(undefined, { year: "numeric", month: "long" })}</TD>
                    <TD className="tabular-nums">{formatMoney(r.accrued_minor, r.currency)}</TD>
                    <TD className="tabular-nums">{formatMoney(r.reversed_minor, r.currency)}</TD>
                    <TD className="font-semibold tabular-nums">{formatMoney(r.net_minor, r.currency)}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
      {legacyRows.length > 0 && (
        <Notice tone="info" title="Legacy commission records">
          {legacyRows.length} row group{legacyRows.length === 1 ? "" : "s"} from before the platform-fee model are kept as history and are not counted as platform revenue.
        </Notice>
      )}
    </div>
  );
}

export default function AdminPlatformFeesPage() {
  const agenciesApi = useApi(() => financeApi.agencies(), []);
  const [tab, setTab] = useState<Tab>("platform_fee");
  const [filter, setFilter] = useState("");
  const policies = useApi(() => financeApi.policies(filter ? Number(filter) : undefined, tab), [filter, tab]);
  const [creating, setCreating] = useState(false);
  const [replacing, setReplacing] = useState<CommissionPolicy | null>(null);
  const [paying, setPaying] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const agencies = useMemo(() => agenciesApi.data?.agencies ?? [], [agenciesApi.data]);

  function end(p: CommissionPolicy) {
    const scheduled = p.state === "scheduled";
    setConfirm({
      title: scheduled ? "Cancel this scheduled rate?" : "End this rate now?",
      confirmLabel: scheduled ? "Cancel" : "End",
      tone: "danger",
      icon: StopCircle,
      body: <p className="text-sm">{scheduled ? "It will never take effect." : "New quotes stop using it straight away and fall back to the next rate in force."} Existing bookings keep the rate they were quoted at.</p>,
      run: async () => {
        await financeApi.endPolicy(p.id, "Ended from the admin console");
        toast.success(scheduled ? "Cancelled" : "Ended");
        policies.reload();
      },
    });
  }

  return (
    <div>
      <PageHeader
        title="Platform fees"
        description="What a traveller pays on top of the supplier price. Plan To Travel's platform fee (default 3%, per agency and product, never refunded) applies to every booking; an agency's own markup (default 0%, set here per agency) applies to bookings made on its site; direct main-website bookings carry the platform fee only. Only you can change a rate."
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" icon={Banknote} onClick={() => setPaying(true)}>Record agency payment</Button>
            {tab !== "legacy" && <Button icon={Plus} onClick={() => setCreating(true)}>{tab === "direct_markup" ? "New direct fee" : tab === "agency_markup" ? "New markup" : "New fee"}</Button>}
          </div>
        }
      />
      <Notice tone="info" icon={Percent} title="A rate is never edited">
        A change is a new rate with its own start time (never in the past). Each booking keeps the rate it was quoted at, so changes never alter existing bookings, invoices or ledger rows.
      </Notice>

      <div className="mt-4 space-y-4">
        <Revenue />
        <Card className="p-0">
          <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
            <Tabs<Tab>
              value={tab}
              onChange={(v) => { setTab(v); setFilter(""); }}
              options={[{ value: "platform_fee", label: "Platform fee" }, { value: "agency_markup", label: "Agency markup" }, { value: "direct_markup", label: "Direct-booking fee" }, { value: "legacy", label: "Legacy commissions" }]}
            />
            {(tab === "platform_fee" || tab === "agency_markup") && (
              <Field htmlFor="pol-filter" className="min-w-52">
                <Select id="pol-filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">All agencies</option>
                  {agencies.filter((x) => !x.is_platform_owned).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </Field>
            )}
          </div>
          {tab === "legacy" && <div className="p-4 pb-0"><Notice tone="warning" title="History only">These are the old agency commission policies. They are kept for the record and are not used for any new booking.</Notice></div>}
          {policies.error ? (
            <div className="p-4"><ErrorNotice message={policies.error} onRetry={policies.reload} /></div>
          ) : !policies.data ? (
            <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : policies.data.policies.length === 0 ? (
            <EmptyState icon={CalendarClock} title="Nothing here" description="Nothing matches that filter." />
          ) : (
            <Table>
              <THead>
                <TH>#</TH><TH>Applies to</TH><TH>{tab === "legacy" ? "Rates (agency + platform)" : "Rate"}</TH><TH>Calculated on</TH><TH>State</TH><TH>Effective</TH><TH>Set by / reason</TH>{tab !== "legacy" && <TH className="sticky end-0 bg-surface text-end">Action</TH>}
              </THead>
              <tbody>
                {policies.data.policies.map((p) => {
                  const all = policies.data?.policies ?? [];
                  const live = p.state === "in_force" || p.state === "scheduled";
                  return (
                    <TR key={p.id}>
                      <TD className="tabular-nums text-muted">{p.id}</TD>
                      <TD>
                        <p className="font-medium">{p.model === "direct_markup" ? "Main website" : p.agency_name ?? "All agencies"}</p>
                        <p className="text-xs text-muted">{PRODUCT_LABEL[p.product]}{p.is_exemption && <> · <Badge tone="brand">Special rate</Badge></>}</p>
                      </TD>
                      <TD className="whitespace-nowrap tabular-nums">
                        {p.model === "legacy" ? <>{formatBps(p.agency_bps)} + {formatBps(p.platform_bps)} = {formatBps(p.combined_bps)}</> : <span className="font-semibold">{formatBps(p.platform_bps)}</span>}
                      </TD>
                      <TD className="text-xs">{p.commission_base === "supplier_total" ? "Supplier total" : "Base fare, excl. tax"}</TD>
                      <TD><PolicyStateBadge state={p.state} /></TD>
                      <TD className="whitespace-nowrap text-xs">{formatDateTime(p.effective_from)}{p.effective_to ? <><br />to {formatDateTime(p.effective_to)}</> : null}</TD>
                      <TD className="max-w-56 text-xs text-muted"><span className="block">{p.created_by_email ?? "system"}</span><span>{p.reason}</span></TD>
                      {tab !== "legacy" && (
                        <TD className="sticky end-0 bg-surface text-end">
                          {live ? (
                            soleGlobal(p, all)
                              ? <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => setReplacing(p)} title="This is the only rate in force for everyone, so it is replaced rather than ended.">Replace</Button>
                              : <Button size="sm" variant="secondary" icon={StopCircle} onClick={() => end(p)}>{p.state === "scheduled" ? "Cancel" : "End"}</Button>
                          ) : <span className="text-xs text-muted">—</span>}
                        </TD>
                      )}
                    </TR>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
      {(creating || replacing) && tab !== "legacy" && <PolicyForm model={tab} agencies={agencies} replacing={replacing} onClose={() => { setCreating(false); setReplacing(null); }} onCreated={policies.reload} />}
      {paying && <PaymentForm agencies={agencies} onClose={() => setPaying(false)} onSaved={() => policies.reload()} />}
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
