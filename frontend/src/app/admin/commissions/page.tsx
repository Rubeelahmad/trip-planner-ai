"use client";

import { useMemo, useState } from "react";
import { CalendarClock, Percent, Plus, RefreshCw, ScanSearch, StopCircle } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Input, Notice, PageHeader, Select, Skeleton, Table, TD, TH, THead, TR, Textarea, Modal } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/core/shared";
import { BASE_LABEL, PRODUCT_LABEL, PolicyStateBadge, exampleBreakdown } from "@/components/commissions/commissionUtils";
import { financeApi, formatBps, type CommissionBase, type CommissionPolicy, type PolicyDraft, type PolicyProduct } from "@/lib/financeApi";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const STEP = 0.05;

/** A typed percentage as basis points, or an error. Steps of 0.05 % (5 basis points), 0 to the server's cap. */
function parsePct(raw: string, label: string): { bps: number; error: null } | { bps: null; error: string } {
  const text = raw.trim();
  if (!text) return { bps: null, error: `Enter the ${label} percentage.` };
  const pct = Number(text);
  if (!Number.isFinite(pct) || pct < 0) return { bps: null, error: `The ${label} percentage must be a number, 0 or more.` };
  if (Math.abs(pct / STEP - Math.round(pct / STEP)) > 1e-9) return { bps: null, error: `Use steps of ${STEP}% (for example 1.8 or 1.25).` };
  return { bps: Math.round(pct * 100), error: null };
}

/** The last policy in force for everyone cannot simply be ended (quotes would have no rate): it is replaced. */
function soleGlobal(p: CommissionPolicy, all: CommissionPolicy[]): boolean {
  return p.agency_id === null && p.state === "in_force" && !all.some((o) => o.id !== p.id && o.agency_id === null && o.state === "in_force" && (o.product === p.product || o.product === "all" || p.product === "all"));
}

