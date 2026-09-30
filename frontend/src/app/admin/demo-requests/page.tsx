"use client";

import { useState } from "react";
import clsx from "clsx";
import { Building2, Calendar, CalendarClock, Clock, Mail, Phone, StickyNote } from "lucide-react";
import {
  Card,
  Drawer,
  EmptyState,
  ErrorNotice,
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
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Pagination, RelativeTime, fullDateTime, mailtoHref, telHref } from "@/components/agency/insights/shared";
import { adminApi, type DemoRequest, type DemoRequestStatus } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate } from "@/lib/format";

const PAGE_SIZE = 25;
type StatusFilter = DemoRequestStatus | "all";

const STATUS_META: Record<DemoRequestStatus, { label: string; tone: string }> = {
  new: { label: "New", tone: "bg-brand/10 text-brand" },
  contacted: { label: "Contacted", tone: "bg-accent/12 text-accent" },
  scheduled: { label: "Scheduled", tone: "bg-accent/12 text-accent" },
  completed: { label: "Completed", tone: "bg-success/12 text-success" },
  dismissed: { label: "Dismissed", tone: "bg-foreground/6 text-muted" },
};

function StatusBadge({ status }: { status: DemoRequestStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={clsx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold", meta.tone)}>
      {meta.label}
    </span>
  );
}

/** "Request a demo" submissions from /for-agencies — an agency owner who
 * isn't ready to sign up yet but wants a walkthrough first. Notified via
 * email/WhatsApp on arrival (see app/platform/notifications.py); this
 * page is where the platform team actually works the queue. */
export default function AdminDemoRequestsPage() {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const requests = useApi(
    () => adminApi.demoRequests({ status: status === "all" ? null : status, limit: PAGE_SIZE, offset }),
    [status, offset]
  );

  const rows = requests.data?.requests ?? [];
  const total = requests.data?.total ?? 0;
  const refreshing = requests.loading && !!requests.data;

  function changeStatus(next: StatusFilter) {
    setStatus(next);
    setOffset(0);
  }

  function handleUpdated(updated: DemoRequest) {
    if (!requests.data) return;
    requests.setData({
      ...requests.data,
      requests: requests.data.requests.map((r) => (r.id === updated.id ? updated : r)),
    });
  }

  return (
    <div>
      <PageHeader
        title="Demo requests"
        description="Agencies who asked for a live walkthrough before signing up — from the 'Request a demo' button on the landing page."
      />

      {requests.error && (
        <div className="mb-4">
          <ErrorNotice message={requests.error} onRetry={requests.reload} />
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <label htmlFor="demo-request-status" className="sr-only">
            Filter by status
          </label>
          <Select
            id="demo-request-status"
            value={status}
            onChange={(e) => changeStatus(e.target.value as StatusFilter)}
            className="w-44 shrink-0"
          >
            <option value="all">All statuses</option>
            {(Object.keys(STATUS_META) as DemoRequestStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_META[s].label}
              </option>
            ))}
          </Select>
          {refreshing && <Spinner className="h-4 w-4 shrink-0" />}
        </div>

        {!requests.data ? (
          <TableSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title="No demo requests yet"
            description="When an agency clicks 'Request a demo' on the landing page, their details land here."
          />
        ) : (
          <div className={clsx("transition-opacity", refreshing && "opacity-60")} aria-busy={refreshing}>
            <Table>
              <THead>
                <TH>Contact</TH>
                <TH>Agency</TH>
                <TH>Preferred slots</TH>
                <TH>Status</TH>
                <TH>Submitted</TH>
              </THead>
              <tbody>
                {rows.map((req) => (
                  <TR key={req.id} onClick={() => setSelectedId(req.id)}>
                    <TD>
                      <div className="min-w-50">
                        <p className="max-w-55 truncate text-sm font-semibold">{req.name}</p>
                        <p className="truncate text-xs text-muted">{req.email}</p>
                      </div>
                    </TD>
                    <TD className="text-sm text-muted">{req.agency_name || "—"}</TD>
                    <TD className="text-xs text-muted">
                      {req.preferred_slots.length > 0 ? req.preferred_slots.join(", ") : "Not specified"}
                    </TD>
                    <TD>
                      <StatusBadge status={req.status} />
                    </TD>
                    <TD className="text-xs text-muted">
                      <RelativeTime iso={req.created_at} />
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
              busy={requests.loading}
              noun={total === 1 ? "request" : "requests"}
            />
          </div>
        )}
      </Card>

      <DemoRequestDrawer
        requestId={selectedId}
        preview={rows.find((r) => r.id === selectedId)}
        onClose={() => setSelectedId(null)}
        onUpdated={handleUpdated}
      />
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-border/70" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <div className="w-40 space-y-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-20" />
          </div>
          <Skeleton className="ml-auto h-5 w-20 rounded-full md:ml-0" />
        </div>
      ))}
    </div>
  );
}

// --- detail drawer ------------------------------------------------------------------

function DemoRequestDrawer({
  requestId,
  preview,
  onClose,
  onUpdated,
}: {
  requestId: number | null;
  preview?: DemoRequest;
  onClose: () => void;
  onUpdated: (req: DemoRequest) => void;
}) {
  if (requestId === null) return null;
  return (
    <DemoRequestDrawerContent key={requestId} requestId={requestId} preview={preview} onClose={onClose} onUpdated={onUpdated} />
  );
}

function DemoRequestDrawerContent({
  requestId,
  preview,
  onClose,
  onUpdated,
}: {
  requestId: number;
  preview?: DemoRequest;
  onClose: () => void;
  onUpdated: (req: DemoRequest) => void;
}) {
  const { data, error, reload, setData } = useApi(() => adminApi.demoRequest(requestId), [requestId]);
  const [saving, setSaving] = useState(false);
  const req = data ?? preview;

  async function changeStatus(next: DemoRequestStatus) {
    if (!data || next === data.status || saving) return;
    setSaving(true);
    try {
      const updated = await adminApi.updateDemoRequest(requestId, next);
      setData(updated);
      onUpdated(updated);
      toast.success(`Marked as ${STATUS_META[next].label.toLowerCase()}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update this request.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={req?.name ?? "Demo request"}
      subtitle={req ? <StatusBadge status={req.status} /> : undefined}
    >
      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <div className="space-y-6" aria-hidden>
          <Skeleton className="h-36 w-full rounded-2xl" />
          <Skeleton className="h-24 w-full rounded-2xl" />
        </div>
      ) : (
        <div className="space-y-6">
          <div className="rounded-2xl border border-border bg-surface p-4 text-sm">
            <p className="font-semibold">{data.name}</p>
            <div className="mt-2 space-y-1.5 text-xs">
              <a href={mailtoHref(data.email) ?? undefined} className="flex items-center gap-1.5 text-foreground/80 hover:text-brand">
                <Mail className="h-3.5 w-3.5 text-muted" aria-hidden />
                {data.email}
              </a>
              <a href={telHref(data.phone) ?? undefined} className="flex items-center gap-1.5 tabular-nums text-foreground/80 hover:text-brand">
                <Phone className="h-3.5 w-3.5 text-muted" aria-hidden />
                {data.phone}
              </a>
              {data.agency_name && (
                <p className="flex items-center gap-1.5 text-foreground/80">
                  <Building2 className="h-3.5 w-3.5 text-muted" aria-hidden />
                  {data.agency_name}
                </p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="demo-request-status-select" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-muted">
              Pipeline status
            </label>
            <Select
              id="demo-request-status-select"
              value={data.status}
              disabled={saving}
              onChange={(e) => changeStatus(e.target.value as DemoRequestStatus)}
            >
              {(Object.keys(STATUS_META) as DemoRequestStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_META[s].label}
                </option>
              ))}
            </Select>
          </div>

          {data.preferred_slots.length > 0 && (
            <section aria-labelledby="demo-request-slots">
              <h3 id="demo-request-slots" className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
                <Clock className="h-4 w-4 text-brand" aria-hidden />
                Preferred time slots
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {data.preferred_slots.map((slot) => (
                  <span key={slot} className="rounded-full border border-border bg-surface px-2.5 py-1 text-xs">
                    {slot}
                  </span>
                ))}
              </div>
              {data.timezone && <p className="mt-2 text-xs text-muted">Timezone: {data.timezone}</p>}
            </section>
          )}

          {data.notes && (
            <section aria-labelledby="demo-request-notes">
              <h3 id="demo-request-notes" className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
                <StickyNote className="h-4 w-4 text-brand" aria-hidden />
                Notes
              </h3>
              <p className="rounded-xl border border-border bg-background p-3 text-xs leading-relaxed text-foreground/85">
                {data.notes}
              </p>
            </section>
          )}

          <section aria-label="Record details" className="rounded-2xl border border-border px-4 py-1.5">
            <div className="divide-y divide-border/70">
              <KeyValue label="Submitted">
                <span className="flex items-center gap-1" title={fullDateTime(data.created_at)}>
                  <Calendar className="h-3.5 w-3.5 text-muted" aria-hidden />
                  {formatDate(data.created_at)}
                </span>
              </KeyValue>
              <KeyValue label="Last updated">
                <RelativeTime iso={data.updated_at} />
              </KeyValue>
            </div>
          </section>
        </div>
      )}
    </Drawer>
  );
}
