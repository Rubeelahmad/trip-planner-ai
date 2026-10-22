"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Eye, FileText, RotateCcw, Search } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Input, Select, Skeleton, TD, TH, THead, TR, Table } from "@/components/ui";
import { Pagination } from "@/components/agency/insights/shared";
import { bookingsApi, type InvoiceRow, type InvoiceStatus } from "@/lib/bookingsApi";
import { formatDate } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import { BookingDetailDrawer } from "./BookingDetailDrawer";
import { InvoicePreviewModal } from "./InvoicePreviewModal";
import { INVOICE_STATUS_META, InvoiceStatusBadge, money, openInvoiceInNewTab, useAgencyOptions, type BookingsMode } from "./bookingParts";

const PAGE_SIZE = 25;
type Kind = "invoice" | "credit_note" | "";

const KindBadge = ({ kind }: { kind: InvoiceRow["kind"] }) => <Badge tone={kind === "invoice" ? "brand" : "warning"}>{kind === "invoice" ? "Invoice" : "Credit note"}</Badge>;

/** Credit notes are stored as positive amounts; shown negative so they read as money returned. */
const amount = (r: InvoiceRow) => `${r.kind === "credit_note" ? "-" : ""}${money(r.total_minor, r.currency)}`;

export function InvoicesTable({ mode }: { mode: BookingsMode }) {
  const admin = mode === "admin";
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Kind>("");
  const [status, setStatus] = useState<InvoiceStatus | "">("");
  const [agencyId, setAgencyId] = useState("");
  const [offset, setOffset] = useState(0);
  const [bookingId, setBookingId] = useState<number | null>(null);
  const [preview, setPreview] = useState<InvoiceRow | null>(null);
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

  const list = useApi(
    () => {
      const base = { q: q || undefined, kind, status, limit: PAGE_SIZE, offset };
      return admin ? bookingsApi.adminInvoices({ ...base, agency_id: agencyId ? Number(agencyId) : undefined }) : bookingsApi.agencyInvoices(base);
    },
    [admin, q, kind, status, agencyId, offset]
  );

  const filtersActive = q !== "" || kind !== "" || status !== "" || agencyId !== "";
  const clearAll = () => {
    setSearch("");
    setQ("");
    setKind("");
    setStatus("");
    setAgencyId("");
    setOffset(0);
  };
  const items = list.data?.items ?? [];

  const bookingLink = (r: InvoiceRow) => (
    <button type="button" onClick={() => setBookingId(r.booking_id)} className="font-mono text-xs font-semibold text-brand hover:underline">{r.booking_ref}</button>
  );

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-96">
            <Input icon={Search} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search invoice number, booking, customer…" aria-label="Search invoices" />
          </div>
          {filtersActive && <Button variant="ghost" size="sm" icon={RotateCcw} onClick={clearAll}>Clear filters</Button>}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Type">
            <Select value={kind} onChange={(e) => { setKind(e.target.value as Kind); setOffset(0); }}>
              <option value="">Invoices and credit notes</option>
              <option value="invoice">Invoices</option>
              <option value="credit_note">Credit notes</option>
            </Select>
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => { setStatus(e.target.value as InvoiceStatus | ""); setOffset(0); }}>
              <option value="">All</option>
              {Object.entries(INVOICE_STATUS_META).map(([v, m]) => <option key={v} value={v}>{m.label}</option>)}
            </Select>
          </Field>
          {admin && (
            <Field label="Agency">
              <Select value={agencyId} onChange={(e) => { setAgencyId(e.target.value); setOffset(0); }}>
                <option value="">All agencies</option>
                {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </Field>
          )}
        </div>
      </div>

      {list.error ? (
        <ErrorNotice message={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Card padded={false} className="overflow-hidden">
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
          </div>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            icon={FileText}
            title={filtersActive ? "No invoices match those filters" : "No invoices yet"}
            description={filtersActive ? "Try removing a filter or searching for something else." : "An invoice is issued automatically when a booking is paid; a credit note is issued when a refund completes."}
            action={filtersActive ? <Button variant="secondary" size="sm" onClick={clearAll}>Clear filters</Button> : undefined}
          />
        </Card>
      ) : (
        <Card padded={false} className="overflow-hidden">
          <div className={list.loading ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={list.loading}>
            {/* Phone: cards */}
            <ul className="divide-y divide-border md:hidden">
              {items.map((r) => (
                <li key={r.id} className="space-y-2 px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold">{r.invoice_number}</span>
                    <span className="text-xs text-muted">{formatDate(r.issued_at)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <KindBadge kind={r.kind} />
                    <InvoiceStatusBadge status={r.status} />
                    <span className="ms-auto text-sm font-semibold tabular-nums">{amount(r)}</span>
                  </div>
                  <p className="truncate text-sm">{bookingLink(r)} <span className="text-muted">· {r.customer.name || r.customer.email || "—"}{admin ? ` · ${r.agency_name}` : ""}</span></p>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" icon={Eye} onClick={() => setPreview(r)}>Preview</Button>
                    <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => openInvoiceInNewTab(mode, r.id)}>Open</Button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <THead>
                  <TH className="text-start">Number</TH>
                  <TH className="text-start">Type</TH>
                  <TH className="text-start">Booking</TH>
                  <TH className="text-start">Customer</TH>
                  {admin && <TH className="text-start">Agency</TH>}
                  <TH className="text-end">Amount</TH>
                  <TH className="text-start">Status</TH>
                  <TH className="text-start">Issued</TH>
                  <TH className="text-end">Actions</TH>
                </THead>
                <tbody>
                  {items.map((r) => (
                    <TR key={r.id}>
                      <TD>
                        <span className="font-mono text-xs font-semibold">{r.invoice_number}</span>
                        {r.related_invoice_number && <p className="text-[11px] text-muted">Credits {r.related_invoice_number}</p>}
                      </TD>
                      <TD><KindBadge kind={r.kind} /></TD>
                      <TD>{bookingLink(r)}</TD>
                      <TD>
                        <div className="min-w-40 max-w-56">
                          <p className="truncate font-medium">{r.customer.name || "—"}</p>
                          <p className="truncate text-xs text-muted">{r.customer.email || "—"}</p>
                        </div>
                      </TD>
                      {admin && <TD><span className="whitespace-nowrap">{r.agency_name}</span></TD>}
                      <TD className="whitespace-nowrap text-end font-semibold tabular-nums">{amount(r)}</TD>
                      <TD><InvoiceStatusBadge status={r.status} /></TD>
                      <TD className="whitespace-nowrap text-xs">{formatDate(r.issued_at)}</TD>
                      <TD className="whitespace-nowrap text-end">
                        <div className="inline-flex gap-1.5">
                          <Button size="sm" variant="secondary" icon={Eye} onClick={() => setPreview(r)}>Preview</Button>
                          <Button size="sm" variant="ghost" icon={ExternalLink} aria-label={`Open ${r.invoice_number} in a new tab`} title="Open in new tab" onClick={() => openInvoiceInNewTab(mode, r.id)} />
                        </div>
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </div>
          </div>
          <Pagination offset={offset} limit={PAGE_SIZE} total={list.data.total} onChange={setOffset} busy={list.loading} noun="invoices" />
        </Card>
      )}

      {bookingId !== null && <BookingDetailDrawer mode={mode} bookingId={bookingId} onClose={() => setBookingId(null)} />}
      {preview && <InvoicePreviewModal mode={mode} invoiceId={preview.id} invoiceNumber={preview.invoice_number} onClose={() => setPreview(null)} />}
    </div>
  );
}