function PolicyForm({ agencies, replacing, onClose, onCreated }: { agencies: { id: number; name: string; is_platform_owned: boolean }[]; replacing?: CommissionPolicy | null; onClose: () => void; onCreated: () => void }) {
  const [agencyId, setAgencyId] = useState<string>(replacing?.agency_id ? String(replacing.agency_id) : "");
  const [product, setProduct] = useState<PolicyProduct>(replacing?.product ?? "all");
  const [agencyPct, setAgencyPct] = useState(replacing ? String(replacing.agency_bps / 100) : "1.8");
  const [platformPct, setPlatformPct] = useState(replacing ? String(replacing.platform_bps / 100) : "1.2");
  const [base, setBase] = useState<CommissionBase>(replacing?.commission_base ?? "supplier_total");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [exemption, setExemption] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  const a = parsePct(agencyPct, "agency");
  const p = parsePct(platformPct, "platform");
  const combined = a.bps !== null && p.bps !== null ? a.bps + p.bps : null;
  const ex = a.bps !== null && p.bps !== null ? exampleBreakdown(100_000, a.bps, p.bps) : null;
  const agencyName = agencyId ? agencies.find((x) => String(x.id) === agencyId)?.name : null;

  function review() {
    setError(null);
    if (a.error) return setError(a.error);
    if (p.error) return setError(p.error);
    if (reason.trim().length < 3) return setError("A reason is required: it is kept in the audit history.");
    if (exemption && !agencyId) return setError("A special rate applies to one agency: choose it, or untick the box.");
    const draft: PolicyDraft = {
      agency_id: agencyId ? Number(agencyId) : null, product, agency_bps: a.bps!, platform_bps: p.bps!, commission_base: base,
      is_exemption: exemption, reason: reason.trim(),
      effective_from: from ? new Date(from).toISOString() : null, effective_to: to ? new Date(to).toISOString() : null,
    };
    setConfirm({
      title: "Create this commission policy?",
      confirmLabel: "Create policy",
      icon: Percent,
      body: (
        <div className="space-y-2 text-sm">
          <p>
            For <strong>{agencyName ?? "all agencies"}</strong>, <strong>{PRODUCT_LABEL[product].toLowerCase()}</strong>: agency <strong>{formatBps(a.bps!)}</strong> + platform{" "}
            <strong>{formatBps(p.bps!)}</strong> = <strong>{formatBps(combined!)}</strong> on {BASE_LABEL[base]}, {from ? `from ${formatDateTime(new Date(from).toISOString())}` : "starting now"}.
          </p>
          <p className="text-muted">New quotes use these rates. Bookings that already exist keep the rates they were quoted at, and their invoices and earnings do not change.</p>
        </div>
      ),
      run: async () => {
        await financeApi.createPolicy(draft);
        // A replacement that starts now takes over straight away; end the old one so only one policy shows as in force.
        if (replacing && !draft.effective_from) await financeApi.endPolicy(replacing.id, `Replaced by a new policy`);
        toast.success(replacing ? "Policy replaced" : "Commission policy created");
        onCreated();
        onClose();
      },
    });
  }

  return (
    <Modal open onClose={onClose} title={replacing ? `Replace policy #${replacing.id}` : "New commission policy"} size="lg"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={review} icon={Percent}>Review and create</Button></>}>
      <div className="space-y-4">
        {error && <ErrorNotice message={error} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Applies to" htmlFor="pol-agency" hint="A policy for one agency beats the policy for everyone.">
            <Select id="pol-agency" value={agencyId} onChange={(e) => { setAgencyId(e.target.value); if (!e.target.value) setExemption(false); }}>
              <option value="">All agencies</option>
              {agencies.map((x) => <option key={x.id} value={x.id}>{x.name}{x.is_platform_owned ? " (Plan To Travel)" : ""}</option>)}
            </Select>
          </Field>
          <Field label="Product" htmlFor="pol-product">
            <Select id="pol-product" value={product} onChange={(e) => setProduct(e.target.value as PolicyProduct)}>
              <option value="all">Flights and hotels</option>
              <option value="flight">Flights only</option>
              <option value="hotel">Hotels only</option>
            </Select>
          </Field>
          <Field label="Agency commission (%)" htmlFor="pol-agency-pct" error={a.error ?? undefined}>
            <Input id="pol-agency-pct" inputMode="decimal" value={agencyPct} onChange={(e) => setAgencyPct(e.target.value)} error={a.error} />
          </Field>
          <Field label="Platform commission (%)" htmlFor="pol-platform-pct" error={p.error ?? undefined}>
            <Input id="pol-platform-pct" inputMode="decimal" value={platformPct} onChange={(e) => setPlatformPct(e.target.value)} error={p.error} />
          </Field>
        </div>
        <p className="rounded-xl bg-foreground/4 p-3 text-sm">
          {combined === null ? "Enter both percentages." : (
            <>Combined markup <strong>{formatBps(combined)}</strong>
              {ex && <> : on a {formatMoney(100_000, "USD")} supplier price the customer pays {formatMoney(ex.total, "USD")} (agency {formatMoney(ex.agency, "USD")} + platform {formatMoney(ex.platform, "USD")}). It is one markup in two parts, never added twice.</>}
            </>
          )}
        </p>
        <Field label="Commission base" htmlFor="pol-base" hint={base === "supplier_total" ? "The supplier's quoted total, taxes included." : "Only used when the supplier itemises its tax; otherwise the whole total is the base."}>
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
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={exemption} disabled={!agencyId} onChange={(e) => setExemption(e.target.checked)} />
          <span>Special rate for this agency (an exemption)</span>
        </label>
        <Field label="Reason" htmlFor="pol-reason" hint="Required. Kept in the audit history.">
          <Textarea id="pol-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
      </div>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </Modal>
  );
}

function Preview({ agencies }: { agencies: { id: number; name: string }[] }) {
  const [agencyId, setAgencyId] = useState("");
  const [product, setProduct] = useState<"flight" | "hotel">("flight");
  const [result, setResult] = useState<{ agency_bps: number; platform_bps: number; commission_base: CommissionBase; id: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setError(null);
    setResult(null);
    try {
      setResult(await financeApi.effectivePolicy(Number(agencyId), product));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not look that up.");
    }
  }
  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Which rate applies right now?" htmlFor="prev-agency" className="min-w-52 flex-1">
          <Select id="prev-agency" value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
            <option value="">Choose an agency</option>
            {agencies.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        </Field>
        <Field htmlFor="prev-product">
          <Select id="prev-product" value={product} onChange={(e) => setProduct(e.target.value as "flight" | "hotel")}>
            <option value="flight">Flights</option>
            <option value="hotel">Hotels</option>
          </Select>
        </Field>
        <Button variant="secondary" icon={ScanSearch} onClick={() => void run()} disabled={!agencyId}>Check</Button>
      </div>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      {result && (
        <p className="mt-3 text-sm">
          New quotes use agency <strong>{formatBps(result.agency_bps)}</strong> + platform <strong>{formatBps(result.platform_bps)}</strong> = <strong>{formatBps(result.agency_bps + result.platform_bps)}</strong> on {BASE_LABEL[result.commission_base]}
          {result.id ? ` (policy #${result.id})` : " (the configured defaults: no policy row found)"}.
        </p>
      )}
    </Card>
  );
}

