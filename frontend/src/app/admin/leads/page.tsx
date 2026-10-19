"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { Bot, Building2, Calendar, MessageCircle, Search, UserRound, UserRoundCheck, X } from "lucide-react";
import {
  Avatar,
  Card,
  Drawer,
  EmptyState,
  ErrorNotice,
  Input,
  KeyValue,
  PageHeader,
  Select,
  Skeleton,
  Spinner,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tabs,
} from "@/components/ui";
import { LEAD_STATUSES, LEAD_STATUS_META, LeadScoreBadge, LeadStatusBadge } from "@/components/dashboard/status";
import {
  LeadSourceBadge,
  Pagination,
  RelativeTime,
  fullDateTime,
  mailtoHref,
  telHref,
  travellersLabel,
  tripDateRange,
} from "@/components/agency/insights/shared";
import { adminApi, type AdminLead, type LeadStatus, type WhatsAppMessage } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate } from "@/lib/format";

const PAGE_SIZE = 25;
const SEARCH_MAX = 100;
type SourceFilter = "all" | "whatsapp" | "plan_download" | "package_enquiry";
type StatusFilter = LeadStatus | "all";

const SOURCE_TABS: { value: SourceFilter; label: string }[] = [
  { value: "all", label: "All channels" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "plan_download", label: "Plan downloads" },
  { value: "package_enquiry", label: "Package enquiries" },
];

/** The platform-wide inquiry log — every lead from every agency,
 * whichever channel it came in on (WhatsApp, a plan download, a package
 * enquiry). Read-only by design: the super admin sees everything, but
 * managing a lead (status, notes, replying) stays each agency's own job. */
