"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import {
  Building2,
  ChevronRight,
  Download,
  ExternalLink,
  Filter,
  MessageCircle,
  Plus,
  Search,
  SearchX,
  ShieldCheck,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Tabs,
  TD,
  TH,
  THead,
  Toggle,
  TR,
} from "@/components/ui";
import { AgencyStatusBadge } from "@/components/dashboard/status";
import { useOpenMainAgencyDashboard } from "@/components/admin/core/MainAgencyCard";
import CreateAgencyModal from "@/components/admin/core/CreateAgencyModal";
import { AgencyAvatar, ConfirmDialog, type ConfirmSpec } from "@/components/admin/core/shared";
import { approveSpec } from "@/components/admin/core/statusActions";
import { websiteHost } from "@/components/admin/core/utils";
import { adminApi, type AgencyListItem, type AgencyStatus } from "@/lib/b2bApi";
import { BILLING_LABELS, formatDate, formatDateTime, formatNumber } from "@/lib/format";
import { useApi } from "@/lib/useApi";

type StatusTab = "all" | AgencyStatus;

const STATUS_TABS: StatusTab[] = ["all", "pending", "active", "suspended"];
const TAB_LABELS: Record<StatusTab, string> = {
  all: "All",
  pending: "Pending",
  active: "Active",
  suspended: "Suspended",
};

type WhatsAppFilter = "all" | "connected" | "not_connected";
const WHATSAPP_FILTERS: { value: WhatsAppFilter; label: string }[] = [
  { value: "all", label: "Any" },
  { value: "connected", label: "Connected" },
  { value: "not_connected", label: "Not connected" },
];

interface AgencyFilters {
  whatsapp: WhatsAppFilter;
  planId: number | "all";
  lowCreditsOnly: boolean;
}

const DEFAULT_FILTERS: AgencyFilters = { whatsapp: "all", planId: "all", lowCreditsOnly: false };

function countActiveFilters(f: AgencyFilters): number {
  let n = 0;
  if (f.whatsapp !== "all") n++;
  if (f.planId !== "all") n++;
  if (f.lowCreditsOnly) n++;
  return n;
}

/** Only runs client-side: dashboard pages render after the auth check. */
function readParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}

function initialTab(): StatusTab {
  const s = readParam("status");
  return s && (STATUS_TABS as string[]).includes(s) ? (s as StatusTab) : "all";
}

