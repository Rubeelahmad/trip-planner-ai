"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import {
  Activity,
  ArrowRight,
  Ban,
  Building2,
  CircleCheck,
  Clock,
  Coins,
  Download,
  FileText,
  Globe,
  Hotel,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Package,
  Plane,
  Receipt,
  ShieldCheck,
  Sparkles,
  Trophy,
  X,
  type LucideIcon,
} from "lucide-react";
import { Avatar, Badge, Button, Card, CardHeader, EmptyState, Skeleton, Table, TD, TH, THead, TR } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { BarList } from "@/components/ui/charts";
import { adminApi, type ActivityEvent, type PlatformOverview } from "@/lib/b2bApi";
import { eventDetail, eventLabel, formatDateTime, formatMoney, formatNumber, timeAgo } from "@/lib/format";
import { useApi, useMutation } from "@/lib/useApi";
import { LinkButton } from "./shared";
import { plural, websiteHost } from "./utils";

// --- Needs your attention -------------------------------------------------------

function AttentionCard({
  href,
  icon: Icon,
  count,
  title,
  detail,
  cta,
}: {
  href: string;
  icon: LucideIcon;
  count: number;
  title: string;
  detail: string;
  cta: string;
}) {
  const active = count > 0;
  return (
    <Link
      href={href}
      className={clsx(
        "group flex flex-col rounded-2xl border p-4 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        active
          ? "border-brand/25 bg-linear-to-br from-brand/7 to-accent/5 hover:border-brand/50"
          : "border-border bg-surface hover:border-brand/30"
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className={clsx(
            "flex h-9 w-9 items-center justify-center rounded-xl",
            active ? "bg-brand text-brand-foreground" : "bg-foreground/6 text-muted"
          )}
        >
          <Icon className="h-4.5 w-4.5" aria-hidden />
        </span>
        <span className={clsx("text-2xl font-bold tabular-nums", !active && "text-muted")}>{formatNumber(count)}</span>
      </div>
      <p className="mt-3 text-sm font-semibold">{title}</p>
      <p className="mt-0.5 text-xs text-muted">{detail}</p>
      <span
        className={clsx(
          "mt-3 inline-flex items-center gap-1 text-xs font-semibold",
          active ? "text-brand" : "text-muted group-hover:text-foreground"
        )}
      >
        {cta}
        <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" aria-hidden />
      </span>
    </Link>
  );
}

export function AttentionStrip({ data }: { data: PlatformOverview }) {
  const pendingAgencies = data.agencies.pending;
  const pendingPackages = data.pending_packages;
  const pendingInvoices = data.pending_invoices;

  if (pendingAgencies + pendingPackages + pendingInvoices.count === 0) {
    return (
      <Card className="flex items-center gap-4 bg-linear-to-br from-success/7 to-transparent">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-success/12 text-success">
          <CircleCheck className="h-5 w-5" aria-hidden />
        </span>
        <div>
          <p className="text-sm font-semibold">All caught up</p>
          <p className="mt-0.5 text-xs text-muted">
            No agencies, package requests or invoices are waiting on you right now.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <section aria-labelledby="attention-heading">
      <h2 id="attention-heading" className="mb-3 text-sm font-semibold">
        Needs your attention
      </h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <AttentionCard
          href="/admin/agencies?status=pending"
          icon={Building2}
          count={pendingAgencies}
          title={pendingAgencies === 1 ? "Agency awaiting approval" : "Agencies awaiting approval"}
          detail={pendingAgencies ? "Their planner stays offline until you approve." : "No sign-ups waiting."}
          cta={pendingAgencies ? "Review sign-ups" : "View agencies"}
        />
        <AttentionCard
          href="/admin/packages"
          icon={Megaphone}
          count={pendingPackages}
          title={pendingPackages === 1 ? "Package request" : "Package requests"}
          detail={pendingPackages ? "Agencies waiting for a promotion window." : "Nothing to review."}
          cta={pendingPackages ? "Review packages" : "View packages"}
        />
        <AttentionCard
          href="/admin/invoices"
          icon={Receipt}
          count={pendingInvoices.count}
          title={pendingInvoices.count === 1 ? "Invoice awaiting payment" : "Invoices awaiting payment"}
          detail={
            pendingInvoices.count
              ? `${formatMoney(pendingInvoices.amount_cents)} outstanding — mark paid once received.`
              : "Nothing outstanding."
          }
          cta={pendingInvoices.count ? "Review invoices" : "View invoices"}
        />
      </div>
    </section>
  );
}

// --- Approvals queue ----------------------------------------------------------------

export function ApprovalsQueue({
  agencies,
  totalPending,
  onApprove,
}: {
  agencies: PlatformOverview["pending_agencies"];
  totalPending: number;
  onApprove: (agency: PlatformOverview["pending_agencies"][number]) => void;
}) {
  return (
    <Card className="flex flex-col">
      <CardHeader
        icon={ShieldCheck}
        title="Approvals queue"
        description="New agencies, oldest first"
        action={
          totalPending > agencies.length ? (
            <Link href="/admin/agencies?status=pending" className="text-xs font-semibold text-brand hover:underline">
              All {totalPending}
            </Link>
          ) : undefined
        }
      />
      {agencies.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          className="flex-1 py-8"
          title="No agencies waiting"
          description="New sign-ups land here for approval. You can also onboard an agency yourself."
          action={
            <LinkButton href="/admin/agencies?new=1" size="sm" icon={Building2}>
              Add agency
            </LinkButton>
          }
        />
      ) : (
        <ul className="-mx-2 divide-y divide-border/70">
          {agencies.map((a) => {
            const host = websiteHost(a.website);
            return (
              <li key={a.id} className="flex flex-col gap-3 px-2 py-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={a.name} />
                  <div className="min-w-0">
                    <Link
                      href={`/admin/agencies/${a.id}`}
                      className="block truncate text-sm font-semibold hover:text-brand"
                    >
                      {a.name}
                    </Link>
                    <p className="truncate text-xs text-muted">
                      {host ?? a.contact_email} ·{" "}
                      <span title={formatDateTime(a.created_at)}>applied {timeAgo(a.created_at)}</span>
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2 pl-11 sm:pl-0">
                  <Button size="sm" variant="success" icon={ShieldCheck} onClick={() => onApprove(a)}>
                    Approve
                  </Button>
                  <LinkButton href={`/admin/agencies/${a.id}`} size="sm">
                    Review
                  </LinkButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// --- WhatsApp setup requests ---------------------------------------------------------

/** Self-contained (fetches its own data) so dropping it into the overview
 * page is a one-line addition — agencies that asked the platform team to
 * connect their WhatsApp number instead of doing it themselves (see
 * agency/manage/settings/WhatsAppSection's "Prefer we set this up for
 * you?"). Fulfilling one happens on that agency's own detail page
 * (AdminWhatsAppCard), which is where "Connect" below links to. */
export function WhatsAppRequestsCard() {
  const { data, error, reload, setData } = useApi(() => adminApi.whatsappRequests(), []);
  const dismissMutation = useMutation(adminApi.dismissWhatsAppRequest);

  async function dismiss(agencyId: number) {
    if (!data) return;
    const res = await dismissMutation.run(agencyId);
    if (!res) return;
    setData({ requests: data.requests.filter((r) => r.agency_id !== agencyId) });
    toast.success("Request dismissed.");
  }

  const requests = data?.requests ?? [];

  return (
    <Card className="flex flex-col">
      <CardHeader icon={MessageCircle} title="WhatsApp requests" description="Agencies asking us to connect their number" />
      {!data && !error ? (
        <div className="space-y-2.5" aria-hidden>
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-12 w-full rounded-xl" />
        </div>
      ) : requests.length === 0 ? (
        <EmptyState
          icon={MessageCircle}
          className="flex-1 py-8"
          title="No pending requests"
          description="When an agency asks us to set up their WhatsApp number for them, it shows up here."
        />
      ) : (
        <ul className="-mx-2 divide-y divide-border/70">
          {requests.map((r) => (
            <li key={r.id} className="flex flex-col gap-3 px-2 py-3 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <Avatar name={r.agency_name} />
                <div className="min-w-0">
                  <Link href={`/admin/agencies/${r.agency_id}#whatsapp`} className="block truncate text-sm font-semibold hover:text-brand">
                    {r.agency_name}
                  </Link>
                  <p className="truncate text-xs text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" aria-hidden />
                      requested {timeAgo(r.created_at)}
                    </span>
                    {r.note ? ` · "${r.note}"` : ""}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 gap-2 pl-11 sm:pl-0">
                <LinkButton href={`/admin/agencies/${r.agency_id}#whatsapp`} size="sm">
                  Connect
                </LinkButton>
                <Button size="sm" variant="ghost" icon={X} loading={dismissMutation.busy} onClick={() => dismiss(r.agency_id)}>
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && !data && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger/5 p-3 text-xs text-danger">
          <span>{error}</span>
          <Button size="sm" variant="ghost" onClick={reload}>
            Retry
          </Button>
        </div>
      )}
    </Card>
  );
}

// --- Top agencies -------------------------------------------------------------------

export function TopAgenciesCard({ agencies, days }: { agencies: PlatformOverview["top_agencies"]; days: number }) {
  const router = useRouter();
  return (
    <Card padded={false} className="overflow-hidden">
      <div className="px-5 pt-5">
        <CardHeader
          icon={Trophy}
          title="Top agencies"
          description={`Ranked by AI trip searches, last ${days} days`}
          action={
            <Link href="/admin/agencies" className="text-xs font-semibold text-brand hover:underline">
              All agencies
            </Link>
          }
        />
      </div>
      {agencies.length === 0 ? (
        <EmptyState
          icon={Building2}
          className="py-10"
          title="No agencies yet"
          description="Once travel companies join, the busiest ones are ranked here."
          action={
            <LinkButton href="/admin/agencies?new=1" size="sm" icon={Building2}>
              Add agency
            </LinkButton>
          }
        />
      ) : (
        <Table>
          <THead>
            <TH>Agency</TH>
            <TH>Plan</TH>
            <TH className="text-right">AI searches</TH>
            <TH className="text-right">Downloads</TH>
            <TH className="text-right">Credits</TH>
          </THead>
          <tbody>
            {agencies.map((a, i) => (
              <TR key={a.id} onClick={() => router.push(`/admin/agencies/${a.id}`)}>
                <TD>
                  <div className="flex items-center gap-3">
                    <span className="w-4 text-xs font-semibold text-muted tabular-nums">{i + 1}</span>
                    <Avatar name={a.name} />
                    <div className="min-w-0">
                      <Link
                        href={`/admin/agencies/${a.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="block truncate font-semibold hover:text-brand"
                      >
                        {a.name}
                      </Link>
                      {a.status !== "active" && (
                        <span className="text-[11px] capitalize text-muted">{a.status}</span>
                      )}
                    </div>
                  </div>
                </TD>
                <TD>
                  {a.plan_name ? <Badge tone="brand">{a.plan_name}</Badge> : <span className="text-xs text-muted">No plan</span>}
                </TD>
                <TD className="text-right font-semibold tabular-nums">{formatNumber(a.searches)}</TD>
                <TD className="text-right tabular-nums">{formatNumber(a.downloads)}</TD>
                <TD
                  className={clsx(
                    "text-right tabular-nums",
                    a.status === "active" && a.credits_balance < 20 ? "font-semibold text-warning" : ""
                  )}
                >
                  {formatNumber(a.credits_balance)}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

// --- Low credits ----------------------------------------------------------------------

export function LowCreditCard({ agencies }: { agencies: PlatformOverview["low_credit_agencies"] }) {
  return (
    <Card>
      <CardHeader icon={Coins} title="Low on credits" description="Active agencies under 20 credits" />
      {agencies.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl bg-success/7 px-3.5 py-3 text-xs text-foreground/80">
          <CircleCheck className="h-4 w-4 shrink-0 text-success" aria-hidden />
          Every active agency has at least 20 credits.
        </div>
      ) : (
        <ul className="space-y-1">
          {agencies.map((a) => (
            <li key={a.id} className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-foreground/4">
              <Avatar name={a.name} className="h-7 w-7 text-[10px]" />
              <Link href={`/admin/agencies/${a.id}`} className="min-w-0 flex-1 truncate text-sm font-medium hover:text-brand">
                {a.name}
              </Link>
              <span
                className={clsx(
                  "text-sm font-semibold tabular-nums",
                  a.credits_balance === 0 ? "text-danger" : "text-warning"
                )}
                title={`${formatNumber(a.credits_balance)} credits left`}
              >
                {formatNumber(a.credits_balance)}
              </span>
              <Link
                href={`/admin/agencies/${a.id}#credits`}
                className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-brand transition hover:bg-brand/10"
                aria-label={`Add credits for ${a.name}`}
              >
                Add credits
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// --- Destinations -------------------------------------------------------------------

export function DestinationsCard({
  destinations,
  directSearches,
  days,
}: {
  destinations: PlatformOverview["top_destinations"];
  directSearches: number;
  days: number;
}) {
  return (
    <Card>
      <CardHeader icon={Globe} title="Top destinations" description={`AI trip searches, last ${days} days`} />
      <BarList
        items={destinations.map((d) => ({
          label: d.destination || "Unspecified",
          value: d.searches,
          secondary: d.converted ? plural(d.converted, "lead") : undefined,
        }))}
        formatValue={formatNumber}
        emptyLabel={`No AI trip searches in the last ${days} days.`}
      />
      <div className="mt-5 flex items-start gap-3 rounded-xl border border-border bg-background/60 p-3.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <Sparkles className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-lg font-bold leading-tight tabular-nums">{formatNumber(directSearches)}</p>
          <p className="text-xs font-semibold">Direct searches</p>
          <p className="mt-0.5 text-[11px] text-muted">
            AI searches on the Plan To Travel site itself, not via an agency.
          </p>
        </div>
      </div>
    </Card>
  );
}

// --- Recent activity -------------------------------------------------------------------

const EVENT_ICONS: Record<string, { icon: LucideIcon; tone: string }> = {
  session_started: { icon: MessageSquare, tone: "bg-foreground/6 text-muted" },
  trip_search: { icon: Sparkles, tone: "bg-brand/10 text-brand" },
  plan_generated: { icon: FileText, tone: "bg-sky-500/12 text-sky-600 dark:text-sky-400" },
  plan_downloaded: { icon: Download, tone: "bg-success/12 text-success" },
  flight_search: { icon: Plane, tone: "bg-accent/15 text-accent" },
  hotel_search: { icon: Hotel, tone: "bg-accent/15 text-accent" },
  package_enquiry: { icon: Package, tone: "bg-success/12 text-success" },
  search_blocked_no_credits: { icon: Ban, tone: "bg-danger/10 text-danger" },
};

export function ActivityFeed({ events }: { events: ActivityEvent[] }) {
  if (events.length === 0) {
    return (
      <EmptyState
        icon={Activity}
        className="py-10"
        title="No traveller activity yet"
        description="Chats, AI searches, plan downloads and enquiries from every agency's planner show up here as they happen."
        action={
          <LinkButton href="/" external size="sm" icon={Sparkles}>
            Open the planner
          </LinkButton>
        }
      />
    );
  }
  return (
    <ol className="space-y-1">
      {events.map((e) => {
        const meta = EVENT_ICONS[e.event_type] ?? { icon: Activity, tone: "bg-foreground/6 text-muted" };
        const Icon = meta.icon;
        const detail = eventDetail(e.event_type, e.metadata ?? {});
        return (
          <li key={e.id} className="flex items-start gap-3 rounded-xl px-2 py-2.5 transition hover:bg-foreground/3">
            <span className={clsx("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", meta.tone)}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm font-medium">{eventLabel(e.event_type)}</span>
                {e.agency_id && e.agency_name ? (
                  <Link href={`/admin/agencies/${e.agency_id}`} className="rounded-full hover:opacity-80">
                    <Badge tone="brand">{e.agency_name}</Badge>
                  </Link>
                ) : (
                  <Badge tone="neutral">Direct</Badge>
                )}
              </div>
              {(detail || e.lead_name) && (
                <p className="mt-0.5 truncate text-xs text-muted">
                  {detail}
                  {detail && e.lead_name ? " · " : ""}
                  {e.lead_name && <span className="font-medium text-foreground/70">{e.lead_name}</span>}
                </p>
              )}
            </div>
            <time
              dateTime={e.created_at}
              title={formatDateTime(e.created_at)}
              className="shrink-0 whitespace-nowrap pt-0.5 text-[11px] text-muted tabular-nums"
            >
              {timeAgo(e.created_at)}
            </time>
          </li>
        );
      })}
    </ol>
  );
}

// --- Loading skeleton -----------------------------------------------------------------

export function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading platform overview">
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-36 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-80 rounded-2xl lg:col-span-2" />
        <Skeleton className="h-80 rounded-2xl" />
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-72 rounded-2xl lg:col-span-2" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    </div>
  );
}