export default function AdminLeadsPage() {
  const [source, setSource] = useState<SourceFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    const next = search.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setQ(next);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, q]);

  const leads = useApi(
    () =>
      adminApi.leads({
        source: source === "all" ? null : source,
        status: status === "all" ? null : status,
        q: q || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    [source, status, q, offset]
  );

  const rows = leads.data?.leads ?? [];
  const total = leads.data?.total ?? 0;
  const refreshing = leads.loading && !!leads.data;

  function changeSource(next: SourceFilter) {
    setSource(next);
    setOffset(0);
  }

  return (
    <div>
      <PageHeader
        title="Inquiries"
        description="Every customer touchpoint across every agency — WhatsApp conversations, plan downloads and package enquiries."
      />

      {leads.error && (
        <div className="mb-4">
          <ErrorNotice message={leads.error} onRetry={leads.reload} />
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          {/* `min-w-0` on both flex children below — without it, each
             defaults to never shrinking below its own content's natural
             width (the standard flexbox "automatic minimum size" gotcha),
             so on a narrower `lg:` window the two groups' combined natural
             width could exceed the row and get silently clipped by the
             Card's `overflow-hidden` instead of shrinking/wrapping — which
             is exactly what hid the search field. */}
          <Tabs<SourceFilter> value={source} onChange={changeSource} options={SOURCE_TABS} className="min-w-0" />
          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor="admin-lead-status" className="sr-only">
              Filter by status
            </label>
            <Select
              id="admin-lead-status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as StatusFilter);
                setOffset(0);
              }}
              className="w-36 shrink-0"
            >
              <option value="all">All statuses</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LEAD_STATUS_META[s].label}
                </option>
              ))}
            </Select>
            <div className="relative min-w-0 flex-1 lg:w-64">
              <label htmlFor="admin-lead-search" className="sr-only">
                Search inquiries
              </label>
              <Input
                id="admin-lead-search"
                type="search"
                icon={Search}
                value={search}
                maxLength={SEARCH_MAX}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, phone or agency"
                className="pr-9 [&::-webkit-search-cancel-button]:hidden"
                autoComplete="off"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted transition hover:bg-foreground/5 hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {refreshing && <Spinner className="h-4 w-4 shrink-0" />}
          </div>
        </div>

        {!leads.data ? (
          <TableSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={UserRoundCheck}
            title="No inquiries yet"
            description="Customer touchpoints from every agency — WhatsApp chats, plan downloads and package enquiries — land here."
          />
        ) : (
          <div className={clsx("transition-opacity", refreshing && "opacity-60")} aria-busy={refreshing}>
            <Table>
              <THead>
                <TH>Contact</TH>
                <TH>Agency</TH>
                <TH>Channel</TH>
                <TH>Score</TH>
                <TH>Status</TH>
                <TH>Last activity</TH>
              </THead>
              <tbody>
                {rows.map((lead) => (
                  <TR key={lead.id} onClick={() => setSelectedId(lead.id)}>
                    <TD>
                      <div className="flex min-w-50 items-center gap-3">
                        <Avatar name={lead.name} />
                        <div className="min-w-0">
                          <p className="max-w-55 truncate text-sm font-semibold">{lead.name}</p>
                          {lead.email ? (
                            <p className="truncate text-xs text-muted">{lead.email}</p>
                          ) : lead.phone ? (
                            <p className="truncate text-xs tabular-nums text-muted">{lead.phone}</p>
                          ) : null}
                        </div>
                      </div>
                    </TD>
                    <TD>
                      <span className="inline-flex items-center gap-1.5 text-sm">
                        <Building2 className="h-3.5 w-3.5 text-muted" aria-hidden />
                        {lead.agency_name}
                      </span>
                    </TD>
                    <TD>
                      <LeadSourceBadge source={lead.source} />
                    </TD>
                    <TD>
                      <LeadScoreBadge score={lead.score} label={lead.score_label} />
                    </TD>
                    <TD>
                      <LeadStatusBadge status={lead.status} />
                    </TD>
                    <TD className="text-xs text-muted">
                      <RelativeTime iso={lead.updated_at} />
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
            <Pagination
              offset={offset}
              limit={PAGE_SIZE}
              total={total}
              onChange={setOffset}
              busy={leads.loading}
              noun={total === 1 ? "inquiry" : "inquiries"}
            />
          </div>
        )}
      </Card>

      <AdminLeadDrawer leadId={selectedId} preview={rows.find((l) => l.id === selectedId)} onClose={() => setSelectedId(null)} />
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-border/70" aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <Skeleton className="h-8 w-8 rounded-full" />
          <div className="w-40 space-y-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-20" />
          </div>
          <div className="hidden w-32 space-y-1.5 sm:block">
            <Skeleton className="h-3.5 w-24" />
          </div>
          <Skeleton className="ml-auto h-5 w-20 rounded-full md:ml-0" />
        </div>
      ))}
    </div>
  );
}

// --- lead detail (read-only) ------------------------------------------------------------

function AdminLeadDrawer({ leadId, preview, onClose }: { leadId: number | null; preview?: AdminLead; onClose: () => void }) {
  if (leadId === null) return null;
  return <AdminLeadDrawerContent key={leadId} leadId={leadId} preview={preview} onClose={onClose} />;
}

