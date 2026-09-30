"use client";

import { useState } from "react";
import {
  Building2,
  Calendar,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Loader2,
  MapPin,
  PenLine,
  Plane,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  extractBudgetHighlight,
  flattenStrayTables,
  looksLikeStructuredItinerary,
  parseItinerary,
  type ItinerarySection,
} from "@/lib/itinerary";
import type { TripRequestData } from "@/lib/chatApi";

export type EditDayHandler = (dayNumber: number, title: string, instruction: string) => void;

const SECTION_ICON: Record<string, React.ReactNode> = {
  flights: <Plane className="h-4 w-4" />,
  hotels: <Building2 className="h-4 w-4" />,
  budget: <Wallet className="h-4 w-4" />,
  other: <Sparkles className="h-4 w-4" />,
};

const SECTION_LABEL: Record<string, string> = {
  flights: "Getting there",
  hotels: "Where to stay",
  budget: "Budget",
};

const QUICK_EDIT_SUGGESTIONS = [
  "Make this day more relaxed, with fewer activities",
  "Add more cultural or historical experiences",
  "Make this day more budget-friendly",
  "Add more outdoor or nature activities",
  "Suggest a different neighborhood for this day",
];

function Prose({ markdown }: { markdown: string }) {
  return (
    <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-headings:my-2 prose-ul:my-1.5 prose-li:my-0.5 [&_*]:text-inherit">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
    </div>
  );
}

