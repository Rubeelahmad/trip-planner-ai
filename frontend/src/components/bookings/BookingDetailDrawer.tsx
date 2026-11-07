"use client";

import { useState, type ReactNode } from "react";
import { ExternalLink, Eye, Landmark } from "lucide-react";
import { Badge, Button, CopyButton, Drawer, ErrorNotice, Field, Input, Select, Skeleton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/core/shared";
import { bookingsApi, type BookingDetail, type BookingRow } from "@/lib/bookingsApi";
import { financeApi, formatBps, type EarningStatus } from "@/lib/financeApi";
import { formatDateTime } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import { InvoicePreviewModal } from "./InvoicePreviewModal";
import {
  CHANNEL_LABEL, PRODUCT_LABEL, REFUND_REQUEST_META, InvoiceStatusBadge, PaymentBadge, RefundBadge, SupplierBadge,
  bpsLabel, money, openInvoiceInNewTab, travelSummary, type BookingsMode,
} from "./bookingParts";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border pt-4 first:border-0 first:pt-0">
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-sm">
      <span className="shrink-0 text-muted">{label}</span>
      <span className={`min-w-0 break-words text-end tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>{children}</span>
    </div>
  );
}

const mono = (v: string | null | undefined) => (v ? <span className="break-all font-mono text-xs">{v}</span> : <span className="text-muted">—</span>);

/** Short, safe "key: value" summary of an audit event's detail (primitive values only, long ones cut). */
function detailText(detail: Record<string, unknown>): string {
  return Object.entries(detail ?? {})
    .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${String(v).slice(0, 80)}`)
    .join(" · ");
}

const EARNING_STATUS: Record<EarningStatus, { label: string; tone: "neutral" | "info" | "warning" | "success" }> = {
  pending: { label: "Pending", tone: "neutral" }, payable: { label: "Payable", tone: "info" }, in_settlement: { label: "In a settlement", tone: "warning" }, paid: { label: "Paid", tone: "success" },
};
const SETTLEMENT_LABEL: Record<string, string> = { none: "No earnings", unsettled: "Unsettled", in_settlement: "In a settlement", settled: "Settled" };

/** Super Admin: the supplier's own commission on this booking (hotels), tracked apart from our markup. Estimated is an
 * expectation and is never counted as cash; actual is what the supplier confirmed it pays. */
