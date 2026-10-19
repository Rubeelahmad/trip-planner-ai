"use client";

/**
 * Small building blocks shared by the agency insight pages (overview,
 * visitors, leads). Everything here composes the shared UI kit — nothing
 * re-implements it.
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import {
  ChevronDown, ChevronLeft, ChevronRight, ExternalLink, FileDown, Package, ScrollText, Search, type LucideIcon,
} from "lucide-react";
import { Badge, Button, Select, Tabs, type BadgeTone } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { agencyApi, type LeadPlan, type LeadStatus, type ListSort } from "@/lib/b2bApi";
import type { TripRequestData } from "@/lib/chatApi";
import { formatNumber, formatTripDate, timeAgo } from "@/lib/format";
import { ItineraryMarkdown } from "./ItineraryMarkdown";

// --- period filter ---------------------------------------------------------------

export type Period = 7 | 30 | 90;
type PeriodKey = "7" | "30" | "90";

const PERIOD_OPTIONS: { value: PeriodKey; label: string }[] = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

export function PeriodTabs({ value, onChange }: { value: Period; onChange: (next: Period) => void }) {
  return (
    <Tabs<PeriodKey>
      value={String(value) as PeriodKey}
      onChange={(v) => onChange(Number(v) as Period)}
      options={PERIOD_OPTIONS}
    />
  );
}

// --- link styled as a button ---------------------------------------------------------

type LinkVariant = "primary" | "secondary" | "ghost";

const LINK_VARIANTS: Record<LinkVariant, string> = {
  primary: "bg-brand text-brand-foreground shadow-sm hover:bg-brand-hover",
  secondary: "border border-border bg-surface text-foreground hover:border-brand/40 hover:text-brand",
  ghost: "text-muted hover:bg-foreground/5 hover:text-foreground",
};

const LINK_SIZES = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
  md: "h-9 gap-2 rounded-xl px-4 text-sm",
};

/**
 * An anchor that looks like the kit's <Button>. Internal paths use
 * next/link; anything else (new-tab planner link, mailto:, tel:, wa.me)
 * is a plain <a>. `disabled` renders an inert, dimmed span instead.
 */
export function ButtonLink({
  href,
  children,
  variant = "secondary",
  size = "md",
  icon: Icon,
  newTab = false,
  disabled = false,
  title,
  className,
  "aria-label": ariaLabel,
}: {
  href: string;
  children?: ReactNode;
  variant?: LinkVariant;
  size?: "sm" | "md";
  icon?: LucideIcon;
  newTab?: boolean;
  disabled?: boolean;
  title?: string;
  className?: string;
  "aria-label"?: string;
}) {
  const classes = clsx(
    "inline-flex shrink-0 items-center justify-center font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
    LINK_VARIANTS[variant],
    LINK_SIZES[size],
    disabled && "pointer-events-none opacity-50",
    className
  );
  const content = (
    <>
      {Icon && <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} aria-hidden />}
      {children}
    </>
  );
  if (disabled) {
    return (
      <span className={classes} aria-disabled="true" title={title} aria-label={ariaLabel}>
        {content}
      </span>
    );
  }
  if (href.startsWith("/") && !newTab) {
    return (
      <Link href={href} className={classes} title={title} aria-label={ariaLabel}>
        {content}
      </Link>
    );
  }
  return (
    <a
      href={href}
      className={classes}
      title={title}
      aria-label={ariaLabel}
      {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {content}
    </a>
  );
}

/** The agency's own traveller portal (opens with its readable public slug). */
export function plannerUrl(slug: string): string {
  return `/?agy=${encodeURIComponent(slug)}`;
}

// --- pagination -------------------------------------------------------------------

export function Pagination({
  offset,
  limit,
  total,
  onChange,
  busy = false,
  noun = "results",
}: {
  offset: number;
  limit: number;
  total: number;
  onChange: (offset: number) => void;
  busy?: boolean;
  noun?: string;
}) {
  if (total <= 0) return null;
  const from = Math.min(offset + 1, total);
  const to = Math.min(offset + limit, total);
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="flex flex-col items-center justify-between gap-3 border-t border-border px-4 py-3 sm:flex-row">
      <p className="text-xs text-muted tabular-nums">
        Showing{" "}
        <span className="font-semibold text-foreground">
          {formatNumber(from)}–{formatNumber(to)}
        </span>{" "}
        of <span className="font-semibold text-foreground">{formatNumber(total)}</span> {noun}
      </p>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <span className="mr-1 hidden text-xs text-muted tabular-nums sm:inline">
            Page {page} of {pages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            icon={ChevronLeft}
            disabled={offset === 0 || busy}
            onClick={() => onChange(Math.max(0, offset - limit))}
          >
            Previous
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={offset + limit >= total || busy}
            onClick={() => onChange(offset + limit)}
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );
}

// --- list search/sort toolbar -------------------------------------------------------

