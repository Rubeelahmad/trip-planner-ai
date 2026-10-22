"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import clsx from "clsx";
import { Check, CheckCircle2, Clock, FileText, LifeBuoy, Search, ShieldCheck } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { Button, Card, Field, Input, Textarea } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { isOverdue, formatDue } from "@/components/refunds/refundShared";
import { API_BASE_URL, ApiError } from "@/lib/api";
import { paymentsApi, type CustomerRefundStatus, type PublicRefund } from "@/lib/b2bApi";
import { bookingsApi, type MyBooking, type PaymentStatus, type SupplierStatus } from "@/lib/bookingsApi";
import { formatMoney } from "@/lib/format";
import { useApi } from "@/lib/useApi";

const DEFAULT_HOURS = 24;

type Tone = "wait" | "ok" | "bad";

/** What a customer is told for each state. "Approved" is not "refunded": money has only moved when the payment provider confirms. */
function statusInfo(status: CustomerRefundStatus, hours: number): { label: string; tone: Tone; text: string } {
  switch (status) {
    case "requested":
      return { label: "Waiting for review", tone: "wait", text: `We've received your request. Nothing has been refunded yet. We'll update you within ${hours} hours.` };
    case "under_review":
      return { label: "Under review", tone: "wait", text: `Our team is reviewing your request. Nothing has been refunded yet. We'll update you within ${hours} hours of your request.` };
    case "needs_info":
      return { label: "More information needed", tone: "wait", text: "We need a little more information before we can decide. See the note below; your travel agency can help you with it." };
    case "approved":
      return { label: "Approved", tone: "wait", text: "Approved. It is being sent to your original payment method and is not complete until your payment provider confirms it." };
    case "processing":
      return { label: "Sent to your payment provider", tone: "wait", text: "Your refund has been sent to your original payment method. It is complete once your payment provider confirms it." };
    case "succeeded":
      return { label: "Refunded", tone: "ok", text: "Your refund was issued to your original payment method. Banks usually take 5 to 10 business days to show it." };
    case "rejected":
      return { label: "Not approved", tone: "bad", text: "We could not approve this refund. The reason is below." };
    case "failed":
      return { label: "Problem with the refund", tone: "bad", text: "We couldn't complete the refund. Our team has been told and will contact you. You don't need to do anything." };
    case "cancelled":
      return { label: "Cancelled", tone: "bad", text: "This request was cancelled." };
  }
}

const FLOW = ["Request received", "Under review", "Approved", "Sent to your payment method", "Refunded"];
const FLOW_INDEX: Partial<Record<CustomerRefundStatus, number>> = { requested: 0, under_review: 1, needs_info: 1, approved: 2, processing: 3, succeeded: 5 };

type StepState = "done" | "current" | "todo" | "bad";

function stepsFor(status: CustomerRefundStatus): { label: string; state: StepState }[] {
  if (status === "rejected") return [{ label: FLOW[0], state: "done" }, { label: FLOW[1], state: "done" }, { label: "Not approved", state: "bad" }];
  if (status === "failed") return [...FLOW.slice(0, 3).map((label) => ({ label, state: "done" as const })), { label: "Problem with the refund", state: "bad" }];
  if (status === "cancelled") return [{ label: FLOW[0], state: "done" }, { label: "Cancelled", state: "bad" }];
  const cur = FLOW_INDEX[status] ?? 0;
  return FLOW.map((label, i) => ({
    label: i === 1 && status === "needs_info" ? "More information needed" : label,
    state: i < cur ? "done" : i === cur ? "current" : "todo",
  }));
}

