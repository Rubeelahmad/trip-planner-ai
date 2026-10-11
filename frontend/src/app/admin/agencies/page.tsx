"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Building2, ChevronRight, Download, MessageCircle, Plus, Search, SearchX, ShieldCheck } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Input,
  PageHeader,
  Skeleton,
  Table,
  Tabs,
  TD,
  TH,
  THead,
  TR,
} from "@/components/ui";
import { AgencyStatusBadge } from "@/components/dashboard/status";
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
  { value: "all", label: "Any WhatsApp" },
  { value: "connected", label: "Connected" },
  { value: "not_connected", label: "Not connected" },
];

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
  const [whatsappFilter, setWhatsappFilter] = useState<WhatsAppFilter>("all");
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
      (whatsappFilter === "all" || a.whatsapp_connected === (whatsappFilter === "connected"))
  );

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
        />
        <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto">
          <div className="flex gap-1.5">
            {WHATSAPP_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setWhatsappFilter(f.value)}
                aria-pressed={whatsappFilter === f.value}
                className={clsx(
                  "whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                  whatsappFilter === f.value
                    ? "border-brand bg-brand text-brand-foreground"
                    : "border-border text-muted hover:border-brand/40"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="w-full md:w-72">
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
        </div>
      </div>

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
            <Table className="[&_table]:min-w-260">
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
  const low = a.credits_balance < 20;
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
            <p className="max-w-55 truncate text-xs text-muted">{host ?? "No website"}</p>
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
