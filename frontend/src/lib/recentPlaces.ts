import type { PlaceSuggestion } from "@/lib/b2bApi";

/** The last 3 distinct airports/cities picked from the flight search
 * autocomplete (either field — origin and destination share one list,
 * same "recent" concept a traveler has in mind either way), shown as
 * quick-pick suggestions the moment the field is focused, before they've
 * typed anything. Client-side only, same convention as leadInfo.ts. */
export interface RecentPlace {
  iata_code: string;
  label: string;
  country_code?: string | null;
}

const STORAGE_KEY = "ptt_recent_places";
const MAX_RECENT = 3;

export function getRecentPlaces(): RecentPlace[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p): p is RecentPlace => typeof p?.iata_code === "string" && typeof p?.label === "string")
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

export function addRecentPlace(place: RecentPlace): void {
  if (typeof window === "undefined") return;
  try {
    const existing = getRecentPlaces().filter((p) => p.iata_code !== place.iata_code);
    const next = [place, ...existing].slice(0, MAX_RECENT);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // private browsing / storage disabled — just won't persist
  }
}

/** A consistent "City (CODE)" / "Airport name (CODE)" label, used both for
 * the recent-places list and for what actually fills the search field
 * once a suggestion is picked. */
export function placeLabel(place: PlaceSuggestion): string {
  const name = place.type === "airport" ? place.name : place.city_name || place.name;
  return name ? `${name} (${place.iata_code})` : place.iata_code;
}
