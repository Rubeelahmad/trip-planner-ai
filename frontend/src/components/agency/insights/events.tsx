"use client";

/** Icons, colours and the vertical timeline for activity events. */
import clsx from "clsx";
import {
  Activity,
  Ban,
  BedDouble,
  FileDown,
  Map as MapIcon,
  MessagesSquare,
  Package,
  Plane,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import type { VisitorEvent } from "@/lib/b2bApi";
import { eventDetail, eventLabel } from "@/lib/format";
import { fullDateTime } from "./shared";

const EVENT_VISUALS: Record<string, { icon: LucideIcon; className: string }> = {
  session_started: { icon: MessagesSquare, className: "bg-foreground/6 text-foreground/70" },
  trip_search: { icon: Sparkles, className: "bg-brand/12 text-brand" },
  plan_generated: { icon: MapIcon, className: "bg-sky-500/12 text-sky-600 dark:text-sky-400" },
  plan_downloaded: { icon: FileDown, className: "bg-success/12 text-success" },
  flight_search: { icon: Plane, className: "bg-accent/15 text-accent" },
  hotel_search: { icon: BedDouble, className: "bg-accent/15 text-accent" },
  package_enquiry: { icon: Package, className: "bg-warning/15 text-warning" },
  search_blocked_no_credits: { icon: Ban, className: "bg-danger/12 text-danger" },
};

const FALLBACK_VISUAL = { icon: Activity, className: "bg-foreground/6 text-muted" };

export function EventIcon({ type, size = "md", className }: { type: string; size?: "sm" | "md"; className?: string }) {
  const visual = EVENT_VISUALS[type] ?? FALLBACK_VISUAL;
  const Icon = visual.icon;
  return (
    <span
      aria-hidden
      className={clsx(
        "flex shrink-0 items-center justify-center rounded-full",
        size === "sm" ? "h-7 w-7" : "h-8 w-8",
        visual.className,
        className
      )}
    >
      <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} />
    </span>
  );
}

// --- timeline -----------------------------------------------------------------------

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** "Today", "Yesterday", "Mon, Sep 21" or "Mon, Sep 21, 2025". */
function dayHeading(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (localDayKey(d) === localDayKey(now)) return "Today";
  if (localDayKey(d) === localDayKey(yesterday)) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function timeOfDay(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function groupByDay(events: VisitorEvent[]): { key: string; label: string; events: VisitorEvent[] }[] {
  const groups: { key: string; label: string; events: VisitorEvent[] }[] = [];
  for (const e of events) {
    const key = localDayKey(new Date(e.created_at));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.events.push(e);
    else groups.push({ key, label: dayHeading(e.created_at), events: [e] });
  }
  return groups;
}

function creditsCharged(meta: Record<string, unknown>): number {
  const v = meta.credits_charged;
  return typeof v === "number" && v > 0 ? v : 0;
}

/**
 * A traveller's journey as a connected vertical timeline, newest first,
 * grouped by calendar day.
 */
export function ActivityTimeline({ events }: { events: VisitorEvent[] }) {
  const groups = groupByDay(events);
  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.key} aria-label={group.label}>
          <div className="mb-3 flex items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{group.label}</span>
            <span className="h-px flex-1 bg-border" aria-hidden />
          </div>
          <ol>
            {group.events.map((event, i) => {
              const detail = eventDetail(event.event_type, event.metadata ?? {});
              const credits = creditsCharged(event.metadata ?? {});
              const showThread = !!event.thread_title && event.event_type === "session_started";
              const isLast = i === group.events.length - 1;
              return (
                <li key={event.id} className={clsx("relative flex gap-3", !isLast && "pb-5")}>
                  {!isLast && (
                    <span
                      aria-hidden
                      className="absolute bottom-0 left-4 top-9 w-px -translate-x-1/2 bg-linear-to-b from-border to-border/40"
                    />
                  )}
                  <EventIcon type={event.event_type} className="relative ring-4 ring-surface" />
                  <div className="min-w-0 flex-1 pt-1">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-medium leading-snug">{eventLabel(event.event_type)}</p>
                      <time
                        dateTime={event.created_at}
                        title={fullDateTime(event.created_at)}
                        className="shrink-0 pt-0.5 text-[11px] text-muted tabular-nums"
                      >
                        {timeOfDay(event.created_at)}
                      </time>
                    </div>
                    {detail && (
                      <p className="mt-0.5 line-clamp-2 wrap-break-word text-xs text-muted">{detail}</p>
                    )}
                    {(showThread || credits > 0) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {showThread && (
                          <span className="max-w-full truncate rounded-md bg-foreground/5 px-1.5 py-0.5 text-[10px] font-medium text-muted">
                            {event.thread_title}
                          </span>
                        )}
                        {credits > 0 && (
                          <span className="rounded-md bg-warning/12 px-1.5 py-0.5 text-[10px] font-semibold text-warning tabular-nums">
                            {credits} credit{credits === 1 ? "" : "s"} used
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
