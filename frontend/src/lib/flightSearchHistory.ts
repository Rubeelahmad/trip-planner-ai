/** The traveler's past flight searches (full route + dates + passengers,
 * not just the places involved — see recentPlaces.ts for that separate,
 * per-field concept) — shown as a "Past searches" list on the Flights
 * page so a previous search can be re-run with one click, plus a "Clear
 * all" to wipe the whole list. Client-side only, same convention as
 * leadInfo.ts/recentPlaces.ts. */
export interface FlightSearchHistoryEntry {
  origin: string;
  destination: string;
  departure: string;
  ret: string;
  oneWay: boolean;
  adults: number;
  // Optional: entries saved before these existed only carry `adults`.
  children?: number;
  infants?: number;
  cabinClass?: string;
  maxStops?: number;
  /** When this search was run — shown as "2 days ago" and used to keep
   * the list ordered newest-first. */
  searchedAt: string;
}

const STORAGE_PREFIX = "ptt_flight_search_history";
const MAX_HISTORY = 6;

function key(agencyKey: string | null): string {
  return `${STORAGE_PREFIX}:${agencyKey ?? "direct"}`;
}

export function getFlightSearchHistory(agencyKey: string | null): FlightSearchHistoryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(key(agencyKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is FlightSearchHistoryEntry =>
          typeof e?.origin === "string" && typeof e?.destination === "string" && typeof e?.departure === "string"
      )
      .slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

/** Adds (or moves to the front, if it's a re-run of the same search) an
 * entry — deduped on route + dates + passengers, not on searchedAt, so
 * searching the exact same thing twice doesn't create two rows. */
export function addFlightSearchHistoryEntry(agencyKey: string | null, entry: Omit<FlightSearchHistoryEntry, "searchedAt">): void {
  if (typeof window === "undefined") return;
  try {
    // The search form keeps whatever return date was last typed even
    // after switching to "one way" (it just stops sending it) — normalize
    // it away here so a one-way search is never stored carrying a
    // leftover return date that doesn't actually apply to it. Without
    // this, re-running the same one-way search after a round-trip one
    // (same route/dates/passengers, only `oneWay` differs) produced two
    // entries whose rendered React key was identical.
    const normalized = { ...entry, ret: entry.oneWay ? "" : entry.ret };
    const signature = (e: Omit<FlightSearchHistoryEntry, "searchedAt">) =>
      `${e.origin}|${e.destination}|${e.departure}|${e.ret}|${e.oneWay}|${e.adults}|${e.children ?? 0}|${e.infants ?? 0}|${e.cabinClass ?? ""}|${e.maxStops ?? 1}`;
    const existing = getFlightSearchHistory(agencyKey).filter((e) => signature(e) !== signature(normalized));
    const next = [{ ...normalized, searchedAt: new Date().toISOString() }, ...existing].slice(0, MAX_HISTORY);
    localStorage.setItem(key(agencyKey), JSON.stringify(next));
  } catch {
    // private browsing / storage disabled — just won't persist
  }
}

export function clearFlightSearchHistory(agencyKey: string | null): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(key(agencyKey));
  } catch {
    // ignore
  }
}
