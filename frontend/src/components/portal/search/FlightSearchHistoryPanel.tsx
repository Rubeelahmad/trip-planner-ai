"use client";

import { ArrowRight, Clock, Trash2 } from "lucide-react";
import type { FlightSearchHistoryEntry } from "@/lib/flightSearchHistory";
import { travelersPhrase, tripDate } from "@/components/portal/search/utils";

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** The last few full flight searches (route + dates + passengers) this
 * browser ran — click a row to re-run it, or "Clear all" to wipe the
 * list. Shown only while the search form itself is visible (first visit,
 * or "Edit search" expanded) — once there are results, FlightResults'
 * own sidebar is the relevant "do something with this search" surface. */
export default function FlightSearchHistoryPanel({
  entries,
  onSelect,
  onClearAll,
}: {
  entries: FlightSearchHistoryEntry[];
  onSelect: (entry: FlightSearchHistoryEntry) => void;
  onClearAll: () => void;
}) {
  if (entries.length === 0) return null;

  return (
    <div className="mt-4 rounded-2xl border border-border bg-surface p-3 text-foreground sm:p-3.5">
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
          <Clock className="h-3.5 w-3.5" />
          Past searches
        </p>
        <button
          type="button"
          onClick={onClearAll}
          className="flex items-center gap-1 text-xs font-semibold text-muted hover:text-danger"
        >
          <Trash2 className="h-3 w-3" />
          Clear all
        </button>
      </div>
      <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0 [&::-webkit-scrollbar]:hidden">
        {entries.map((entry) => (
          <li className="shrink-0" key={`${entry.origin}-${entry.destination}-${entry.departure}-${entry.ret}-${entry.oneWay}-${entry.adults}-${entry.children ?? 0}-${entry.infants ?? 0}-${entry.searchedAt}`}>
            <button
              type="button"
              onClick={() => onSelect(entry)}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition hover:border-brand/40 hover:text-brand"
            >
              <span>{entry.origin}</span>
              <ArrowRight className="h-3 w-3 text-brand" aria-hidden />
              <span>{entry.destination}</span>
              <span className="text-muted">
                · {tripDate(entry.departure)} · {travelersPhrase(entry.adults, entry.children, entry.infants)}
              </span>
              <span className="text-muted">· {timeAgo(entry.searchedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
