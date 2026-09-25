"use client";

/** Cards used by the agency overview page. */
import Link from "next/link";
import clsx from "clsx";
import {
  Activity,
  ArrowRight,
  BedDouble,
  ChevronRight,
  CircleCheck,
  Code,
  Compass,
  ExternalLink,
  Megaphone,
  Package,
  Palette,
  Plane,
  Rocket,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { Badge, Card, CardHeader, EmptyState, Skeleton } from "@/components/ui";
import type { ActivityEvent, Agency, AgencyOverview } from "@/lib/b2bApi";
import { eventDetail, eventLabel, formatNumber, percentChange, visitorLabel } from "@/lib/format";
import { EventIcon } from "./events";
import { ButtonLink, RelativeTime, plannerUrl } from "./shared";

const DEFAULT_BRAND_COLOR = "#d6136c";

// --- skeleton ----------------------------------------------------------------------

export function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Card key={i}>
            <div className="flex items-start justify-between">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-8 w-8 rounded-xl" />
            </div>
            <Skeleton className="mt-3 h-7 w-16" />
            <Skeleton className="mt-2 h-3 w-24" />
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-2 h-3 w-28" />
          <Skeleton className="mt-6 h-55 w-full rounded-xl" />
        </Card>
        <Card>
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-4 h-20 w-full rounded-xl" />
          <div className="mt-4 space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-9 w-full rounded-lg" />
            ))}
          </div>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Card key={i}>
            <Skeleton className="h-4 w-32" />
            <div className="mt-5 space-y-3">
              {[0, 1, 2, 3].map((j) => (
                <Skeleton key={j} className="h-6 w-full" />
              ))}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

// --- get started -------------------------------------------------------------------

interface Step {
  title: string;
  description: string;
  href: string;
  cta: string;
  icon: LucideIcon;
  newTab?: boolean;
  adminOnly: boolean;
  done?: boolean;
  doneLabel?: string;
  note?: string;
}

