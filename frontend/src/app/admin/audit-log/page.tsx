"use client";

import { useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { History } from "lucide-react";
import {
  Card,
  EmptyState,
  ErrorNotice,
  Select,
  Skeleton,
  TD,
  TH,
  THead,
  TR,
  Table,
} from "@/components/ui";
import { Pagination, RelativeTime } from "@/components/agency/insights/shared";
import { adminApi, type AuditLogEntry } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";

const PAGE_SIZE = 50;

/** Action names are "noun.verb" (e.g. "agency.update") — just needs a
 * readable label, not a lookup table that has to stay in sync with every
 * new action a future endpoint logs (see repo.list_admin_audit_actions,
 * which grows organically from whatever's actually been logged). */
function actionLabel(action: string): string {
  return action.replace(/[._]/g, " ");
}

/** A one-line summary of `details` for the table row — the full JSON is
 * still there via the title attribute (hover) for anyone who needs it. */
function detailsSummary(details: Record<string, unknown>): string {
  const entries = Object.entries(details).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (entries.length === 0) return "—";
  return entries.map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ");
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-border/70" aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <div className="w-40 space-y-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-20" />
          </div>
          <Skeleton className="h-3.5 flex-1" />
        </div>
      ))}
    </div>
  );
}

export default function AdminAuditLogPage() {
  const [action, setAction] = useState<string>("all");
  const [offset, setOffset] = useState(0);

  const actions = useApi(() => adminApi.auditLogActions(), []);
  const log = useApi(
    () => adminApi.auditLog({ action: action === "all" ? null : action, limit: PAGE_SIZE, offset }),
    [action, offset]
  );

  const rows = log.data?.entries ?? [];
  const total = log.data?.total ?? 0;
  const refreshing = log.loading && !!log.data;

  function changeAction(next: string) {
    setAction(next);
    setOffset(0);
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">Audit log</h1>
        <p className="mt-1 text-sm text-muted">
          Every change a super admin made on the platform — who, what, and when. Agency-scoped actions link straight
          to that agency.
        </p>
      </div>

      {log.error && (
        <div className="mb-4">
          <ErrorNotice message={log.error} onRetry={log.reload} />
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <label htmlFor="audit-action-filter" className="sr-only">
            Filter by action
          </label>
          <Select
            id="audit-action-filter"
            value={action}
            onChange={(e) => changeAction(e.target.value)}
            className="w-56 shrink-0"
          >
            <option value="all">All actions</option>
            {(actions.data?.actions ?? []).map((a) => (
              <option key={a} value={a}>
                {actionLabel(a)}
              </option>
            ))}
          </Select>
        </div>

        {!log.data ? (
          <TableSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={History}
            title="No admin actions yet"
            description="Every agency/plan/invoice/provider change a super admin makes will show up here."
          />
        ) : (
          <div className={clsx("transition-opacity", refreshing && "opacity-60")} aria-busy={refreshing}>
            <Table>
              <THead>
                <TH>Admin</TH>
                <TH>Action</TH>
                <TH>Agency</TH>
                <TH>Details</TH>
                <TH>When</TH>
              </THead>
              <tbody>
                {rows.map((entry: AuditLogEntry) => (
                  <TR key={entry.id}>
                    <TD>
                      <span className="text-sm font-medium">{entry.admin_email}</span>
                    </TD>
                    <TD>
                      <span className="inline-flex items-center rounded-full bg-brand/10 px-2 py-0.5 text-xs font-semibold capitalize text-brand">
                        {actionLabel(entry.action)}
                      </span>
                    </TD>
                    <TD>
                      {entry.agency_id && entry.agency_name ? (
                        <Link href={`/admin/agencies/${entry.agency_id}`} className="text-sm font-medium text-brand hover:underline">
                          {entry.agency_name}
                        </Link>
                      ) : (
                        <span className="text-sm text-muted">—</span>
                      )}
                    </TD>
                    <TD>
                      <span
                        className="block max-w-xs truncate text-xs text-muted"
                        title={detailsSummary(entry.details)}
                      >
                        {detailsSummary(entry.details)}
                      </span>
                    </TD>
                    <TD>
                      <RelativeTime iso={entry.created_at} className="text-xs text-muted" />
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>

      <div className="mt-4">
        <Pagination offset={offset} limit={PAGE_SIZE} total={total} onChange={setOffset} busy={refreshing} noun="entries" />
      </div>
    </div>
  );
}