function DayEditor({
  dayNumber,
  title,
  onEditDay,
  onDone,
}: {
  dayNumber: number;
  title: string;
  onEditDay: EditDayHandler;
  onDone: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function submit(text: string) {
    if (!text.trim() || submitting) return;
    setSubmitting(true);
    onEditDay(dayNumber, title, text.trim());
    onDone();
  }

  return (
    <div className="mt-3 space-y-2 rounded-xl border border-dashed border-brand/30 bg-brand/5 p-3">
      <p className="text-xs font-medium text-muted">Want something different for this day?</p>
      <div className="flex flex-wrap gap-1.5">
        {QUICK_EDIT_SUGGESTIONS.map((s) => (
          <button
            key={s}
            onClick={() => submit(s)}
            disabled={submitting}
            className="rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] text-muted transition hover:border-brand/50 hover:text-brand disabled:cursor-not-allowed disabled:opacity-60"
          >
            {s}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(instruction);
        }}
        className="flex gap-2"
      >
        <input
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="Or type your own change…"
          disabled={submitting}
          className="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
        />
        <button
          type="submit"
          disabled={submitting || !instruction.trim()}
          className="flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Update"}
        </button>
      </form>
    </div>
  );
}

function DayRow({
  section,
  isLast,
  isOpen,
  onToggle,
  onEditDay,
}: {
  section: ItinerarySection;
  isLast: boolean;
  isOpen: boolean;
  onToggle: () => void;
  onEditDay?: EditDayHandler;
}) {
  const [editing, setEditing] = useState(false);
  const title = section.title?.replace(/^day\s*\d+\s*[:\-–]?\s*/i, "") || "Plans";

  return (
    <div className="flex gap-3">
      <div className="flex flex-col items-center">
        <button
          onClick={onToggle}
          aria-expanded={isOpen}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold shadow-sm transition ${
            isOpen ? "bg-brand text-brand-foreground" : "bg-surface text-brand border-2 border-brand/40"
          }`}
        >
          {section.dayNumber}
        </button>
        {!isLast && <div className="my-1 w-0 flex-1 border-l-2 border-dotted border-brand/30" />}
      </div>

      <div className={`min-w-0 flex-1 ${isLast ? "" : "pb-4"}`}>
        <button
          onClick={onToggle}
          aria-expanded={isOpen}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-left shadow-sm transition hover:border-brand/40"
        >
          <span className="min-w-0">
            <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted">
              Day {section.dayNumber}
            </span>
            <span className="block truncate text-sm font-semibold">{title}</span>
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted transition-transform ${isOpen ? "rotate-180" : ""}`}
          />
        </button>

        {isOpen && (
          <div className="mt-2 rounded-xl border border-border bg-surface px-3.5 py-3 shadow-sm">
            <Prose markdown={section.body} />

            {onEditDay && !editing && (
              <button
                onClick={() => setEditing(true)}
                className="mt-2 flex items-center gap-1.5 text-xs font-medium text-brand hover:underline"
              >
                <PenLine className="h-3.5 w-3.5" />
                Edit this day
              </button>
            )}
            {onEditDay && editing && (
              <DayEditor
                dayNumber={section.dayNumber ?? 0}
                title={title}
                onEditDay={onEditDay}
                onDone={() => setEditing(false)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function InfoCard({ section }: { section: ItinerarySection }) {
  const icon = SECTION_ICON[section.kind] ?? SECTION_ICON.other;
  const label = SECTION_LABEL[section.kind] ?? section.title ?? "Notes";
  return (
    <div className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
      <div className="mb-2.5 flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 text-accent">
          {icon}
        </div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</h4>
      </div>
      {section.body.trim() ? (
        <Prose markdown={section.body} />
      ) : (
        <p className="text-xs italic text-muted">No details provided.</p>
      )}
    </div>
  );
}

/** Renders the LLM-drafted itinerary as a clean, day-by-day template — a
 * connected timeline of single-open-at-a-time day cards, each editable —
 * instead of a raw markdown wall. Falls back to plain markdown if the
 * draft doesn't match the expected "Day N" structure closely enough to
 * parse reliably. */
export default function ItineraryView({
  markdown,
  tripRequest,
  onEditDay,
  extraInfoCard,
}: {
  markdown: string;
  tripRequest?: TripRequestData | null;
  /** When provided, each day gets an "Edit this day" action (quick
   * suggestions + free text) that calls back with the day number, its
   * title, and the requested change. Omit for a read-only display. */
  onEditDay?: EditDayHandler;
  /** An extra card (e.g. the structured weather forecast) rendered as one
   * more cell in the same Getting-there/Where-to-stay/Budget grid, so it
   * fills whatever empty cell that odd-numbered grid would otherwise
   * leave (3 cards in a 2-column grid always leaves one gap) instead of
   * sitting in its own separate full-width block underneath. */
  extraInfoCard?: React.ReactNode;
}) {
  const sections = parseItinerary(markdown);
  const structured = looksLikeStructuredItinerary(sections);
  const days = structured
    ? sections.filter((s) => s.kind === "day").sort((a, b) => (a.dayNumber ?? 0) - (b.dayNumber ?? 0))
    : [];
  // Every day shown at once by default — the traveller sees the whole plan
  // without clicking through it day by day. "Hide details" collapses back
  // to the single-day accordion (one open at a time), which "Show full
  // itinerary" restores.
  const [allExpanded, setAllExpanded] = useState(true);
  const [openDay, setOpenDay] = useState<number | null>(null);

  if (!structured) {
    return (
      <div className="space-y-3">
        <div className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
          <Prose markdown={flattenStrayTables(markdown)} />
        </div>
        {extraInfoCard}
      </div>
    );
  }

  const intro = sections.find((s) => s.kind === "intro");
  const infoSections = sections.filter((s) => s.kind === "flights" || s.kind === "hotels" || s.kind === "budget");
  const other = sections.filter((s) => s.kind === "other");
  const budgetHighlight = extractBudgetHighlight(sections);

  return (
    <div className="space-y-3">
      {tripRequest?.destination && (
        <div className="overflow-hidden rounded-2xl bg-linear-to-br from-brand to-brand-hover px-5 py-4 shadow-sm">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-brand-foreground/80">
            <Sparkles className="h-3.5 w-3.5" />
            Your trip itinerary
          </div>
          <h3 className="mt-1 flex items-center gap-2 text-xl font-bold leading-tight text-brand-foreground">
            <MapPin className="h-5 w-5 shrink-0" />
            <span className="min-w-0 truncate">{tripRequest.destination}</span>
          </h3>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-brand-foreground/90">
            {tripRequest.origin && (
              <span className="flex items-center gap-1.5" title={tripRequest.origin_auto_detected ? "Guessed from your location — say a different city any time to change it." : undefined}>
                <Plane className="h-3.5 w-3.5" />
                From {tripRequest.origin}
                {tripRequest.origin_auto_detected && (
                  <span className="rounded-full bg-brand-foreground/15 px-1.5 py-0.5 text-[10px] font-medium normal-case">
                    detected
                  </span>
                )}
              </span>
            )}
            {tripRequest.start_date && (
              <span className="flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5" />
                {tripRequest.start_date}
                {tripRequest.end_date ? ` – ${tripRequest.end_date}` : ""}
              </span>
            )}
            {typeof tripRequest.duration_days === "number" && (
              <span className="rounded-full bg-brand-foreground/15 px-2.5 py-1 font-medium">
                {tripRequest.duration_days} day{tripRequest.duration_days === 1 ? "" : "s"}
              </span>
            )}
            {typeof tripRequest.adults === "number" && (
              <span className="flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" />
                {tripRequest.adults} traveler{tripRequest.adults === 1 ? "" : "s"}
              </span>
            )}
            {budgetHighlight && (
              <span className="flex items-center gap-1.5 rounded-full bg-white/95 px-2.5 py-1 font-semibold text-brand">
                <Wallet className="h-3.5 w-3.5" />
                Est. {budgetHighlight}
              </span>
            )}
          </div>
        </div>
      )}

      {intro?.body.trim() && (
        <div className="px-1 text-sm leading-relaxed text-foreground/90">
          <Prose markdown={intro.body} />
        </div>
      )}

      {days.length > 0 && (
        <div className="rounded-2xl border border-border bg-surface/60 p-3.5">
          <div className="mb-2 flex justify-end">
            <button
              onClick={() => {
                setAllExpanded((prev) => !prev);
                setOpenDay(null);
              }}
              className="flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-muted transition hover:border-brand/40 hover:text-brand"
            >
              {allExpanded ? (
                <>
                  <ChevronsDownUp className="h-3.5 w-3.5" />
                  Hide full itinerary
                </>
              ) : (
                <>
                  <ChevronsUpDown className="h-3.5 w-3.5" />
                  Show full itinerary
                </>
              )}
            </button>
          </div>
          {days.map((d, i) => (
            <DayRow
              key={d.dayNumber}
              section={d}
              isLast={i === days.length - 1}
              isOpen={allExpanded || openDay === d.dayNumber}
              onToggle={() => {
                if (allExpanded) {
                  // Drilling into one day from the full view — collapse
                  // the rest back to the single-day accordion.
                  setAllExpanded(false);
                  setOpenDay(d.dayNumber ?? null);
                } else {
                  setOpenDay((prev) => (prev === d.dayNumber ? null : d.dayNumber ?? null));
                }
              }}
              onEditDay={onEditDay}
            />
          ))}
        </div>
      )}

      {(infoSections.length > 0 || other.length > 0 || extraInfoCard) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {infoSections.map((s, i) => (
            <InfoCard key={`${s.kind}-${i}`} section={s} />
          ))}
          {other.map((s, i) => (
            <InfoCard key={`other-${i}`} section={s} />
          ))}
          {extraInfoCard}
        </div>
      )}
    </div>
  );
}
