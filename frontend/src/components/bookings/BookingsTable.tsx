"use client";

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Eye, FileText, RotateCcw, Search, Ticket } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Input, Select, Skeleton, TD, TH, THead, TR, Table } from "@/components/ui";
import { Pagination } from "@/components/agency/insights/shared";
import {
  bookingsApi, type BookingProduct, type BookingQuery, type BookingRefundStatus, type BookingRow, type BookingSort, type BookingTableChannel,
  type PaymentStatus, type SupplierStatus,
} from "@/lib/bookingsApi";
import { formatDate } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import { BookingDetailDrawer } from "./BookingDetailDrawer";
import {
  CHANNEL_LABEL, PAYMENT_META, PRODUCT_LABEL, REFUND_META, SUPPLIER_META, PaymentBadge, RefundBadge, SupplierBadge,
  bpsLabel, money, openInvoiceInNewTab, travelSummary, useAgencyOptions, type BookingsMode,
} from "./bookingParts";

const PAGE_SIZE = 25;
const DESC_FIRST: BookingSort[] = ["created", "total", "paid"];

type Filters = {
  payment_status: PaymentStatus | "";
  supplier_status: SupplierStatus | "";
  refund_status: BookingRefundStatus | "";
  product: BookingProduct | "";
  channel: BookingTableChannel | "";
  date_from: string;
  date_to: string;
  agency_id: string;
  settlement_status: NonNullable<BookingQuery["settlement_status"]>;
  supplier: NonNullable<BookingQuery["supplier"]>;
};
const NO_FILTERS: Filters = { payment_status: "", supplier_status: "", refund_status: "", product: "", channel: "", date_from: "", date_to: "", agency_id: "", settlement_status: "", supplier: "" };

const SETTLEMENT_META: Record<string, { label: string; tone: "neutral" | "info" | "warning" | "success" }> = {
  none: { label: "No earnings", tone: "neutral" },
  unsettled: { label: "Unsettled", tone: "warning" },
  in_settlement: { label: "In a settlement", tone: "info" },
  settled: { label: "Settled", tone: "success" },
};
const SUPPLIER_LABEL: Record<string, string> = { duffel: "Duffel (flights)", duffel_stays: "Duffel Stays (hotels)", "duffel+duffel_stays": "Duffel + Stays" };

type Column = {
  key: string;
  label: string;
  sort?: BookingSort;
  numeric?: boolean;
  adminOnly?: boolean;
  render: (b: BookingRow) => React.ReactNode;
};

const dash = <span className="text-muted">—</span>;
const mono = (v: string | null | undefined) => (v ? <span className="font-mono text-xs">{v}</span> : dash);
const commission = (bps: number, minor: number, currency: string) => (
  <span className="flex flex-col items-end leading-tight">
    <span>{money(minor, currency)}</span>
    <span className="text-[11px] text-muted">{bpsLabel(bps)}</span>
  </span>
);

