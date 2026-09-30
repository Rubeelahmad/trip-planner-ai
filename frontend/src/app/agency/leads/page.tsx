"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { AlertTriangle, Calendar, Clock, Download, ExternalLink, MessageCircle, Search, UserRoundCheck, Users, X } from "lucide-react";
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Input,
  Notice,
  PageHeader,
  Skeleton,
  Spinner,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tabs,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { LEAD_STATUSES, LEAD_STATUS_META, LeadScoreBadge, LeadStatusBadge } from "@/components/dashboard/status";
import { LeadDrawer } from "@/components/agency/insights/LeadDrawer";
import {
  ButtonLink,
  LeadSourceBadge,
  Pagination,
  RelativeTime,
  exportLeadsWithToast,
  plannerUrl,
  replaceQueryParam,
  travellersLabel,
  tripDateRange,
  useInitialQueryParam,
} from "@/components/agency/insights/shared";
import { agencyApi, type Lead, type LeadDetail, type LeadStatus } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { useWhatsAppRealtime } from "@/lib/whatsappRealtime";
import { formatNumber } from "@/lib/format";

const PAGE_SIZE = 25;
const SEARCH_MAX = 100;
type StatusFilter = LeadStatus | "all";

function parseLeadId(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export default function LeadsPage() {
  const { agency } = useDashboard();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);

  // Debounce the search box into the query that actually hits the API.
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
      agencyApi.leads({
        status: status === "all" ? null : status,
        q: q || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    [status, q, offset]
  );

  // Live-refreshes the list (and its "new message" badges) the instant any
  // WhatsApp activity happens — see ws_manager.py / whatsappRealtime.ts.
  // No memoization needed: useWhatsAppRealtime just re-subscribes cheaply
  // (a Set add/delete) whenever this identity changes.
  useWhatsAppRealtime(() => leads.reload());

  // All-time counts per status for the filter tabs.
  const counts = useApi(() => agencyApi.overview(30).then((o) => o.lead_status), []);
  const allCount = counts.data
    ? LEAD_STATUSES.reduce((sum, s) => sum + (counts.data?.[s] ?? 0), 0)
    : undefined;

  const exporter = useMutation(exportLeadsWithToast);

  // Deep link (?lead=<id>) opens that lead on arrival.
  const deepLinkedId = parseLeadId(useInitialQueryParam("lead"));
  const [picked, setPicked] = useState<number | null | undefined>(undefined);
  const selectedId = picked !== undefined ? picked : deepLinkedId;
  const selectedRow = leads.data?.leads.find((l) => l.id === selectedId);

  function openLead(id: number) {
    setPicked(id);
    replaceQueryParam("lead", String(id));
  }

  function closeLead() {
    setPicked(null);
    replaceQueryParam("lead", null);
  }

  function changeStatus(next: StatusFilter) {
    setStatus(next);
    setOffset(0);
  }

  function clearFilters() {
    setStatus("all");
    setSearch("");
    setQ("");
    setOffset(0);
  }

  async function exportCsv() {
    // Failures are toasted inside exportLeadsWithToast.
    if (await exporter.run()) toast.success("Your leads CSV is downloading.");
  }

  function handleLeadUpdated(updated: LeadDetail, previousStatus: LeadStatus) {
    leads.setData((prev) =>
      prev
        ? { ...prev, leads: prev.leads.map((l) => (l.id === updated.id ? updated : l)) }
        : { leads: [updated], total: 1, stale_count: 0, whatsapp_needs_reply_count: 0 }
    );
    if (previousStatus !== updated.status) {
      counts.setData((prev) => {
        const next = { ...(prev ?? {}) };
        next[previousStatus] = Math.max(0, (next[previousStatus] ?? 0) - 1);
        next[updated.status] = (next[updated.status] ?? 0) + 1;
        return next;
      });
    }
  }

  const rows = leads.data?.leads ?? [];
  const total = leads.data?.total ?? 0;
  const filtered = status !== "all" || q !== "";
  const refreshing = leads.loading && !!leads.data;

  const tabOptions: { value: StatusFilter; label: string; count?: number }[] = [
    { value: "all", label: "All", count: allCount },
    ...LEAD_STATUSES.map((s) => ({
      value: s,
      label: LEAD_STATUS_META[s].label,
      count: counts.data ? (counts.data[s] ?? 0) : undefined,
    })),
  ];

  return (
    <div>
      <PageHeader
        title="Leads"
        description="Travellers who shared their contact details when downloading a plan or enquiring about a package."
        actions={
          <Button
            variant="secondary"
            icon={Download}
            loading={exporter.busy}
            onClick={exportCsv}
            title="Download every lead as a CSV file"
          >
            Export CSV
          </Button>
        }
      />

      {leads.error && (
        <div className="mb-4">
          <ErrorNotice message={leads.error} onRetry={leads.reload} />
        </div>
      )}

      {!!leads.data?.stale_count && (
        <div className="mb-4">
          <Notice tone="warning" icon={Clock} title={`${leads.data.stale_count} lead${leads.data.stale_count === 1 ? "" : "s"} need${leads.data.stale_count === 1 ? "s" : ""} a follow-up`}>
            No status change in 5+ days — a quick check-in now can be the difference between a booking and a lost lead.
          </Notice>
        </div>
      )}

      {!!leads.data?.whatsapp_needs_reply_count && (
        <div className="mb-4">
          <Notice
            tone="danger"
            icon={MessageCircle}
            title={`${leads.data.whatsapp_needs_reply_count} WhatsApp ${leads.data.whatsapp_needs_reply_count === 1 ? "chat" : "chats"} waiting on your reply`}
          >
            You took over from the AI on these conversations — the customer&apos;s latest message hasn&apos;t been
            answered in a while. Open the lead to reply, or hand it back to the AI.
          </Notice>
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <Tabs<StatusFilter> value={status} onChange={changeStatus} options={tabOptions} />
          <div className="flex items-center gap-2 lg:w-80">
            <div className="relative flex-1">
              <label htmlFor="lead-search" className="sr-only">
                Search leads
              </label>
              <Input
                id="lead-search"
                type="search"
                icon={Search}
                value={search}
                maxLength={SEARCH_MAX}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email or phone"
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
          leads.error ? (
            <EmptyState title="Leads couldn't be loaded" description="Check the message above and retry." />
          ) : (
            <TableSkeleton />
          )
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={Search}
              title="No leads match your filters"
              description={
                q
                  ? `Nothing found for “${q}”${status !== "all" ? ` in ${LEAD_STATUS_META[status].label}` : ""}.`
                  : `You have no leads marked ${LEAD_STATUS_META[status as LeadStatus]?.label ?? status} yet.`
              }
              action={
                <Button variant="secondary" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : offset > 0 ? (
            <EmptyState
              title="No more leads"
              description="You've reached the end of the list."
              action={
                <Button variant="secondary" size="sm" onClick={() => setOffset(0)}>
                  Back to the first page
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={UserRoundCheck}
              title="No leads yet"
              description="When a traveller downloads a plan or enquires about one of your packages, their name, email and phone land here — ready for you to follow up."
              action={
                agency ? (
                  <ButtonLink href={plannerUrl(agency.public_key)} newTab size="sm" icon={ExternalLink}>
                    Open my AI planner
                  </ButtonLink>
                ) : undefined
              }
            />
          )
        ) : (
          <div className={clsx("transition-opacity", refreshing && "opacity-60")} aria-busy={refreshing}>
            <Table>
              <THead>
                <TH>Lead</TH>
                <TH>Contact</TH>
                <TH>Trip interest</TH>
                <TH className="text-right">Plans</TH>
                <TH>Score</TH>
                <TH>Status</TH>
                <TH>Last activity</TH>
              </THead>
              <tbody>
                {rows.map((lead) => (
                  <LeadRow
                    key={lead.id}
                    lead={lead}
                    selected={lead.id === selectedId}
                    onOpen={() => openLead(lead.id)}
                  />
                ))}
              </tbody>
            </Table>
            <Pagination
              offset={offset}
              limit={PAGE_SIZE}
              total={total}
              onChange={setOffset}
              busy={leads.loading}
              noun={total === 1 ? "lead" : "leads"}
            />
          </div>
        )}
      </Card>

      <LeadDrawer leadId={selectedId} preview={selectedRow} onClose={closeLead} onUpdated={handleLeadUpdated} />
    </div>
  );
}

function LeadRow({ lead, selected, onOpen }: { lead: Lead; selected: boolean; onOpen: () => void }) {
  const dates = tripDateRange(lead.last_start_date, lead.last_end_date);
  const travellers = travellersLabel(lead.last_adults);
  return (
    <TR onClick={onOpen} className={clsx(selected && "bg-brand/5")}>
      <TD>
        <div className="flex min-w-50 items-center gap-3">
          <Avatar name={lead.name} />
          <div className="min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className="flex max-w-55 items-center gap-1.5 truncate rounded text-left text-sm font-semibold hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            >
              <span className="truncate">{lead.name}</span>
              {lead.whatsapp_unread && (
                <span
                  title="New WhatsApp message"
                  className="inline-flex h-2 w-2 shrink-0 animate-pulse rounded-full bg-success"
                />
              )}
            </button>
            <div className="mt-0.5 flex items-center gap-1.5">
              <LeadSourceBadge source={lead.source} />
              {lead.whatsapp_unread && (
                <span className="inline-flex items-center gap-1 rounded-full bg-success/12 px-1.5 py-0.5 text-[10px] font-semibold text-success">
                  <MessageCircle className="h-2.5 w-2.5" aria-hidden />
                  New message
                </span>
              )}
            </div>
          </div>
        </div>
      </TD>
      <TD>
        <div className="max-w-60 text-xs">
          {lead.email ? <p className="truncate">{lead.email}</p> : <p className="text-muted">No email</p>}
          {lead.phone ? (
            <p className="truncate text-muted tabular-nums">{lead.phone}</p>
          ) : (
            <p className="text-muted">No phone</p>
          )}
        </div>
      </TD>
      <TD>
        {lead.last_destination ? (
          <div className="max-w-64 text-xs">
            <p className="truncate text-sm font-medium">{lead.last_destination}</p>
            {(dates || travellers) && (
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-muted">
                {dates && (
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <Calendar className="h-3 w-3" aria-hidden />
                    {dates}
                  </span>
                )}
                {travellers && (
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <Users className="h-3 w-3" aria-hidden />
                    {travellers}
                  </span>
                )}
              </p>
            )}
          </div>
        ) : (
          <span className="text-xs text-muted">—</span>
        )}
      </TD>
      <TD className="text-right tabular-nums">{formatNumber(lead.plans_count)}</TD>
      <TD>
        <LeadScoreBadge score={lead.score} label={lead.score_label} />
      </TD>
      <TD>
        <LeadStatusBadge status={lead.status} />
      </TD>
      <TD className="text-xs text-muted">
        <div className="flex items-center gap-1.5">
          <RelativeTime iso={lead.updated_at} />
          {lead.is_stale && (
            <span title="No status change in 5+ days" className="text-warning">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
            </span>
          )}
        </div>
      </TD>
    </TR>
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
            <Skeleton className="h-4 w-20 rounded-full" />
          </div>
          <div className="hidden w-44 space-y-1.5 sm:block">
            <Skeleton className="h-3 w-36" />
            <Skeleton className="h-3 w-24" />
          </div>
          <div className="hidden flex-1 space-y-1.5 md:block">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-40" />
          </div>
          <Skeleton className="ml-auto h-5 w-20 rounded-full md:ml-0" />
        </div>
      ))}
    </div>
  );
}