const SORT_OPTIONS: { value: ListSort; label: string }[] = [
  { value: "recent", label: "Recently updated" },
  { value: "oldest", label: "Oldest first" },
  { value: "price_high", label: "Price: high to low" },
  { value: "price_low", label: "Price: low to high" },
  { value: "destination", label: "Destination A–Z" },
];

/** The search + sort row shared by the proposals and trip-plans list
 * pages — a debounced search box (title/destination) plus a sort picker,
 * both backed by repo.py's search/sort query params. Pagination stays a
 * separate component since it needs the result total, not just input
 * state. */
export function ListSearchSortBar({
  search,
  onSearchChange,
  sort,
  onSortChange,
  searchPlaceholder = "Search by title or destination…",
  sortOptions,
  className,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  sort: ListSort;
  onSortChange: (value: ListSort) => void;
  searchPlaceholder?: string;
  /** Restricts which sorts are offered — e.g. the "generated via website"
   * list has no price column to sort by, just recency. Defaults to every
   * sort the backend supports. */
  sortOptions?: ListSort[];
  /** Overrides the default `mb-4` — e.g. "mb-0" when this bar sits beside
   * a tab switcher in its own flex row instead of stacked above a list. */
  className?: string;
}) {
  const options = sortOptions ? SORT_OPTIONS.filter((o) => sortOptions.includes(o.value)) : SORT_OPTIONS;
  const [draft, setDraft] = useState(search);

  useEffect(() => {
    // Keeps the input in sync if the parent resets search externally
    // (e.g. switching tabs) — an external-state sync, not derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft(search);
  }, [search]);

  useEffect(() => {
    const id = setTimeout(() => {
      if (draft !== search) onSearchChange(draft);
    }, 350);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the debounce timer should restart on `draft`, not every time the parent's `search`/onSearchChange identity changes
  }, [draft]);

  return (
    <div className={clsx("flex flex-col gap-3 sm:flex-row sm:items-center", className ?? "mb-4")}>
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={searchPlaceholder}
          className="h-9 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-sm placeholder:text-muted focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/20"
        />
      </div>
      <div className="w-full sm:w-56">
        <Select value={sort} onChange={(e) => onSortChange(e.target.value as ListSort)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}

// --- dates & times -----------------------------------------------------------------

/** "Thu, Sep 24, 2026, 5:32 PM" — for title tooltips on relative times. */
export function fullDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function RelativeTime({ iso, className }: { iso: string | null | undefined; className?: string }) {
  if (!iso) return <span className={className}>—</span>;
  return (
    <time dateTime={iso} title={fullDateTime(iso)} className={clsx("whitespace-nowrap tabular-nums", className)}>
      {timeAgo(iso)}
    </time>
  );
}

/** "2026-09-24" (a calendar day from the API's daily series) -> "Sep 24". */
export function shortDay(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "Nov 2, 2026 – Nov 9, 2026", or just the start, or null when unknown. */
export function tripDateRange(start: string | null | undefined, end: string | null | undefined): string | null {
  if (!start) return end ? `Until ${formatTripDate(end)}` : null;
  if (!end || end === start) return formatTripDate(start);
  return `${formatTripDate(start)} – ${formatTripDate(end)}`;
}

export function travellersLabel(count: number | string | null | undefined): string | null {
  const n = typeof count === "string" ? Number(count) : count;
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return null;
  return `${n} traveller${n === 1 ? "" : "s"}`;
}

export function tripDestination(tr: TripRequestData | null | undefined, fallback?: string | null): string {
  return tr?.destination?.trim() || fallback?.trim() || "Destination not set";
}

// --- people & contact ------------------------------------------------------------------

export function firstName(fullName: string | null | undefined, email?: string | null): string {
  const first = fullName?.trim().split(/\s+/)[0];
  if (first) return first;
  return email?.split("@")[0] ?? "there";
}

/** wa.me wants the full international number as digits only. */
export function whatsappHref(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 6 ? `https://wa.me/${digits}` : null;
}

export function telHref(phone: string | null | undefined): string | null {
  const cleaned = (phone ?? "").replace(/[^\d+]/g, "");
  return cleaned.replace(/\D/g, "").length >= 3 ? `tel:${cleaned}` : null;
}

export function mailtoHref(email: string | null | undefined, subject?: string): string | null {
  if (!email) return null;
  return `mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
}

// --- badges ------------------------------------------------------------------------

export const PLAN_STATUS_META: Record<LeadPlan["status"], { label: string; tone: BadgeTone }> = {
  pending: { label: "In progress", tone: "info" },
  awaiting_human: { label: "Awaiting review", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

export function PlanStatusBadge({ status }: { status: LeadPlan["status"] }) {
  const meta = PLAN_STATUS_META[status] ?? { label: status, tone: "neutral" as const };
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

/** The "Preview itinerary" / "Open PDF" footer row + expandable panel used
 * on any card representing one trip search — the Leads drawer's Plans
 * section and the Visitors drawer's trip list both show the exact same
 * underlying trip_searches row, so this is shared rather than duplicated.
 * "Open PDF" only appears once a PDF actually exists for this search
 * (either the traveler downloaded one via the web widget, or the AI built
 * one at the WhatsApp approval step — see routers/whatsapp._build_approval_reply) —
 * never shown for a search nobody has a document for yet. */
export function ItineraryPreview({
  itinerary,
  pdfUrl,
  label,
  failed,
}: {
  itinerary: string | null;
  pdfUrl: string | null;
  /** Used in the expanded panel's aria-label, e.g. "Itinerary for Rome". */
  label: string;
  /** Swaps the empty-state copy for "this search failed" instead of "not drafted yet". */
  failed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  if (!itinerary) {
    return (
      <p className="border-t border-border px-4 py-2.5 text-[11px] text-muted">
        {failed
          ? "This search failed before an itinerary was drafted."
          : "No itinerary has been drafted for this search yet."}
      </p>
    );
  }

  return (
    <>
      <div className="flex items-stretch border-t border-border">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          className="flex flex-1 items-center justify-between gap-2 bg-background/60 px-4 py-2.5 text-xs font-semibold text-brand transition hover:bg-brand/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/40"
        >
          <span className="flex items-center gap-1.5">
            <ScrollText className="h-3.5 w-3.5" aria-hidden />
            {open ? "Hide itinerary" : "Preview itinerary"}
          </span>
          <ChevronDown className={clsx("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
        {pdfUrl && (
          <a
            href={pdfUrl}
            target="_blank"
            rel="noreferrer"
            title="Open the itinerary PDF"
            className="flex shrink-0 items-center gap-1.5 border-l border-border bg-background/60 px-4 py-2.5 text-xs font-semibold text-muted transition hover:bg-brand/5 hover:text-brand"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            Open PDF
          </a>
        )}
      </div>
      {open && (
        <div
          id={panelId}
          className="max-h-110 overflow-y-auto border-t border-border bg-background px-4 py-4"
          tabIndex={0}
          aria-label={`Itinerary for ${label}`}
        >
          <ItineraryMarkdown markdown={itinerary} />
        </div>
      )}
    </>
  );
}

const LEAD_SOURCE_META: Record<string, { label: string; tone: BadgeTone; icon: LucideIcon }> = {
  plan_download: { label: "PDF download", tone: "brand", icon: FileDown },
  package_enquiry: { label: "Package enquiry", tone: "info", icon: Package },
};

export function LeadSourceBadge({ source }: { source: string }) {
  const meta = LEAD_SOURCE_META[source];
  if (!meta) return <Badge>{source.replace(/_/g, " ")}</Badge>;
  const Icon = meta.icon;
  return (
    <Badge tone={meta.tone}>
      <Icon className="h-3 w-3" aria-hidden />
      {meta.label}
    </Badge>
  );
}

export function DestinationChips({ destinations, max = 3 }: { destinations: string[] | null | undefined; max?: number }) {
  const list = (destinations ?? []).filter(Boolean);
  if (!list.length) return <span className="text-xs text-muted">—</span>;
  const shown = list.slice(0, max);
  const rest = list.length - shown.length;
  return (
    <div className="flex max-w-65 flex-wrap gap-1">
      {shown.map((d) => (
        <span
          key={d}
          className="inline-flex max-w-35 items-center truncate rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium"
          title={d}
        >
          {d}
        </span>
      ))}
      {rest > 0 && (
        <span
          className="inline-flex items-center rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand"
          title={list.slice(max).join(", ")}
        >
          +{rest}
        </span>
      )}
    </div>
  );
}

// --- URL deep links ---------------------------------------------------------------------

/**
 * Reads one query-string parameter once, after mount. It's read in an
 * effect (not during render) because on a client-side navigation the
 * browser URL only switches to the new route after React commits it, and
 * the state is set from a microtask callback so nothing is set
 * synchronously inside the effect. `undefined` = not read yet.
 */
export function useInitialQueryParam(name: string): string | null | undefined {
  const [value, setValue] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setValue(new URLSearchParams(window.location.search).get(name));
    });
    return () => {
      cancelled = true;
    };
  }, [name]);
  return value;
}

/** Keeps a drawer's deep link in the address bar without a navigation. */
export function replaceQueryParam(name: string, value: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (value === null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

// --- mutations that report their own failure ----------------------------------------------

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/** agencyApi.updateLead, toasting the API's message on failure (then re-throwing for useMutation). */
export async function updateLeadWithToast(
  id: number,
  body: { status?: LeadStatus; notes?: string; phone?: string; booking_value_cents?: number; booking_currency?: string }
) {
  try {
    return await agencyApi.updateLead(id, body);
  } catch (e) {
    toast.error(errorMessage(e, "Could not update this lead."));
    throw e;
  }
}

/** Resolves `true` once the download has started (useMutation turns failures into `undefined`). */
export async function exportLeadsWithToast(): Promise<true> {
  try {
    await agencyApi.exportLeadsCsv();
    return true;
  } catch (e) {
    toast.error(errorMessage(e, "Could not export your leads."));
    throw e;
  }
}
