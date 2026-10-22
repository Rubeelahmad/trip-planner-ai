"use client";

import Link from "next/link";

import { useEffect, useState } from "react";
import { Clock, Search, Ticket, XCircle } from "lucide-react";
import {
  Badge, Button, Card, EmptyState, ErrorNotice, Input, Modal, Skeleton, TD, TH, THead, TR, Table, Tabs,
  type BadgeTone,
} from "@/components/ui";
import { Pagination, RelativeTime } from "@/components/agency/insights/shared";
import {
  agencyApi,
  type Booking,
  type BookingChannel,
  type BookingDashboardStatus,
  type CancellationQuote,
  type CancellationResult,
} from "@/lib/b2bApi";
import { ApiError } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { formatMoney } from "@/lib/format";

const PAGE_SIZE = 25;
type StatusFilter = BookingDashboardStatus | "all";

const STATUS_META: Record<BookingDashboardStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pending", tone: "neutral" },
  on_hold: { label: "On hold", tone: "warning" },
  booked: { label: "Booked", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

/** One clear badge per booking: not just "failed" but whether the customer's money has been collected, and what a
 * person has to do about it. */
function bookingBadge(b: Booking): { label: string; tone: BadgeTone; hint?: string } {
  const paid = Boolean(b.payment_collected_by) || b.booking_value_cents != null;
  if (b.booking_status === "failed") {
    return paid
      ? { label: "Paid · action needed", tone: "danger", hint: "Payment received but the flight could not be ticketed. Rebook or refund the customer." }
      : { label: "Failed", tone: "danger" };
  }
  if (b.booking_status === "booked" && b.source === "hotel_booking") {
    return { label: "Paid · confirm hotel", tone: "warning", hint: "Payment received. Contact the customer to confirm the hotel, or send a payment link if one is needed." };
  }
  if (b.booking_status === "pending") return { label: "Awaiting payment", tone: "neutral" };
  return STATUS_META[b.booking_status];
}

const CHANNEL_LABEL: Record<string, string> = {
  flight_booking: "Flight",
  flight_booking_hold: "Flight (hold)",
  hotel_booking: "Hotel",
};

function GatewayBadge({ booking }: { booking: Booking }) {
  if (!booking.payment_collected_by) return <span className="text-muted">—</span>;
  const gateway = booking.flight_payment_gateway;
  const label = booking.payment_collected_by === "agency" ? "Agency-collected" : gateway === "sandbox" ? "Sandbox (test)" : gateway === "paddle" ? "Paddle (before travel moved off Paddle)" : "Stripe";
  return <span>{label}</span>;
}

function BookingValue({ booking }: { booking: Booking }) {
  if (booking.booking_value_cents != null && booking.booking_currency) {
    return <span className="font-semibold tabular-nums">{formatMoney(booking.booking_value_cents, booking.booking_currency)}</span>;
  }
  if (booking.revalidated_amount && booking.revalidated_currency) {
    return (
      <span className="font-semibold tabular-nums">
        {formatMoney(Math.round(Number(booking.revalidated_amount) * 100), booking.revalidated_currency)}
      </span>
    );
  }
  return <span className="text-muted">—</span>;
}

/** `booked`/`on_hold` with a real Duffel order is the same condition
 * repo.get_booked_flight_order_for_agency gates on server-side — this is
 * just so the button doesn't show where it would 404. */
function isCancellable(b: Booking): boolean {
  return (b.booking_status === "booked" || b.booking_status === "on_hold") && !!b.duffel_order_id;
}

function CancelBookingModal({
  booking, isAgencyAdmin, onClose, onCancelled,
}: {
  booking: Booking;
  isAgencyAdmin: boolean;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const [quote, setQuote] = useState<CancellationQuote | null>(null);
  const [result, setResult] = useState<CancellationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const q = await agencyApi.bookings.cancelQuote(booking.id);
        if (!cancelled) setQuote(q);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Could not quote this cancellation.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [booking.id]);

  async function confirm() {
    setConfirming(true);
    setError(null);
    try {
      const res = await agencyApi.bookings.cancelConfirm(booking.id);
      setResult(res);
      onCancelled();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not cancel this booking — please try again.");
    } finally {
      setConfirming(false);
    }
  }

  return (
    <Modal open title="Request cancellation" description={`${booking.name} · ${booking.booking_reference || "—"}`} onClose={onClose} size="sm">
      {result ? (
        <div className="space-y-3 text-sm">
          <p className="font-semibold text-success">Cancellation requested.</p>
          <p className="text-muted">
            Request <span className="font-mono">{result.refund_request}</span> was sent to the Plan To Travel team. {result.message} Nothing is cancelled or refunded until
            they approve it; you can follow it under Refunds &amp; payments.
          </p>
          <Button className="w-full" onClick={onClose}>
            Done
          </Button>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          {loading && <Skeleton className="h-16 w-full" />}
          {error && <ErrorNotice message={error} />}
          {!loading && quote && (
            <>
              <p className="text-muted">
                The airline would refund{" "}
                <strong className="text-foreground">
                  {quote.refund_amount && quote.refund_currency ? formatMoney(Math.round(Number(quote.refund_amount) * 100), quote.refund_currency) : "no refund"}
                </strong>{" "}
                of its fare. Confirming sends a cancellation and refund request to the Plan To Travel team; the ticket is cancelled with the airline and the customer
                refunded only when they approve it.
              </p>
              {!isAgencyAdmin ? (
                <p className="rounded-xl border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
                  Only an agency admin can request a cancellation.
                </p>
              ) : (
                <Button variant="danger" className="w-full" icon={XCircle} loading={confirming} onClick={confirm}>
                  {confirming ? "Sending…" : "Request cancellation"}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/** The original leads-based booking log, unchanged apart from living under the Bookings page's "Booking log" tab. */
export function LegacyAgencyBookingLog() {
  const { isAgencyAdmin } = useDashboard();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [channel, setChannel] = useState<BookingChannel | "all">("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);

  useEffect(() => {
    const next = search.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setQ(next);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, q]);

  const bookings = useApi(
    () =>
      agencyApi.bookings.list({
        status: status === "all" ? null : status,
        channel: channel === "all" ? null : channel,
        q: q || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    [status, channel, q, offset]
  );
  const totals = useApi(() => agencyApi.bookings.totals(), []);

  return (
    <div>
      <p className="mb-4 max-w-3xl text-sm text-muted">
        Every real flight or hotel purchase your travelers have made — payment status, booking reference and Duffel order state.
      </p>

      {totals.data && totals.data.by_currency.length > 0 && (
        <div className="mb-5 grid gap-3 sm:grid-cols-3">
          {totals.data.by_currency.map((t) => (
            <Card key={t.currency}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t.currency} bookings</p>
              <p className="mt-1 text-2xl font-bold tabular-nums">{formatMoney(t.total_value_cents, t.currency)}</p>
              <p className="mt-1 text-xs text-muted">
                {t.booking_count} booking{t.booking_count === 1 ? "" : "s"} · {formatMoney(t.total_commission_cents, t.currency)} commission
              </p>
            </Card>
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs
          value={status}
          onChange={(v) => {
            setStatus(v as StatusFilter);
            setOffset(0);
          }}
          options={[
            { value: "all", label: "All" },
            { value: "pending", label: "Pending" },
            { value: "on_hold", label: "On hold" },
            { value: "booked", label: "Booked" },
            { value: "failed", label: "Failed" },
          ]}
        />
        <div className="flex items-center gap-2">
          <Tabs
            value={channel}
            onChange={(v) => {
              setChannel(v as BookingChannel | "all");
              setOffset(0);
            }}
            options={[
              { value: "all", label: "All channels" },
              { value: "flight_booking", label: "Flight" },
              { value: "flight_booking_hold", label: "Flight (hold)" },
              { value: "hotel_booking", label: "Hotel" },
            ]}
          />
          <Input
            icon={Search}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, email, phone, reference…"
            className="w-64"
          />
        </div>
      </div>

      {bookings.error && <ErrorNotice message={bookings.error} onRetry={bookings.reload} />}
      {!bookings.error && !bookings.data && (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Card key={i}>
              <Skeleton className="h-4 w-48" />
              <Skeleton className="mt-2 h-3 w-32" />
            </Card>
          ))}
        </div>
      )}
      {!bookings.error && bookings.data && bookings.data.bookings.length === 0 && (
        <EmptyState
          icon={Ticket}
          title={q || status !== "all" || channel !== "all" ? "No bookings match that filter" : "No bookings yet"}
          description="Once a traveler completes a real flight or hotel purchase, it'll show up here."
        />
      )}
      {!bookings.error && bookings.data && bookings.data.bookings.length > 0 && (
        <>
          <Table>
            <THead>
              <TH>Customer</TH>
              <TH>Channel</TH>
              <TH>Reference</TH>
              <TH>Amount</TH>
              <TH>Commission</TH>
              <TH>Paid via</TH>
              <TH>Status</TH>
              <TH>Created</TH>
              <TH className="text-right">Actions</TH>
            </THead>
            <tbody>
              {bookings.data.bookings.map((b) => (
                <TR key={b.id}>
                  <TD>
                    <p className="font-medium">{b.name}</p>
                    <p className="text-xs text-muted">{b.email || b.phone || "—"}</p>
                  </TD>
                  <TD>{CHANNEL_LABEL[b.source] || b.source}</TD>
                  <TD className="font-mono text-xs">
                    {b.booking_reference || "—"}
                    {b.order_type === "hold" && b.hold_expires_at && (
                      <span className="mt-0.5 flex items-center gap-1 text-[11px] text-warning">
                        <Clock className="h-3 w-3" aria-hidden />
                        Pay by <RelativeTime iso={b.hold_expires_at} />
                      </span>
                    )}
                  </TD>
                  <TD>
                    <BookingValue booking={b} />
                  </TD>
                  <TD className="tabular-nums">{b.commission_cents != null ? formatMoney(b.commission_cents, b.booking_currency || "USD") : "—"}</TD>
                  <TD>
                    <GatewayBadge booking={b} />
                  </TD>
                  <TD>
                    <Badge tone={bookingBadge(b).tone}>{bookingBadge(b).label}</Badge>
                    {bookingBadge(b).hint && (
                      <p className="mt-1 max-w-56 text-[11px] leading-snug text-muted">
                        {bookingBadge(b).hint}{" "}
                        <Link href="/agency/refunds" className="font-semibold text-brand hover:underline">Open Refunds &amp; payments</Link>
                      </p>
                    )}
                    {b.booking_status === "failed" && b.error_message && (
                      <p className="mt-1 max-w-56 truncate text-[11px] text-danger" title={b.error_message}>
                        {b.error_message}
                      </p>
                    )}
                  </TD>
                  <TD>
                    <RelativeTime iso={b.created_at} className="text-xs text-muted" />
                  </TD>
                  <TD className="text-right">
                    {isCancellable(b) && (
                      <Button variant="secondary" size="sm" icon={XCircle} onClick={() => setCancelTarget(b)}>
                        Cancel
                      </Button>
                    )}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
          <div className="mt-4">
            <Pagination offset={offset} limit={PAGE_SIZE} total={bookings.data.total} onChange={setOffset} busy={bookings.loading} noun="bookings" />
          </div>
        </>
      )}

      {cancelTarget && (
        <CancelBookingModal
          booking={cancelTarget}
          isAgencyAdmin={isAgencyAdmin}
          onClose={() => setCancelTarget(null)}
          onCancelled={bookings.reload}
        />
      )}
    </div>
  );
}