function RefundSteps({ status }: { status: CustomerRefundStatus }) {
  return (
    <ol className="mt-3 space-y-2">
      {stepsFor(status).map((s) => (
        <li key={s.label} className="flex items-center gap-2.5 text-xs">
          <span
            className={clsx(
              "flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border",
              s.state === "done" && "border-success bg-success text-white",
              s.state === "current" && "border-brand bg-brand/15 text-brand",
              s.state === "bad" && "border-danger bg-danger/15 text-danger",
              s.state === "todo" && "border-border text-transparent",
            )}
            aria-hidden
          >
            {s.state === "done" ? <Check className="h-3 w-3" /> : <span className={clsx("h-1.5 w-1.5 rounded-full", s.state === "todo" ? "bg-transparent" : "bg-current")} />}
          </span>
          <span className={clsx(s.state === "todo" ? "text-muted" : "font-semibold")}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

interface RefundItem {
  reference: string;
  status: CustomerRefundStatus;
  currency: string;
  requested_cents: number;
  approved_cents: number | null;
  requested_at: string;
  review_due_at: string | null;
  note: string | null;
}

const toneClass: Record<Tone, string> = { ok: "bg-success/12 text-success", bad: "bg-danger/12 text-danger", wait: "bg-warning/15 text-warning" };

function RefundCard({ r, hours }: { r: RefundItem; hours: number }) {
  const s = statusInfo(r.status, hours);
  const late = isOverdue(r);
  return (
    <div className="rounded-2xl border border-border p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-mono text-xs font-semibold">{r.reference}</span>
        <span className={clsx("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold", toneClass[s.tone])}>
          {s.tone === "wait" && <Clock className="h-3 w-3" aria-hidden />} {s.label}
        </span>
      </div>
      <p className="mt-2 text-muted">
        {r.status === "succeeded" || r.status === "approved" || r.status === "processing" ? `${formatMoney(r.approved_cents ?? r.requested_cents, r.currency)}: ` : `You asked for ${formatMoney(r.requested_cents, r.currency)}. `}
        {s.text}
      </p>
      {late && <p className="mt-2 text-xs font-semibold text-warning">This is taking longer than we promised, and we&apos;re sorry. Your request is still being reviewed and we&apos;ll update you as soon as we can.</p>}
      {(r.status === "requested" || r.status === "under_review") && r.review_due_at && !late && <p className="mt-2 text-xs text-muted">Expected update by {formatDue(r.review_due_at)}.</p>}
      <RefundSteps status={r.status} />
      {r.note && <p className="mt-3 whitespace-pre-line rounded-xl bg-foreground/4 p-3 text-xs">Note from our team: {r.note}</p>}
    </div>
  );
}

const PAYMENT_LABEL: Record<PaymentStatus, string> = {
  awaiting_payment: "Waiting for payment",
  processing: "Payment is being verified",
  succeeded: "Paid",
  failed: "Payment did not go through",
  expired: "Payment link expired",
};

function supplierLabel(product: MyBooking["product"], status: SupplierStatus) {
  const what = product === "hotel" ? "Hotel booking" : product === "combined" ? "Flight and hotel booking" : "Airline booking";
  const state: Record<SupplierStatus, string> = {
    confirmed: "confirmed",
    pending: "waiting for confirmation",
    failed: "could not be completed",
    on_hold: "on hold",
    cancelled: "cancelled",
    manual_review: "being checked by our team",
  };
  return `${what} ${state[status] ?? status}`;
}

function describeTrip(b: MyBooking) {
  const d = b.details;
  const s = (k: string) => (d[k] == null || d[k] === "" ? null : String(d[k]));
  if (b.product === "hotel") return [s("hotel_name"), s("city")].filter(Boolean).join(", ") || null;
  const route = [s("origin"), s("destination")].filter(Boolean).join(" to ");
  return [route, s("departure_date")].filter(Boolean).join(" · ") || null;
}

function RefundView() {
  const params = useSearchParams();
  const tenant = useTenant();
  const policy = useApi(() => bookingsApi.refundPolicy(), []);
  const hours = policy.data?.review_hours ?? DEFAULT_HOURS;
  const [txn, setTxn] = useState(params.get("txn") ?? "");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<PublicRefund | null>(null);
  // What was actually looked up: later edits to the inputs do not change which booking the buttons below act on.
  const [looked, setLooked] = useState<{ txn: string; email: string } | null>(null);
  const [booking, setBooking] = useState<MyBooking | null>(null);
  // Older payments may have no booking record yet: they fall back to the plain refund lookup.
  const [legacy, setLegacy] = useState<PublicRefund[] | null>(null);

  const valid = txn.trim().length >= 8 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());

  async function lookup() {
    const t = txn.trim();
    const e = email.trim();
    setBusy(true);
    setError(null);
    try {
      const b = await bookingsApi.myBooking({ transaction_id: t, email: e });
      setBooking(b);
      setLegacy(null);
      setLooked({ txn: t, email: e });
    } catch (err) {
      const message = err instanceof Error ? err.message : "We couldn't look that up.";
      try {
        const r = await paymentsApi.refundStatus({ transaction_id: t, email: e });
        setBooking(null);
        setLegacy(r.refunds);
        setLooked({ txn: t, email: e });
      } catch {
        setBooking(null);
        setLegacy(null);
        setLooked(null);
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!looked) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await paymentsApi.requestRefund({ transaction_id: looked.txn, email: looked.email, reason: reason.trim() }));
      setReason("");
      await lookup();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "We couldn't send your request.");
      setBusy(false);
    }
  }

  async function openPdf(invoiceId: number) {
    if (!looked) return;
    // Opened synchronously from the click so the browser does not treat it as a popup; the address is set once the link exists.
    const w = window.open("", "_blank");
    if (w) w.opener = null;
    setPdfBusy(invoiceId);
    setError(null);
    try {
      const link = await bookingsApi.customerInvoiceLink({ transaction_id: looked.txn, email: looked.email, invoice_id: invoiceId });
      if (w) w.location.href = API_BASE_URL + link.url;
      else setError("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
    } catch (e) {
      w?.close();
      setError(e instanceof Error ? e.message : "We couldn't open that document.");
    } finally {
      setPdfBusy(null);
    }
  }

  const refunds: RefundItem[] = booking
    ? booking.refunds.map((r) => ({ reference: r.reference, status: r.status as CustomerRefundStatus, currency: booking.currency, requested_cents: r.requested_cents, approved_cents: r.approved_cents, requested_at: r.requested_at, review_due_at: r.review_due_at, note: r.note }))
    : (legacy ?? []).map((r) => ({ reference: r.reference, status: r.status, currency: r.currency, requested_cents: r.requested_cents, approved_cents: r.approved_cents, requested_at: r.requested_at, review_due_at: r.review_due_at, note: r.agency_note }));
  const canRequest = booking ? booking.can_request_refund : legacy !== null && !legacy.some((r) => ["requested", "under_review", "needs_info", "approved", "processing"].includes(r.status));
  const found = booking !== null || legacy !== null;

  return (
    <div className="mx-auto w-full max-w-lg space-y-6 px-4 py-14">
      <Card className="p-7">
        <h1 className="font-display text-2xl font-semibold">Your booking and refunds</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Find your booking to see where it stands, download your invoices and ask for a refund. A request is not a refund: every request is reviewed by our team, we update you within {hours} hours, and approved refunds go back to the payment method you used.{" "}
          <Link href={tenant.href("/booking-refund-policy")} className="font-semibold text-brand hover:underline">Read the refund policy</Link>
        </p>
        <form
          className="mt-6 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !busy) {
              setDone(null);
              void lookup();
            }
          }}
        >
          <Field label="Payment reference" hint="Shown on your payment confirmation (it starts with txn_).">
            <Input value={txn} onChange={(e) => setTxn(e.target.value)} placeholder="txn_…" autoComplete="off" />
          </Field>
          <Field label="Email used for the booking" hint="We use it to make sure this is your booking.">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </Field>
          <Button type="submit" icon={Search} loading={busy && !found} disabled={!valid || busy}>Find my booking</Button>
        </form>
        {error && <p className="mt-4 text-sm text-danger" role="alert">{error}</p>}
        <p className="mt-5 flex items-center gap-1.5 text-xs text-muted">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Your details are only used to look up your booking and handle your request.
        </p>
      </Card>

      {booking && (
        <Card className="p-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Booking <span className="font-mono text-base">{booking.reference}</span></h2>
          </div>
          {describeTrip(booking) && <p className="mt-1 text-sm text-muted">{describeTrip(booking)}</p>}
          <dl className="mt-4 grid gap-3 rounded-2xl border border-border bg-foreground/2.5 p-4 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted">Payment</dt><dd className="font-semibold">{PAYMENT_LABEL[booking.payment_status] ?? booking.payment_status}</dd></div>
            <div><dt className="text-xs text-muted">Your booking</dt><dd className="font-semibold">{supplierLabel(booking.product, booking.supplier_status)}{booking.supplier_reference ? ` (${booking.supplier_reference})` : ""}</dd></div>
            <div><dt className="text-xs text-muted">Amount paid</dt><dd className="font-semibold tabular-nums">{formatMoney(booking.paid_minor, booking.currency)}</dd></div>
            <div><dt className="text-xs text-muted">Amount refunded</dt><dd className="font-semibold tabular-nums">{formatMoney(booking.refunded_minor, booking.currency)}</dd></div>
          </dl>
          {booking.refunded_minor > 0 && booking.refunded_minor < booking.paid_minor && <p className="mt-2 text-xs text-muted">Part of this payment has been refunded.</p>}

          <div className="mt-6">
            <h3 className="text-sm font-semibold">Invoices and credit notes</h3>
            {booking.invoices.length === 0 ? (
              <p className="mt-2 text-sm text-muted">No documents have been issued for this booking yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border rounded-2xl border border-border">
                {booking.invoices.map((inv) => (
                  <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                    <span>
                      <span className="font-semibold">{inv.kind === "credit_note" ? "Credit note" : "Invoice"}</span> <span className="font-mono text-xs">{inv.number}</span>
                      <span className="block text-xs text-muted">Issued {new Date(inv.issued_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
                    </span>
                    <Button size="sm" variant="secondary" icon={FileText} loading={pdfBusy === inv.id} onClick={() => void openPdf(inv.id)}>Open PDF</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      {found && (
        <Card className="p-7">
          <h2 className="text-lg font-semibold">Refund requests</h2>
          {refunds.length === 0 ? (
            <p className="mt-2 text-sm text-muted">There are no refund requests for this payment yet.</p>
          ) : (
            <div className="mt-3 space-y-3">{refunds.map((r) => <RefundCard key={r.reference} r={r} hours={hours} />)}</div>
          )}
        </Card>
      )}

      {found && done && (
        <Card className="p-7 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-success/10 text-success ring-8 ring-success/15">
            <CheckCircle2 className="h-8 w-8" aria-hidden />
          </span>
          <h2 className="font-display mt-5 text-2xl font-semibold">We&apos;ve received your request</h2>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            It has been sent to our team for review. <strong>Nothing has been refunded yet</strong>: we&apos;ll update you within {hours} hours, and we will email you at each step.
          </p>
          <p className="mt-4 font-mono text-sm font-semibold">{done.reference}</p>
          <p className="mt-1 text-xs text-muted">Quote this number if you contact us.</p>
        </Card>
      )}

      {found && canRequest && !done && (
        <Card className="p-7">
          <h2 className="text-lg font-semibold">Request a refund</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Tell us why. Our team will review it and update you within {hours} hours. Nothing is returned until the request has been approved.
          </p>
          <div className="mt-4">
            <Field label="Why are you asking for a refund?">
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder="For example: my plans changed, or the flight wasn't confirmed." />
            </Field>
          </div>
          <div className="mt-5">
            <Button onClick={submit} loading={busy} disabled={busy || reason.trim().length < 5}>Send request</Button>
          </div>
        </Card>
      )}

      {tenant.agency?.contact_email && (
        <a href={`mailto:${tenant.agency.contact_email}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-foreground">
          <LifeBuoy className="h-4 w-4" aria-hidden /> Contact {tenant.agency.name}
        </a>
      )}
    </div>
  );
}

export default function RefundPage() {
  return (
    <PortalShell>
      <Suspense fallback={null}>
        <RefundView />
      </Suspense>
    </PortalShell>
  );
}