function AdminLeadDrawerContent({ leadId, preview, onClose }: { leadId: number; preview?: AdminLead; onClose: () => void }) {
  const { data, error, reload } = useApi(() => adminApi.lead(leadId), [leadId]);
  const lead: AdminLead | undefined = data ?? preview;

  return (
    <Drawer
      open
      onClose={onClose}
      title={lead?.name ?? "Inquiry"}
      subtitle={
        lead ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <LeadStatusBadge status={lead.status} />
            <LeadSourceBadge source={lead.source} />
            <span className="inline-flex items-center gap-1">
              <Building2 className="h-3.5 w-3.5" aria-hidden />
              {lead.agency_name}
            </span>
          </span>
        ) : undefined
      }
    >
      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <div className="space-y-6" aria-hidden>
          <Skeleton className="h-36 w-full rounded-2xl" />
          <Skeleton className="h-44 w-full rounded-2xl" />
        </div>
      ) : (
        <div className="space-y-7">
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="flex items-start gap-3">
              <Avatar name={data.name} className="h-11 w-11 text-sm" />
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <p className="truncate text-sm font-semibold">{data.name}</p>
                {data.email ? (
                  <a href={mailtoHref(data.email) ?? undefined} className="flex items-center gap-1.5 hover:text-brand">
                    {data.email}
                  </a>
                ) : (
                  <p className="text-muted">No email shared</p>
                )}
                {data.phone ? (
                  <a href={telHref(data.phone) ?? undefined} className="flex items-center gap-1.5 tabular-nums hover:text-brand">
                    {data.phone}
                  </a>
                ) : (
                  <p className="text-muted">No phone shared</p>
                )}
              </div>
            </div>
          </div>

          {data.source === "whatsapp" && <AdminWhatsAppTranscript leadId={data.id} />}

          <section aria-labelledby="admin-lead-plans">
            <h3 id="admin-lead-plans" className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Calendar className="h-4 w-4 text-brand" aria-hidden />
              Plans
              <span className="rounded-full bg-foreground/6 px-1.5 text-[10px] font-semibold text-muted tabular-nums">
                {data.plans.length}
              </span>
            </h3>
            {data.plans.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs leading-relaxed text-muted">
                No AI plans linked to this lead yet.
              </p>
            ) : (
              <ul className="space-y-2">
                {data.plans.map((plan) => {
                  const tr = plan.trip_request;
                  const dates = tripDateRange(tr?.start_date, tr?.end_date);
                  const travellers = travellersLabel(tr?.adults);
                  return (
                    <li key={plan.id} className="rounded-xl border border-border bg-surface p-3 text-xs">
                      <p className="font-semibold">{tr?.destination ?? "Trip"}</p>
                      <p className="mt-0.5 text-muted">
                        {[dates, travellers].filter(Boolean).join(" · ") || "No further details"}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section aria-label="Record details" className="rounded-2xl border border-border px-4 py-1.5">
            <div className="divide-y divide-border/70">
              <KeyValue label="Created">
                <span title={fullDateTime(data.created_at)}>{formatDate(data.created_at)}</span>
              </KeyValue>
              <KeyValue label="Last activity">
                <RelativeTime iso={data.updated_at} />
              </KeyValue>
            </div>
          </section>
        </div>
      )}
    </Drawer>
  );
}

function AdminWhatsAppTranscript({ leadId }: { leadId: number }) {
  const { data, error, reload } = useApi(() => adminApi.leadWhatsApp(leadId), [leadId]);
  return (
    <section aria-labelledby="admin-lead-whatsapp" className="space-y-2">
      <h3 id="admin-lead-whatsapp" className="flex items-center gap-2 text-sm font-semibold">
        <MessageCircle className="h-4 w-4 text-success" aria-hidden />
        WhatsApp conversation
      </h3>
      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <Skeleton className="h-32 w-full rounded-xl" />
      ) : (
        <div className="max-h-72 space-y-2.5 overflow-y-auto rounded-xl border border-border bg-background p-3">
          {data.messages.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted">No messages yet.</p>
          ) : (
            data.messages.map((m) => <AdminWhatsAppBubble key={m.id} message={m} />)
          )}
        </div>
      )}
    </section>
  );
}

function AdminWhatsAppBubble({ message }: { message: WhatsAppMessage }) {
  const fromTraveler = message.role === "user";
  const fromAgent = message.metadata?.sent_by === "agent";
  return (
    <div className={clsx("flex", fromTraveler ? "justify-start" : "justify-end")}>
      <div
        className={clsx(
          "max-w-[80%] rounded-2xl px-3 py-2 text-xs leading-relaxed",
          fromTraveler ? "bg-foreground/6 text-foreground" : "bg-brand/12 text-foreground"
        )}
      >
        <p className="whitespace-pre-line">{message.content}</p>
        <p className="mt-1 flex items-center gap-1 text-[10px] text-muted">
          {!fromTraveler && (fromAgent ? <UserRound className="h-3 w-3" aria-hidden /> : <Bot className="h-3 w-3" aria-hidden />)}
          {fromTraveler ? "Traveller" : fromAgent ? "Agency" : "AI"} · <RelativeTime iso={message.created_at} />
        </p>
      </div>
    </div>
  );
}