const COLUMNS: Column[] = [
  { key: "ref", label: "Booking ref", sort: "ref", render: (b) => (
    <span className="inline-flex items-center gap-1.5">
      <span className="font-mono text-xs font-semibold">{b.public_ref}</span>
      {b.booked_by === "agency_staff" && <Badge tone="info">Staff</Badge>}
    </span>
  ) },
  {
    key: "customer", label: "Customer", sort: "customer",
    render: (b) => (
      <div className="min-w-40 max-w-56">
        <p className="truncate font-medium">{b.customer.name || "—"}</p>
        <p className="truncate text-xs text-muted">{b.customer.email || b.customer.phone || "—"}</p>
      </div>
    ),
  },
  { key: "agency", label: "Agency", adminOnly: true, render: (b) => <span className="whitespace-nowrap">{b.agency_name}{b.is_platform_owned && <Badge tone="brand" className="ms-1.5">Main site</Badge>}</span> },
  { key: "channel", label: "Channel", adminOnly: true, render: (b) => <span className="whitespace-nowrap">{CHANNEL_LABEL[b.channel] ?? b.channel}</span> },
  { key: "product", label: "Product", render: (b) => <span className="whitespace-nowrap">{PRODUCT_LABEL[b.product] ?? b.product}</span> },
  {
    key: "trip", label: "Travel / stay dates",
    render: (b) => {
      const t = travelSummary(b);
      return (
        <div className="min-w-44 max-w-64">
          <p className="truncate">{t.title}</p>
          {t.dates && <p className="truncate text-xs text-muted">{t.dates}</p>}
        </div>
      );
    },
  },
  { key: "supplier_ref", label: "Supplier ref", render: (b) => mono(b.supplier_reference) },
  { key: "payment", label: "Payment", sort: "payment", render: (b) => <PaymentBadge status={b.payment_status} /> },
  { key: "supplier", label: "Supplier", sort: "supplier", render: (b) => <SupplierBadge status={b.supplier_status} /> },
  { key: "refund", label: "Refund", sort: "refund", render: (b) => <RefundBadge status={b.refund_status} /> },
  { key: "subtotal", label: "Supplier subtotal", numeric: true, render: (b) => money(b.supplier_minor, b.currency) },
  { key: "agyc", label: "Agency markup", numeric: true, render: (b) => commission(b.agency_commission_bps, b.agency_commission_minor, b.currency) },
  { key: "pltc", label: "Platform fee", numeric: true, render: (b) => commission(b.platform_commission_bps, b.platform_commission_minor, b.currency) },
  { key: "tax", label: "Taxes", numeric: true, render: (b) => money(b.tax_minor, b.currency) },
  { key: "fee", label: "Fees", numeric: true, render: (b) => money(b.payment_fee_minor, b.currency) },
  { key: "total", label: "Total", sort: "total", numeric: true, render: (b) => <span className="font-semibold">{money(b.total_minor, b.currency)}</span> },
  { key: "paid", label: "Paid", sort: "paid", numeric: true, render: (b) => money(b.paid_minor, b.currency) },
  { key: "refunded", label: "Refunded", numeric: true, render: (b) => (b.refunded_minor > 0 ? <span className="text-danger">{money(b.refunded_minor, b.currency)}</span> : dash) },
  { key: "outstanding", label: "Outstanding", numeric: true, adminOnly: true, render: (b) => ((b.outstanding_minor ?? 0) > 0 ? <span className="text-warning">{money(b.outstanding_minor, b.currency)}</span> : dash) },
  { key: "net", label: "Net revenue", numeric: true, adminOnly: true, render: (b) => <span className="font-semibold">{money(b.net_revenue_minor, b.currency)}</span> },
  { key: "invoice", label: "Invoice", render: (b) => mono(b.invoice_number) },
  { key: "provider", label: "Payment provider", adminOnly: true, render: (b) => <span className="whitespace-nowrap capitalize">{b.payment_provider ?? "—"}</span> },
  { key: "supplier_name", label: "Supplier", adminOnly: true, render: (b) => <span className="whitespace-nowrap">{SUPPLIER_LABEL[b.supplier] ?? b.supplier}</span> },
  { key: "payment_ref", label: "Payment reference", render: (b) => mono(b.payment_reference) },
  { key: "agency_earned", label: "Agency earned", numeric: true, render: (b) => (b.agency_earned_minor ? money(b.agency_earned_minor, b.currency) : dash) },
  { key: "platform_earned", label: "Platform earned", numeric: true, adminOnly: true, render: (b) => (b.platform_earned_minor ? money(b.platform_earned_minor, b.currency) : dash) },
  {
    key: "settlement", label: "Settlement",
    render: (b) => { const m = SETTLEMENT_META[b.settlement_status] ?? SETTLEMENT_META.none; return <Badge tone={m.tone}>{m.label}</Badge>; },
  },
  { key: "created", label: "Created", sort: "created", render: (b) => <span className="whitespace-nowrap text-xs">{formatDate(b.created_at)}</span> },
];

// Opaque so scrolled columns slide underneath; the header variant re-adds the header row's faint tint on top.
const STICKY_TD = "sticky start-0 z-10 border-e border-border bg-surface";
const STICKY_TH = "sticky start-0 z-20 border-e border-border bg-surface bg-[linear-gradient(color-mix(in_srgb,var(--foreground)_3%,transparent),color-mix(in_srgb,var(--foreground)_3%,transparent))]";