function syncUrl(update: (params: URLSearchParams) => void) {
  const url = new URL(window.location.href);
  update(url.searchParams);
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

function matches(a: AgencyListItem, q: string): boolean {
  if (!q) return true;
  return (
    a.name.toLowerCase().includes(q) ||
    a.contact_email.toLowerCase().includes(q) ||
    (a.website ?? "").toLowerCase().includes(q)
  );
}

export default function AdminAgenciesPage() {
  const router = useRouter();
  const { data, error, loading, reload } = useApi(() => adminApi.agencies(), []);
  const [tab, setTab] = useState<StatusTab>(initialTab);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<AgencyFilters>(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(() => readParam("new") === "1");
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const [exporting, setExporting] = useState(false);

  const all = data?.agencies ?? [];
  const counts: Record<StatusTab, number> = {
    all: all.length,
    pending: all.filter((a) => a.status === "pending").length,
    active: all.filter((a) => a.status === "active").length,
    suspended: all.filter((a) => a.status === "suspended").length,
  };
  const q = query.trim().toLowerCase();
  const rows = all.filter(
    (a) =>
      (tab === "all" || a.status === tab) &&
      matches(a, q) &&
      (filters.whatsapp === "all" || a.whatsapp_connected === (filters.whatsapp === "connected")) &&
      (filters.planId === "all" || a.plan_id === filters.planId) &&
      (!filters.lowCreditsOnly || a.credits_balance < 20)
  );
  const activeFilterCount = countActiveFilters(filters);
  const planSeen = new Map<number, string>();
  for (const a of all) {
    if (a.plan_id != null && a.plan_name) planSeen.set(a.plan_id, a.plan_name);
  }
  const planOptions = Array.from(planSeen, ([id, name]) => ({ id, name }));

  async function exportCsv() {
    setExporting(true);
    try {
      await adminApi.exportAgenciesCsv(tab === "all" ? {} : { status: tab });
    } finally {
      setExporting(false);
    }
  }

  function changeTab(next: StatusTab) {
    setTab(next);
    syncUrl((p) => (next === "all" ? p.delete("status") : p.set("status", next)));
  }

  function closeCreate() {
    setCreateOpen(false);
    if (readParam("new")) syncUrl((p) => p.delete("new"));
  }

  const open = (id: number) => router.push(`/admin/agencies/${id}`);

  return (
    <>
      <PageHeader
        title="Agencies"
        description="Every travel company on the platform."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" icon={Download} loading={exporting} onClick={exportCsv}>
              Export CSV
            </Button>
            <Button icon={Plus} onClick={() => setCreateOpen(true)}>
              Add agency
            </Button>
          </div>
        }
      />

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <Tabs
          value={tab}
          onChange={changeTab}
          options={STATUS_TABS.map((s) => ({
            value: s,
            label: TAB_LABELS[s],
            count: data ? counts[s] : undefined,
          }))}
          className="min-w-0"
        />
        <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row md:w-auto">
          <div className="w-full min-w-0 sm:w-72">
            <label htmlFor="agency-search" className="sr-only">
              Search agencies
            </label>
            <Input
              id="agency-search"
              type="search"
              icon={Search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or email"
              autoComplete="off"
            />
          </div>
          <Button
            variant="secondary"
            icon={Filter}
            onClick={() => setFiltersOpen(true)}
            className="relative shrink-0"
          >
            Filters
            {activeFilterCount > 0 && (
              <span className="absolute -right-1.5 -top-1.5 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-brand text-[10px] font-bold text-brand-foreground">
                {activeFilterCount}
              </span>
            )}
          </Button>
        </div>
      </div>

      <Drawer
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filter agencies"
        subtitle="Narrow down the table below — combine as many as you like."
        footer={
          <>
            <Button variant="secondary" onClick={() => setFilters(DEFAULT_FILTERS)} disabled={activeFilterCount === 0}>
              Clear all
            </Button>
            <Button onClick={() => setFiltersOpen(false)}>Done</Button>
          </>
        }
      >
        <div className="space-y-5">
          <Field label="WhatsApp">
            <div className="flex gap-1.5">
              {WHATSAPP_FILTERS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setFilters((v) => ({ ...v, whatsapp: f.value }))}
                  aria-pressed={filters.whatsapp === f.value}
                  className={clsx(
                    "whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                    filters.whatsapp === f.value
                      ? "border-brand bg-brand text-brand-foreground"
                      : "border-border text-muted hover:border-brand/40"
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Plan" htmlFor="agency-filter-plan">
            <Select
              id="agency-filter-plan"
              value={filters.planId === "all" ? "all" : String(filters.planId)}
              onChange={(e) => setFilters((v) => ({ ...v, planId: e.target.value === "all" ? "all" : Number(e.target.value) }))}
            >
              <option value="all">Any plan</option>
              {planOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Credits" hint="Agencies with fewer than 20 credits left.">
            <Toggle
              checked={filters.lowCreditsOnly}
              onChange={(next) => setFilters((v) => ({ ...v, lowCreditsOnly: next }))}
              label="Low credits only"
            />
          </Field>
        </div>
      </Drawer>

      {error && (
        <div className="mb-4">
          <ErrorNotice message={error} onRetry={reload} />
        </div>
      )}

      {!data && error ? null : (
      <Card padded={false} className="overflow-hidden">
        {!data ? (
          <TableSkeleton />
        ) : all.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="No agencies yet"
            description="Agencies appear here when they sign up on the website — or onboard one yourself and share their login."
            action={
              <Button icon={Plus} onClick={() => setCreateOpen(true)}>
                Add agency
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No agencies match"
            description={
              q
                ? `Nothing ${tab === "all" ? "" : `${TAB_LABELS[tab].toLowerCase()} `}matches “${query.trim()}”.`
                : `There are no ${TAB_LABELS[tab].toLowerCase()} agencies right now.`
            }
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setQuery("");
                  changeTab("all");
                }}
              >
                Show all agencies
              </Button>
            }
          />
        ) : (
          <div className={clsx("transition-opacity", loading && "opacity-70")}>
            <Table className="sm:[&_table]:min-w-260">
              <THead>
                <TH>Agency</TH>
                <TH>Contact</TH>
                <TH>Plan</TH>
                <TH className="text-right">Credits</TH>
                <TH className="text-right">AI searches · 30d</TH>
                <TH className="text-right">Leads</TH>
                <TH>WhatsApp</TH>
                <TH>Status</TH>
                <TH>Joined</TH>
                <TH>
                  <span className="sr-only">Actions</span>
                </TH>
              </THead>
              <tbody>
                {rows.map((a) => (
                  <AgencyRow
                    key={a.id}
                    agency={a}
                    onOpen={() => open(a.id)}
                    onApprove={() => setConfirm(approveSpec(a, reload))}
                  />
                ))}
              </tbody>
            </Table>
            <p className="border-t border-border px-4 py-3 text-xs text-muted tabular-nums">
              Showing {formatNumber(rows.length)} of {formatNumber(all.length)} agencies
            </p>
          </div>
        )}
      </Card>
      )}

      <CreateAgencyModal
        open={createOpen}
        onClose={closeCreate}
        onFinished={(agency) => {
          setCreateOpen(false);
          router.push(`/admin/agencies/${agency.id}`);
        }}
      />
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}

function AgencyRow({
  agency: a,
  onOpen,
  onApprove,
}: {
  agency: AgencyListItem;
  onOpen: () => void;
  onApprove: () => void;
}) {
  const host = websiteHost(a.website);
  const low = a.credits_balance < 20 && !a.is_platform_owned;
  const mainDashboard = useOpenMainAgencyDashboard();
  return (
    <TR onClick={onOpen}>
      <TD>
        <div className="flex items-center gap-3">
          <AgencyAvatar name={a.name} color={a.brand_color} logoUrl={a.logo_url} />
          <div className="min-w-0">
            <Link
              href={`/admin/agencies/${a.id}`}
              onClick={(e) => e.stopPropagation()}
              className="block max-w-55 truncate font-semibold hover:text-brand"
            >
              {a.name}
            </Link>
            <p className="flex max-w-55 items-center gap-1.5 truncate text-xs text-muted">
              {a.is_platform_owned && <Badge tone="brand">Main site</Badge>}
              {host ?? "No website"}
            </p>
          </div>
        </div>
      </TD>
      <TD>
        <span className="block max-w-55 truncate text-sm text-foreground/80">{a.contact_email}</span>
      </TD>
      <TD>
        {a.plan_name ? (
          <div className="flex flex-col items-start gap-1">
            <span className="text-sm font-medium">{a.plan_name}</span>
            {a.plan_billing_type && <Badge tone="brand">{BILLING_LABELS[a.plan_billing_type]}</Badge>}
          </div>
        ) : (
          <span className="text-xs text-muted">No plan</span>
        )}
      </TD>
      <TD className="text-right">
        <span
          className={clsx("tabular-nums", low ? "font-semibold text-warning" : "font-medium")}
          title={low ? "Under 20 credits" : undefined}
        >
          {formatNumber(a.credits_balance)}
        </span>
      </TD>
      <TD className="text-right tabular-nums">{formatNumber(a.searches_30d)}</TD>
      <TD className="text-right tabular-nums">{formatNumber(a.leads_total)}</TD>
      <TD>
        {a.whatsapp_connected ? (
          <span title={a.whatsapp_number ?? undefined}>
            <Badge tone="success">
              <MessageCircle className="h-3 w-3" />
              Connected
            </Badge>
          </span>
        ) : (
          <Badge tone="neutral">Not connected</Badge>
        )}
      </TD>
      <TD>
        <AgencyStatusBadge status={a.status} />
      </TD>
      <TD>
        <span className="whitespace-nowrap text-xs text-muted" title={formatDateTime(a.created_at)}>
          {formatDate(a.created_at)}
        </span>
      </TD>
      <TD className="text-right">
        <div className="flex items-center justify-end gap-2">
          {a.is_platform_owned && (
            <Button
              size="sm"
              icon={ExternalLink}
              loading={mainDashboard.busy}
              onClick={(e) => {
                e.stopPropagation();
                void mainDashboard.open();
              }}
            >
              Open dashboard
            </Button>
          )}
          {a.status === "pending" && (
            <Button
              size="sm"
              variant="success"
              icon={ShieldCheck}
              onClick={(e) => {
                e.stopPropagation();
                onApprove();
              }}
            >
              Approve
            </Button>
          )}
          <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
        </div>
      </TD>
    </TR>
  );
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-border/70" aria-busy="true" aria-label="Loading agencies">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-4">
          <Skeleton className="h-10 w-10 rounded-xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-48 max-w-full" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="hidden h-3.5 w-40 md:block" />
          <Skeleton className="hidden h-5 w-20 rounded-full sm:block" />
          <Skeleton className="h-3.5 w-12" />
        </div>
      ))}
    </div>
  );
}
