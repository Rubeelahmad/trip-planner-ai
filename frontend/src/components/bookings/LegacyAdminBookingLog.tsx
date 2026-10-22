"use client";

import { useEffect, useState } from "react";
import { Clock, Search, Ticket } from "lucide-react";
import {
  Badge, Card, EmptyState, ErrorNotice, Input, Skeleton, TD, TH, THead, TR, Table, Tabs,
  type BadgeTone,
} from "@/components/ui";
import { Pagination, RelativeTime } from "@/components/agency/insights/shared";
import { adminApi, type AdminBooking, type BookingChannel, type BookingDashboardStatus } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatMoney } from "@/lib/format";

const PAGE_SIZE = 25;
type StatusFilter = BookingDashboardStatus | "all";

const STATUS_META: Record<BookingDashboardStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pending", tone: "neutral" },
  on_hold: { label: "On hold", tone: "warning" },
  booked: { label: "Booked", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

const CHANNEL_LABEL: Record<string, string> = {
  flight_booking: "Flight",
  flight_booking_hold: "Flight (hold)",
  hotel_booking: "Hotel",
};

function GatewayLabel({ booking }: { booking: AdminBooking }) {
  if (!booking.payment_collected_by) return <span className="text-muted">—</span>;
  if (booking.payment_collected_by === "agency") return <span>Agency-collected</span>;
  return <span>{({ stripe: "Stripe", sandbox: "Sandbox (test)", paddle: "Paddle (before travel moved off Paddle)" } as Record<string, string>)[booking.flight_payment_gateway ?? ""] ?? "—"}</span>;
}

function BookingValue({ booking }: { booking: AdminBooking }) {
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

/** The platform-wide booking log — every real flight/hotel purchase from
 * every agency, read-only (same convention as the admin leads page: the
 * super admin sees everything, managing it stays each agency's own job).
 * No dedicated agency-id dropdown — `q` already matches the agency's own
 * name server-side (repo.list_all_bookings), same as admin leads. */
export function LegacyAdminBookingLog() {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [channel, setChannel] = useState<BookingChannel | "all">("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);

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
      adminApi.bookings.list({
        status: status === "all" ? null : status,
        channel: channel === "all" ? null : channel,
        q: q || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    [status, channel, q, offset]
  );
  const totals = useApi(() => adminApi.bookings.totals(), []);

  return (
    <div>
      <p className="mb-4 max-w-3xl text-sm text-muted">
        Every real flight or hotel purchase across every agency, plus the platform&apos;s own commission on each.
      </p>

      {totals.data && totals.data.by_currency.length > 0 && (
        <div className="mb-5 grid gap-3 sm:grid-cols-3">
          {totals.data.by_currency.map((t) => (
            <Card key={t.currency}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t.currency} bookings</p>
              <p className="mt-1 text-2xl font-bold tabular-nums">{formatMoney(t.total_value_cents, t.currency)}</p>
              <p className="mt-1 text-xs text-muted">
                {t.booking_count} booking{t.booking_count === 1 ? "" : "s"} · {formatMoney(t.total_commission_cents, t.currency)} platform commission
              </p>
            </Card>
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs
          value={status}
          onChange={(v) => {
            setStatus(v);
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
              setChannel(v);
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
            placeholder="Search by name, email, agency, reference…"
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
          description="Once a traveler completes a real flight or hotel purchase through any agency, it'll show up here."
        />
      )}
      {!bookings.error && bookings.data && bookings.data.bookings.length > 0 && (
        <>
          <Table>
            <THead>
              <TH>Customer</TH>
              <TH>Agency</TH>
              <TH>Channel</TH>
              <TH>Reference</TH>
              <TH>Amount</TH>
              <TH>Platform commission</TH>
              <TH>Paid via</TH>
              <TH>Status</TH>
              <TH>Created</TH>
            </THead>
            <tbody>
              {bookings.data.bookings.map((b) => (
                <TR key={b.id}>
                  <TD>
                    <p className="font-medium">{b.name}</p>
                    <p className="text-xs text-muted">{b.email || b.phone || "—"}</p>
                  </TD>
                  <TD>{b.agency_name}</TD>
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
                    <GatewayLabel booking={b} />
                  </TD>
                  <TD>
                    <Badge tone={STATUS_META[b.booking_status].tone}>{STATUS_META[b.booking_status].label}</Badge>
                    {b.booking_status === "failed" && b.error_message && (
                      <p className="mt-1 max-w-56 truncate text-[11px] text-danger" title={b.error_message}>
                        {b.error_message}
                      </p>
                    )}
                  </TD>
                  <TD>
                    <RelativeTime iso={b.created_at} className="text-xs text-muted" />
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
    </div>
  );
}