export default function AdminCommissionPolicyPage() {
  const agenciesApi = useApi(() => financeApi.agencies(), []);
  const [filter, setFilter] = useState("");
  const policies = useApi(() => financeApi.policies(filter ? Number(filter) : undefined), [filter]);
  const [creating, setCreating] = useState(false);
  const [replacing, setReplacing] = useState<CommissionPolicy | null>(null);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const agencies = useMemo(() => agenciesApi.data?.agencies ?? [], [agenciesApi.data]);

  function end(p: CommissionPolicy) {
    const scheduled = p.state === "scheduled";
    setConfirm({
      title: scheduled ? "Cancel this scheduled policy?" : "End this policy now?",
      confirmLabel: scheduled ? "Cancel policy" : "End policy",
      tone: "danger",
      icon: StopCircle,
      body: (
        <p className="text-sm">
          {scheduled ? "It will never take effect." : "New quotes stop using it straight away and fall back to the next policy in force."} Existing bookings keep the rates they were quoted at.
        </p>
      ),
      run: async () => {
        await financeApi.endPolicy(p.id, "Ended from the admin console");
        toast.success(scheduled ? "Policy cancelled" : "Policy ended");
        policies.reload();
      },
    });
  }

  return (
    <div>
      <PageHeader
        title="Commission policy"
        description="The one place the markup on a booking is decided. Default: agency 1.8% + platform 1.2% = a combined 3% on the supplier price. Only you can change it; agencies see their rates read-only."
        actions={<Button icon={Plus} onClick={() => setCreating(true)}>New policy</Button>}
      />
      <Notice tone="info" icon={Percent} title="A policy is never edited">
        A change is a new policy with its own start time (never in the past). Each booking keeps the policy id and rates it was quoted at, so changes never alter existing bookings, invoices or earnings.
      </Notice>
      <div className="mt-4">
        <Preview agencies={agencies} />
        <Card className="p-0">
          <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
            <Field htmlFor="pol-filter" className="min-w-52">
              <Select id="pol-filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">All policies</option>
                {agencies.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            </Field>
          </div>
          {policies.error ? (
            <div className="p-4"><ErrorNotice message={policies.error} onRetry={policies.reload} /></div>
          ) : !policies.data ? (
            <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : policies.data.policies.length === 0 ? (
            <EmptyState icon={CalendarClock} title="No policies" description="Nothing matches that filter." />
          ) : (
            <Table>
              <THead>
                <TH>#</TH><TH>Applies to</TH><TH>Rates (agency + platform)</TH><TH>Base</TH><TH>State</TH><TH>Effective</TH><TH>Reason</TH><TH className="sticky end-0 bg-surface text-end">Action</TH>
              </THead>
              <tbody>
                {policies.data.policies.map((p) => {
                  const all = policies.data?.policies ?? [];
                  const live = p.state === "in_force" || p.state === "scheduled";
                  return (
                    <TR key={p.id}>
                      <TD className="tabular-nums text-muted">{p.id}</TD>
                      <TD>
                        <p className="font-medium">{p.agency_name ?? "All agencies"}</p>
                        <p className="text-xs text-muted">{PRODUCT_LABEL[p.product]}{p.is_exemption && <> · <Badge tone="brand">Special rate</Badge></>}</p>
                      </TD>
                      <TD className="whitespace-nowrap tabular-nums">
                        {formatBps(p.agency_bps)} + {formatBps(p.platform_bps)} = <span className="font-semibold">{formatBps(p.combined_bps)}</span>
                      </TD>
                      <TD className="text-xs">{p.commission_base === "supplier_total" ? "Supplier total" : "Base fare, excl. tax"}</TD>
                      <TD><PolicyStateBadge state={p.state} /></TD>
                      <TD className="whitespace-nowrap text-xs">{formatDateTime(p.effective_from)}{p.effective_to ? <><br />to {formatDateTime(p.effective_to)}</> : null}</TD>
                      <TD className="max-w-48 text-xs text-muted"><span title={p.created_by_email ?? undefined}>{p.reason}</span></TD>
                      <TD className="sticky end-0 bg-surface text-end">
                        {live ? (
                          soleGlobal(p, all)
                            ? <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => setReplacing(p)} title="This is the only policy in force for everyone, so it is replaced rather than ended.">Replace</Button>
                            : <Button size="sm" variant="secondary" icon={StopCircle} onClick={() => end(p)}>{p.state === "scheduled" ? "Cancel" : "End"}</Button>
                        ) : <span className="text-xs text-muted">—</span>}
                      </TD>
                    </TR>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
      {(creating || replacing) && <PolicyForm agencies={agencies} replacing={replacing} onClose={() => { setCreating(false); setReplacing(null); }} onCreated={policies.reload} />}
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
