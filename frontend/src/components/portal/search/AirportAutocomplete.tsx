"use client";

import { useEffect, useRef, useState } from "react";
import { Clock, Plane, X } from "lucide-react";
import clsx from "clsx";
import { publicApi, type PlaceSuggestion } from "@/lib/b2bApi";
import { BOX_CONTROL, fieldA11y } from "@/components/portal/search/shared";
import { countryFlag } from "@/components/portal/search/utils";
import { addRecentPlace, getRecentPlaces, placeLabel, type RecentPlace } from "@/lib/recentPlaces";

const DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 2;

/** Origin/destination input with live airport/city autocomplete (debounced,
 * via Duffel's Places API — see routers/public.py's places_suggestions) and
 * a "last 3 places you searched" quick-pick list shown before typing
 * anything. Renders as a drop-in replacement for the plain <input> that
 * used to sit inside SearchField — the dropdown positions itself off
 * SearchField's own relative wrapper, so no layout changes needed there. */
export default function AirportAutocomplete({
  id,
  value,
  onChange,
  error,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  // Raw API results — not cleared synchronously when the query shortens
  // below MIN_QUERY_LENGTH (that would be a setState call at the top of
  // an effect body, which react-hooks/set-state-in-effect flags); instead
  // `suggestions` below derives "too short -> show nothing" at render
  // time, so the effect only ever sets state from the async fetch itself.
  const [rawSuggestions, setRawSuggestions] = useState<PlaceSuggestion[]>([]);
  const [recent, setRecent] = useState<RecentPlace[]>([]);
  const [isFetching, setIsFetching] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const listboxId = `${id}-listbox`;

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  useEffect(() => {
    const query = value.trim();
    if (query.length < MIN_QUERY_LENGTH) return;
    const requestId = ++requestIdRef.current;
    const timer = setTimeout(async () => {
      setIsFetching(true);
      try {
        const res = await publicApi.placesSuggestions(query);
        if (requestIdRef.current === requestId) setRawSuggestions(res.places);
      } catch {
        if (requestIdRef.current === requestId) setRawSuggestions([]);
      } finally {
        if (requestIdRef.current === requestId) setIsFetching(false);
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value]);

  const showingRecent = value.trim().length < MIN_QUERY_LENGTH;
  const suggestions = showingRecent ? [] : rawSuggestions;
  const loading = isFetching && !showingRecent;
  const items: { key: string; label: string; flag: string; icon: typeof Plane; onSelect: () => void }[] = showingRecent
    ? recent.map((p) => ({
        key: p.iata_code, label: p.label, flag: countryFlag(p.country_code), icon: Clock,
        onSelect: () => pick(p.iata_code, p.label, p.country_code),
      }))
    : suggestions.map((s) => ({
        key: `${s.iata_code}-${s.type}-${s.name}`, label: placeLabel(s), flag: countryFlag(s.country_code), icon: Plane,
        onSelect: () => pickSuggestion(s),
      }));

  function pick(iataCode: string, label: string, countryCode?: string | null) {
    onChange(label);
    addRecentPlace({ iata_code: iataCode, label, country_code: countryCode });
    setOpen(false);
  }

  function pickSuggestion(s: PlaceSuggestion) {
    pick(s.iata_code, placeLabel(s), s.country_code);
  }

  function handleFocus() {
    setRecent(getRecentPlaces());
    setHighlighted(0);
    setOpen(true);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || items.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && items[highlighted]) {
      e.preventDefault();
      items[highlighted].onSelect();
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <input
        {...fieldA11y(id, error)}
        className={BOX_CONTROL}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={handleFocus}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        maxLength={80}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={listboxId}
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            onChange("");
            setRawSuggestions([]);
            document.getElementById(id)?.focus();
          }}
          aria-label="Clear"
          // Sits at the top-right corner of the whole field (level with the
          // "FROM"/"TO" label, not the typed value below it) — an opaque
          // background so it also masks the browser's own native clear
          // icon on this input if one still slips through.
          className="absolute -top-5.5 right-0 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-background text-muted shadow-sm ring-1 ring-border transition hover:bg-foreground/10 hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
      {open && (loading || items.length > 0 || (!showingRecent && value.trim().length >= MIN_QUERY_LENGTH)) && (
        <div
          id={listboxId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-20 mt-1.5 max-h-72 overflow-auto rounded-xl border border-border bg-surface py-1.5 shadow-lg"
        >
          {showingRecent && items.length > 0 && (
            <p className="px-3 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted">Recent</p>
          )}
          {loading && !showingRecent ? (
            <p className="px-3 py-2 text-xs text-muted">Searching…</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted">No matches — try a different spelling.</p>
          ) : (
            items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={i === highlighted}
                onMouseDown={(e) => e.preventDefault()}
                onClick={item.onSelect}
                className={clsx(
                  "flex w-full items-center gap-2 px-3 py-2 text-left text-sm",
                  i === highlighted ? "bg-brand/10 text-brand" : "hover:bg-foreground/5"
                )}
              >
                <item.icon className="h-3.5 w-3.5 shrink-0 text-muted" />
                {item.flag && (
                  <span className="shrink-0 text-base leading-none" aria-hidden>
                    {item.flag}
                  </span>
                )}
                <span className="truncate">{item.label}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