export function BookingsTable({ mode }: { mode: BookingsMode }) {
  const admin = mode === "admin";
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<BookingSort>("created");
  const [descending, setDescending] = useState(true);
  const [offset, setOffset] = useState(0);
  const [openId, setOpenId] = useState<number | null>(null);
  const agencies = useAgencyOptions(mode);

  useEffect(() => {
    const next = search.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setQ(next);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, q]);

  const query: BookingQuery = {
    q: q || undefined,
    payment_status: filters.payment_status,
    supplier_status: filters.supplier_status,
    refund_status: filters.refund_status,
    product: filters.product,
    channel: filters.channel,
    date_from: filters.date_from || undefined,
    date_to: filters.date_to || undefined,
    agency_id: admin && filters.agency_id ? Number(filters.agency_id) : undefined,
    settlement_status: filters.settlement_status,
    supplier: admin ? filters.supplier : "",
    sort, descending, limit: PAGE_SIZE, offset,
  };
  const list = useApi(
    () => (admin ? bookingsApi.adminBookings(query) : bookingsApi.agencyBookings(query)),
    [admin, q, filters.payment_status, filters.supplier_status, filters.refund_status, filters.product, filters.channel, filters.date_from, filters.date_to, filters.agency_id, filters.settlement_status, filters.supplier, sort, descending, offset]
  );

  const setFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setOffset(0);
  };
  const filtersActive = Object.values(filters).some(Boolean) || q !== "";
  const clearAll = () => {
    setFilters(NO_FILTERS);
    setSearch("");
    setQ("");
    setOffset(0);
  };
  const toggleSort = (key: BookingSort) => {
    if (key === sort) setDescending((d) => !d);
    else {
      setSort(key);
      setDescending(DESC_FIRST.includes(key));
    }
    setOffset(0);
  };

  const columns = COLUMNS.filter((c) => admin || !c.adminOnly);
  const items = list.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-96">
            <Input icon={Search} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search reference, customer, email, payment reference, invoice…" aria-label="Search bookings" />
          </div>
          {filtersActive && <Button variant="ghost" size="sm" icon={RotateCcw} onClick={clearAll}>Clear filters</Button>}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Payment status">
            <Select value={filters.payment_status} onChange={(e) => setFilter("payment_status", e.target.value as Filters["payment_status"])}>
              <option value="">All</option>
              {Object.entries(PAYMENT_META).map(([v, m]) => <option key={v} value={v}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Supplier status">
            <Select value={filters.supplier_status} onChange={(e) => setFilter("supplier_status", e.target.value as Filters["supplier_status"])}>
              <option value="">All</option>
              {Object.entries(SUPPLIER_META).map(([v, m]) => <option key={v} value={v}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Refund status">
            <Select value={filters.refund_status} onChange={(e) => setFilter("refund_status", e.target.value as Filters["refund_status"])}>
              <option value="">All</option>
              {Object.entries(REFUND_META).map(([v, m]) => <option key={v} value={v}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Product">
            <Select value={filters.product} onChange={(e) => setFilter("product", e.target.value as Filters["product"])}>
              <option value="">All</option>
              {Object.entries(PRODUCT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Channel">
            <Select value={filters.channel} onChange={(e) => setFilter("channel", e.target.value as Filters["channel"])}>
              <option value="">All</option>
              {Object.entries(CHANNEL_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          {admin && (
            <Field label="Agency">
              <Select value={filters.agency_id} onChange={(e) => setFilter("agency_id", e.target.value)}>
                <option value="">All agencies</option>
                {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Settlement">
            <Select value={filters.settlement_status} onChange={(e) => setFilter("settlement_status", e.target.value as Filters["settlement_status"])}>
              <option value="">All</option>
              {Object.entries(SETTLEMENT_META).map(([v, m]) => <option key={v} value={v}>{m.label}</option>)}
            </Select>
          </Field>
          {admin && (
            <Field label="Supplier">
              <Select value={filters.supplier} onChange={(e) => setFilter("supplier", e.target.value as Filters["supplier"])}>
                <option value="">All</option>
                <option value="duffel">Duffel (flights)</option>
                <option value="duffel_stays">Duffel Stays (hotels)</option>
              </Select>
            </Field>
          )}
          <Field label="Created from">
            <Input type="date" value={filters.date_from} max={filters.date_to || undefined} onChange={(e) => setFilter("date_from", e.target.value)} />
          </Field>
          <Field label="Created to">
            <Input type="date" value={filters.date_to} min={filters.date_from || undefined} onChange={(e) => setFilter("date_to", e.target.value)} />
          </Field>
        </div>
      </div>

      {list.error ? (
        <ErrorNotice message={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Card padded={false} className="overflow-hidden">
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
          </div>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            icon={Ticket}
            title={filtersActive ? "No bookings match those filters" : "No bookings yet"}
            description={filtersActive ? "Try removing a filter or searching for something else." : admin ? "Bookings from every agency appear here once a traveller starts checkout." : "Once a traveller starts a flight or hotel checkout it appears here, with its payment, supplier and refund status."}
            action={filtersActive ? <Button variant="secondary" size="sm" onClick={clearAll}>Clear filters</Button> : undefined}
          />
        </Card>
      ) : (
        <Card padded={false} className="overflow-hidden">
          <div className={list.loading ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={list.loading}>
            {/* Phone: one card per booking. */}
            <ul className="divide-y divide-border md:hidden">
              {items.map((b) => {
                const t = travelSummary(b);
                return (
                  <li key={b.id}>
                    <button type="button" onClick={() => setOpenId(b.id)} className="block w-full space-y-2 px-4 py-3 text-start transition hover:bg-brand/3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold">{b.public_ref}</span>
                          {b.booked_by === "agency_staff" && <Badge tone="info">Staff</Badge>}
                        </span>
                        <span className="text-xs text-muted">{formatDate(b.created_at)}</span>
                      </div>
                      <p className="truncate text-sm font-medium">{b.customer.name || b.customer.email || "—"}{admin && <span className="font-normal text-muted"> · {b.agency_name}</span>}</p>
                      <p className="truncate text-xs text-muted">{t.title}{t.dates ? ` · ${t.dates}` : ""}</p>
                      <div className="flex flex-wrap gap-1.5">
                        <PaymentBadge status={b.payment_status} />
                        <SupplierBadge status={b.supplier_status} />
                        <RefundBadge status={b.refund_status} />
                      </div>
                      <p className="text-sm tabular-nums"><span className="font-semibold">{money(b.total_minor, b.currency)}</span> <span className="text-xs text-muted">charged · {money(b.paid_minor, b.currency)} paid{b.refunded_minor > 0 ? ` · ${money(b.refunded_minor, b.currency)} refunded` : ""}</span></p>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Tablet and up: the full table, scrolling sideways with the booking reference pinned. */}
            <div className="hidden md:block">
              <Table>
                <THead>
                  {columns.map((c, i) => {
                    const active = c.sort === sort;
                    const SortIcon = active ? (descending ? ArrowDown : ArrowUp) : ArrowUpDown;
                    return (
                      <TH key={c.key} className={`${c.numeric ? "text-end" : "text-start"} ${i === 0 ? STICKY_TH : ""}`}>
                        {c.sort ? (
                          <button
                            type="button"
                            onClick={() => toggleSort(c.sort!)}
                            aria-label={`Sort by ${c.label}`}
                            className={`inline-flex items-center gap-1 uppercase tracking-wider transition hover:text-foreground ${active ? "text-foreground" : ""}`}
                          >
                            {c.label}
                            <SortIcon className={`h-3 w-3 ${active ? "" : "opacity-40"}`} aria-hidden />
                          </button>
                        ) : (
                          c.label
                        )}
                      </TH>
                    );
                  })}
                  <TH className="text-end">Actions</TH>
                </THead>
                <tbody>
                  {items.map((b) => (
                    <TR key={b.id} onClick={() => setOpenId(b.id)}>
                      {columns.map((c, i) => (
                        <TD key={c.key} className={`${c.numeric ? "whitespace-nowrap text-end tabular-nums" : ""} ${i === 0 ? STICKY_TD : ""}`}>{c.render(b)}</TD>
                      ))}
                      <TD className="whitespace-nowrap text-end">
                        <div className="inline-flex gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <Button size="sm" variant="secondary" icon={Eye} onClick={() => setOpenId(b.id)}>Details</Button>
                          {b.invoice_id != null && (
                            <Button size="sm" variant="ghost" icon={FileText} aria-label={`Open invoice ${b.invoice_number ?? ""}`} title="Open invoice PDF" onClick={() => openInvoiceInNewTab(mode, b.invoice_id!)} />
                          )}
                        </div>
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </div>
          </div>
          <Pagination offset={offset} limit={PAGE_SIZE} total={list.data.total} onChange={setOffset} busy={list.loading} noun="bookings" />
        </Card>
      )}

      {openId !== null && <BookingDetailDrawer mode={mode} bookingId={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