function SupplierCommissionEditor({ booking, onSaved }: { booking: BookingRow; onSaved: () => void }) {
  const [kind, setKind] = useState<"estimated" | "actual">("estimated");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const [error, setError] = useState<string | null>(null);

  function review() {
    setError(null);
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) return setError("Enter the amount as a number, 0 or more.");
    const minor = Math.round(value * 100);
    setConfirm({
      title: "Record supplier commission?",
      confirmLabel: "Record",
      icon: Landmark,
      body: (
        <p className="text-sm">
          Record <strong>{money(minor, booking.currency)}</strong> as the <strong>{kind}</strong> supplier commission for {booking.public_ref}.{" "}
          {kind === "estimated" ? "An estimate is an expectation: it is never counted as cash received." : "Only record an actual amount the supplier has confirmed it pays."}
        </p>
      ),
      run: async () => {
        await financeApi.setSupplierCommission(booking.id, { kind, amount_minor: minor, note: note.trim() || undefined });
        toast.success("Supplier commission recorded");
        setAmount("");
        setNote("");
        onSaved();
      },
    });
  }

  return (
    <div className="space-y-3">
      <Row label="Estimated (an expectation, never cash)">{booking.supplier_commission_estimated_minor != null ? money(booking.supplier_commission_estimated_minor, booking.currency) : "Not recorded"}</Row>
      <Row label="Actual (confirmed by the supplier)">{booking.supplier_commission_actual_minor != null ? money(booking.supplier_commission_actual_minor, booking.currency) : "Not recorded"}</Row>
      <div className="grid gap-2 sm:grid-cols-[9rem_1fr]">
        <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value as "estimated" | "actual")}><option value="estimated">Estimated</option><option value="actual">Actual</option></Select></Field>
        <Field label={`Amount (${booking.currency})`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></Field>
      </div>
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      {error && <p className="text-sm text-danger">{error}</p>}
      <Button size="sm" variant="secondary" onClick={review} disabled={!amount.trim()}>Record</Button>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

/** The ledger rows behind this booking's fees (Super Admin sees them all; older bookings also show legacy commission rows). */
function EarningsForBooking({ bookingId }: { bookingId: number }) {
  const rows = useApi(() => financeApi.entries({ booking_id: bookingId, limit: 50 }), [bookingId]);
  if (rows.error) return <ErrorNotice message={rows.error} onRetry={rows.reload} />;
  if (!rows.data) return <Skeleton className="h-16 w-full" />;
  if (rows.data.items.length === 0) return <p className="text-sm text-muted">Nothing has been earned yet: earnings are calculated when the payment succeeds.</p>;
  return (
    <ul className="space-y-2">
      {rows.data.items.map((e) => (
        <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2 text-sm">
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={e.beneficiary === "agency" ? "brand" : "info"}>{e.beneficiary === "agency" ? "Agency" : "Platform"}</Badge>
            <span>{e.entry_type === "accrual" ? "Earned" : "Reversed (refund)"}</span>
            {e.rate_bps != null && <span className="text-xs text-muted">{formatBps(e.rate_bps)}</span>}
            <Badge tone={EARNING_STATUS[e.status].tone}>{EARNING_STATUS[e.status].label}</Badge>
          </span>
          <span className="font-semibold tabular-nums">{money(Number(e.amount_minor), e.currency)}</span>
          {e.settlement_reference && <span className="w-full text-xs text-muted">Paid with reference {e.settlement_reference}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Everything about one booking: price breakdown, the three separate statuses, references, invoices, refunds and the audit trail. */
export function BookingDetailDrawer({ mode, bookingId, onClose }: { mode: BookingsMode; bookingId: number; onClose: () => void }) {
  const detail = useApi<BookingDetail>(() => (mode === "admin" ? bookingsApi.adminBooking(bookingId) : bookingsApi.agencyBooking(bookingId)), [mode, bookingId]);
  const [preview, setPreview] = useState<{ id: number; number: string } | null>(null);
  const d = detail.data && !detail.loading ? detail.data : null;
  const b = d?.booking;
  const admin = mode === "admin";
  const trip = b ? travelSummary(b) : null;

  return (
    <>
      {/* Escape / backdrop close only the preview while it is open, not the drawer behind it. */}
      <Drawer
        open
        onClose={() => { if (!preview) onClose(); }}
        title={b ? <span className="font-mono">{b.public_ref}</span> : "Booking"}
        subtitle={b ? `${PRODUCT_LABEL[b.product]}${admin ? ` · ${b.agency_name}` : ""} · ${CHANNEL_LABEL[b.channel] ?? b.channel} · ${formatDateTime(b.created_at)}` : undefined}
        footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
      >
        {detail.error && !d ? (
          <ErrorNotice message={detail.error} onRetry={detail.reload} />
        ) : !d || !b || !trip ? (
          <div className="space-y-4">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <div className="space-y-5">
            <Section title="Status">
              <div className="grid gap-2 sm:grid-cols-3">
                {([["Payment", <PaymentBadge key="p" status={b.payment_status} />], ["Supplier", <SupplierBadge key="s" status={b.supplier_status} />], ["Refund", <RefundBadge key="r" status={b.refund_status} />]] as const).map(([label, badge]) => (
                  <div key={label} className="rounded-xl border border-border bg-background px-3 py-2">
                    <p className="mb-1 text-[11px] text-muted">{label}</p>
                    {badge}
                  </div>
                ))}
              </div>
            </Section>

            <Section title="Customer and trip">
              <p className="text-sm font-medium">{b.customer.name || "—"}</p>
              <p className="text-xs text-muted">{[b.customer.email, b.customer.phone].filter(Boolean).join(" · ") || "—"}</p>
              <p className="mt-2 text-sm">{trip.title}</p>
              {trip.dates && <p className="text-xs text-muted">{trip.dates}</p>}
            </Section>

            <Section title="Price breakdown">
              {b.booked_by === "agency_staff" && <Row label="Booked by">Agency staff for a customer they already charged: no agency markup</Row>}
              <Row label="Supplier subtotal">{money(b.supplier_minor, b.currency)}</Row>
              {b.agency_commission_minor > 0 && (
                <Row label={Number(b.calc_version) >= 5 ? `Agency markup (${bpsLabel(b.agency_commission_bps)})` : `Agency commission, legacy (${bpsLabel(b.agency_commission_bps)})`}>
                  {money(b.agency_commission_minor, b.currency)}
                </Row>
              )}
              {b.platform_commission_minor > 0 && (
                <Row label={Number(b.calc_version) >= 5 ? `Platform fee (${bpsLabel(b.platform_commission_bps)}), not refundable` : b.platform_fee_minor === 0 && b.is_platform_owned ? `Direct-booking markup (${bpsLabel(b.platform_commission_bps)})` : `Platform commission, legacy (${bpsLabel(b.platform_commission_bps)})`}>
                  {money(b.platform_commission_minor, b.currency)}
                </Row>
              )}
              <Row label={`Taxes (${bpsLabel(b.tax_bps)})`}>{money(b.tax_minor, b.currency)}</Row>
              <Row label="Payment fee">{money(b.payment_fee_minor, b.currency)}</Row>
              <div className="my-1 border-t border-border" />
              <Row label="Total charged" strong>{money(b.total_minor, b.currency)}</Row>
              {b.platform_fee_minor > 0 && (
                <Row label={`Platform fee owed by the agency (${bpsLabel(b.platform_fee_bps)}) — not charged to the traveller`}>{money(b.platform_fee_minor, b.currency)}</Row>
              )}
              <Row label="Paid">{money(b.paid_minor, b.currency)}</Row>
              <Row label="Refunded">{money(b.refunded_minor, b.currency)}</Row>
              {admin && (
                <>
                  <Row label="Outstanding">{money(b.outstanding_minor, b.currency)}</Row>
                  <Row label={b.is_platform_owned ? "Platform revenue, net of refunds (platform fee or direct markup)" : "Platform revenue, net of refunds"} strong>
                    {money(b.net_revenue_minor, b.currency)}
                  </Row>
                </>
              )}
            </Section>

            <Section title="Platform fee and ledger">
              <Row label="Fee policy">{b.policy_id != null ? `#${b.policy_id}` : "Legacy pricing (before policies)"}</Row>
              {admin && b.pricing && (
                <>
                  <Row label="Fee base">{String(b.pricing.commission_base ?? "supplier_total") === "supplier_total" ? "Supplier total" : "Base fare excluding supplier tax"}</Row>
                  <Row label="Quoted at">{b.pricing.quote_created_at ? formatDateTime(String(b.pricing.quote_created_at)) : "—"}</Row>
                  <Row label="Quote valid until">{b.pricing.quote_expires_at ? formatDateTime(String(b.pricing.quote_expires_at)) : "—"}</Row>
                  <Row label="Supplier offer">{mono(b.pricing.offer_reference ? String(b.pricing.offer_reference) : null)}</Row>
                  <Row label="Supplier price check">{b.pricing.validation === "revalidated" ? "Re-checked with the supplier before payment" : String(b.pricing.validation ?? "—")}</Row>
                </>
              )}
              {b.agency_earned_minor > 0 && <Row label="Agency commission earned (legacy)">{money(b.agency_earned_minor, b.currency)}</Row>}
              <Row label={b.platform_fee_minor > 0 ? "Platform fee charged" : "Platform revenue accrued"}>{money(b.platform_earned_minor ?? 0, b.currency)}</Row>
              <Row label="Reversed by refunds">{money(b.commission_reversed_minor, b.currency)}</Row>
              {b.agency_earned_minor > 0 && <Row label="Legacy settlement">{SETTLEMENT_LABEL[b.settlement_status] ?? b.settlement_status}</Row>}
              <p className="mt-1 text-[11px] text-muted">Charged means calculated from the fee policy; the agency pays it to Plan To Travel, and Super Admin records each payment.</p>
              {admin && <div className="mt-3"><EarningsForBooking bookingId={b.id} /></div>}
            </Section>

            {admin && (
              <Section title="Supplier commission (hotel)">
                <SupplierCommissionEditor booking={b} onSaved={detail.reload} />
              </Section>
            )}

            <Section title="References">
              <Row label="Booking reference">{mono(b.public_ref)}</Row>
              <Row label="Supplier reference">{mono(b.supplier_reference)}</Row>
              <Row label="Payment provider">{b.payment_provider ? <span className="capitalize">{b.payment_provider}</span> : mono(null)}</Row>
              <Row label="Payment reference">
                {b.payment_reference ? (
                  <span className="inline-flex items-center gap-2">{mono(b.payment_reference)}<span className="overflow-hidden rounded-md border border-border"><CopyButton value={b.payment_reference} /></span></span>
                ) : mono(null)}
              </Row>
              <Row label="Invoice">{mono(b.invoice_number)}</Row>
              {b.credit_notes > 0 && <Row label="Credit notes">{b.credit_notes}</Row>}
            </Section>

            <Section title="Invoices and credit notes">
              {d.invoices.length === 0 ? (
                <p className="text-sm text-muted">{b.payment_status === "succeeded" ? "No invoice has been issued yet." : "An invoice is issued once the booking is paid."}</p>
              ) : (
                <ul className="space-y-2">
                  {d.invoices.map((inv) => (
                    <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                          <span className="font-mono text-xs">{inv.invoice_number}</span>
                          <Badge tone={inv.kind === "invoice" ? "brand" : "warning"}>{inv.kind === "invoice" ? "Invoice" : "Credit note"}</Badge>
                          <InvoiceStatusBadge status={inv.status} />
                        </p>
                        <p className="mt-0.5 text-xs text-muted tabular-nums">{inv.kind === "credit_note" ? "-" : ""}{money(inv.total_minor, inv.currency)} · {formatDateTime(inv.issued_at)}</p>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" variant="secondary" icon={Eye} onClick={() => setPreview({ id: inv.id, number: inv.invoice_number })}>Preview</Button>
                        <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => openInvoiceInNewTab(mode, inv.id)}>Open</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Refunds">
              {d.refunds.length === 0 ? (
                <p className="text-sm text-muted">No refund has been requested for this booking.</p>
              ) : (
                <ul className="space-y-2">
                  {d.refunds.map((r) => {
                    const meta = REFUND_REQUEST_META[r.status] ?? { label: r.status, tone: "neutral" as const };
                    return (
                      <li key={r.id} className="rounded-xl border border-border bg-background px-3 py-2 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-2"><span className="font-mono text-xs">{r.public_ref}</span><Badge tone={meta.tone}>{meta.label}</Badge></span>
                          <span className="font-semibold tabular-nums">{money(r.approved_cents ?? r.requested_cents, r.currency)}</span>
                        </div>
                        <p className="mt-1 text-xs text-muted">Requested {formatDateTime(r.requested_at)}{r.completed_at ? ` · completed ${formatDateTime(r.completed_at)}` : ""}</p>
                        {r.reason && <p className="mt-1 text-xs">{r.reason}</p>}
                        {r.decision_note && <p className="mt-1 text-xs text-muted">Decision note: {r.decision_note}</p>}
                        {r.failure_reason && <p className="mt-1 text-xs text-danger">{r.failure_reason}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>

            <Section title="Audit timeline">
              {d.timeline.length === 0 ? (
                <p className="text-sm text-muted">No recorded events yet.</p>
              ) : (
                <ol className="space-y-3 border-s border-border ps-4">
                  {d.timeline.map((e) => (
                    <li key={e.id} className="relative text-sm">
                      <span aria-hidden className="absolute -start-[21px] top-1.5 h-2 w-2 rounded-full bg-brand" />
                      <p className="font-medium capitalize">{e.event.replace(/_/g, " ")}</p>
                      <p className="text-xs text-muted">{formatDateTime(e.created_at)} · {e.actor_type}{e.refund ? ` · ${e.refund}` : ""}</p>
                      {detailText(e.detail) && <p className="mt-0.5 break-words text-xs text-muted">{detailText(e.detail)}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </Section>
          </div>
        )}
      </Drawer>
      {preview && <InvoicePreviewModal mode={mode} invoiceId={preview.id} invoiceNumber={preview.number} onClose={() => setPreview(null)} />}
    </>
  );
}