export function GetStartedCard({
  agency,
  livePackages,
  isAgencyAdmin,
}: {
  agency: Agency;
  livePackages: number;
  isAgencyAdmin: boolean;
}) {
  const branded = Boolean(agency.logo_url) || agency.brand_color.toLowerCase() !== DEFAULT_BRAND_COLOR;
  const steps: Step[] = [
    {
      title: "Customise your branding",
      description: "Add your logo and brand colour so the planner feels like part of your own website.",
      href: "/agency/settings",
      cta: "Customise",
      icon: Palette,
      adminOnly: true,
      done: branded,
      doneLabel: "Branded",
    },
    {
      title: "Add the planner to your website",
      description: "Copy the floating launcher, an iframe, or a direct link from Embed & branding.",
      href: "/agency/settings",
      cta: "Get embed code",
      icon: Code,
      adminOnly: true,
    },
    {
      title: "Submit a travel package",
      description: "Promote your own packages to travellers in the planner's Packages tab.",
      href: "/agency/packages",
      cta: "Add a package",
      icon: Megaphone,
      adminOnly: true,
      done: livePackages > 0,
      doneLabel: `${formatNumber(livePackages)} live`,
    },
    {
      title: "Try your planner yourself",
      description: "Plan a sample trip to see exactly what your travellers will see. Your own AI searches use credits too.",
      href: plannerUrl(agency.public_key),
      cta: "Open planner",
      icon: Compass,
      newTab: true,
      adminOnly: false,
      note: agency.status === "pending" ? "Goes live once your agency is approved." : undefined,
    },
  ];
  const completed = steps.filter((s) => s.done).length;

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="grid md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.6fr)]">
        <div className="relative overflow-hidden bg-linear-to-br from-brand to-brand-hover p-6 text-brand-foreground">
          <div className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" aria-hidden />
          <div className="absolute -bottom-12 -left-6 h-32 w-32 rounded-full bg-white/10" aria-hidden />
          <div className="relative">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
              <Rocket className="h-5 w-5" aria-hidden />
            </span>
            <h2 className="mt-4 text-lg font-bold leading-snug">Get your AI planner in front of travellers</h2>
            <p className="mt-1.5 text-sm leading-relaxed opacity-90">
              No traveller activity yet. These four steps take a few minutes and turn your website visitors into
              qualified leads.
            </p>
            <div className="mt-5">
              <div className="flex items-center justify-between text-xs font-semibold opacity-90">
                <span>Setup progress</span>
                <span className="tabular-nums">
                  {completed} of {steps.length}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full rounded-full bg-white transition-all"
                  style={{ width: `${Math.max(4, (completed / steps.length) * 100)}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        <div>
          <ol className="divide-y divide-border">
            {steps.map((step, i) => {
              const locked = step.adminOnly && !isAgencyAdmin;
              return (
                <li key={step.title} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className={clsx(
                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                        step.done ? "bg-success/12 text-success" : "bg-brand/10 text-brand"
                      )}
                    >
                      {step.done ? <CircleCheck className="h-4 w-4" aria-label="Done" /> : i + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                        <step.icon className="h-3.5 w-3.5 text-muted" aria-hidden />
                        {step.title}
                        {step.done && step.doneLabel && <Badge tone="success">{step.doneLabel}</Badge>}
                      </p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted">{step.description}</p>
                      {step.note && <p className="mt-1 text-[11px] font-medium text-warning">{step.note}</p>}
                    </div>
                  </div>
                  <div className="pl-11 sm:pl-0">
                    {locked ? (
                      <Badge tone="neutral">Admin only</Badge>
                    ) : (
                      <ButtonLink
                        href={step.href}
                        newTab={step.newTab}
                        size="sm"
                        variant={step.done ? "ghost" : "secondary"}
                        icon={step.newTab ? ExternalLink : undefined}
                      >
                        {step.cta}
                        {!step.newTab && <ArrowRight className="h-3.5 w-3.5" aria-hidden />}
                      </ButtonLink>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {!isAgencyAdmin && (
            <p className="border-t border-border px-5 py-3 text-[11px] text-muted">
              Branding, embed code and packages are managed by your agency admins — ask one of them to complete
              those steps.
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}

// --- other channels ----------------------------------------------------------------

function DeltaNote({ delta, fallback }: { delta: number | null | undefined; fallback?: string }) {
  if (delta === null) return <>New this period</>;
  if (delta === undefined) return <>{fallback ?? ""}</>;
  const abs = Math.abs(delta);
  return (
    <span className={delta >= 0 ? "text-success" : "text-danger"}>
      {delta >= 0 ? "+" : "−"}
      {abs >= 100 ? Math.round(abs) : abs.toFixed(1)}% vs previous
    </span>
  );
}

export function OtherChannelsCard({ overview }: { overview: AgencyOverview }) {
  const c = overview.current;
  const p = overview.previous;
  const tiles: { label: string; value: number; previous?: number; icon: LucideIcon; href?: string; hint?: string }[] = [
    { label: "Flight searches", value: c.flight_searches, previous: p.flight_searches, icon: Plane },
    { label: "Hotel searches", value: c.hotel_searches, previous: p.hotel_searches, icon: BedDouble },
    { label: "Package enquiries", value: c.package_enquiries, previous: p.package_enquiries, icon: Package },
    { label: "Live packages", value: overview.live_packages, icon: Megaphone, href: "/agency/packages", hint: "Right now" },
  ];
  return (
    <Card>
      <CardHeader
        title="Other channels"
        description={`Flights, hotels and packages · last ${overview.days} days`}
        icon={Sparkles}
      />
      <div className="grid grid-cols-2 gap-2.5">
        {tiles.map((t) => {
          const delta =
            t.previous === undefined || (t.value === 0 && t.previous === 0)
              ? undefined
              : percentChange(t.value, t.previous);
          const body = (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/15 text-accent">
                  <t.icon className="h-3.5 w-3.5" aria-hidden />
                </span>
                {t.href && (
                  <ChevronRight
                    className="h-3.5 w-3.5 text-muted transition group-hover:translate-x-0.5 group-hover:text-brand"
                    aria-hidden
                  />
                )}
              </div>
              <p className="mt-2 text-xl font-bold tabular-nums">{formatNumber(t.value)}</p>
              <p className="text-[11px] font-medium text-muted">{t.label}</p>
              <p className="mt-0.5 min-h-3.75 text-[10px] text-muted tabular-nums">
                <DeltaNote delta={delta} fallback={t.hint} />
              </p>
            </>
          );
          return t.href ? (
            <Link
              key={t.label}
              href={t.href}
              className="group rounded-xl border border-border bg-background p-3 transition hover:border-brand/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            >
              {body}
            </Link>
          ) : (
            <div key={t.label} className="rounded-xl border border-border bg-background p-3">
              {body}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// --- recent activity ---------------------------------------------------------------

function who(event: ActivityEvent): string {
  return event.lead_name?.trim() || visitorLabel(event.visitor_id);
}

export function RecentActivityCard({ events, plannerHref }: { events: ActivityEvent[]; plannerHref?: string }) {
  return (
    <Card>
      <CardHeader
        title="Recent activity"
        description="The latest traveller actions on your planner"
        icon={Activity}
        action={
          <Link href="/agency/visitors" className="text-xs font-semibold text-brand hover:underline">
            All visitors →
          </Link>
        }
      />
      {events.length === 0 ? (
        <EmptyState
          icon={Activity}
          title="No activity yet"
          description="Every chat, AI search, download and enquiry on your planner shows up here as it happens."
          action={
            plannerHref ? (
              <ButtonLink href={plannerHref} newTab size="sm" icon={ExternalLink}>
                Open my AI planner
              </ButtonLink>
            ) : undefined
          }
          className="py-10"
        />
      ) : (
        <ul className="-mx-2 divide-y divide-border/60">
          {events.map((event) => {
            const detail = eventDetail(event.event_type, event.metadata ?? {});
            const row = (
              <>
                <EventIcon type={event.event_type} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    <span className="font-semibold">{who(event)}</span>
                    <span className="text-muted"> · </span>
                    <span className="text-foreground/80">{eventLabel(event.event_type)}</span>
                  </p>
                  {detail && <p className="truncate text-xs text-muted">{detail}</p>}
                </div>
                <RelativeTime iso={event.created_at} className="shrink-0 text-xs text-muted" />
              </>
            );
            return (
              <li key={event.id}>
                {event.visitor_id ? (
                  <Link
                    href={`/agency/visitors?v=${encodeURIComponent(event.visitor_id)}`}
                    className="group flex items-center gap-3 rounded-xl px-2 py-2.5 transition hover:bg-foreground/4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  >
                    {row}
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-muted opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100"
                      aria-hidden
                    />
                  </Link>
                ) : (
                  <div className="flex items-center gap-3 px-2 py-2.5">
                    {row}
                    <span className="w-4 shrink-0" aria-hidden />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
