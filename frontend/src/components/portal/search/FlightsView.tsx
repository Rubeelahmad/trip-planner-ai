"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plane,
  Radar,
  Route,
  SearchX,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { publicApi, type FlightSearchResult } from "@/lib/b2bApi";
import type { FlightOfferOption } from "@/lib/api";
import { useMutation } from "@/lib/useApi";
import { useTenant } from "@/components/portal/TenantProvider";
import { Button, Card, EmptyState, ErrorNotice } from "@/components/ui";
import FlightCard, { FlightCardSkeleton, offerMinutes } from "@/components/portal/search/FlightCard";
import TripComboCard from "@/components/portal/search/TripComboCard";
import { FlightSearchForm, paramsFromForm, type FlightForm, type FlightParams } from "@/components/portal/search/FlightSearchForm";
import {
  PlanWithAiCard,
  ResultsHeader,
  SampleNote,
  SearchCard,
  SearchHero,
} from "@/components/portal/search/shared";
import { CABIN_LABELS, type PassengerMix } from "@/components/portal/search/PassengersCabinPicker";
import {
  addDaysYmd,
  travelersPhrase,
  isValidYmd,
  minutesOfDay,
  plannerPath,
  plural,
  readSession,
  toAmount,
  todayYmd,
  tripDate,
  writeSession,
} from "@/components/portal/search/utils";
import { stashSelectedFlight, syncTravelerDraftCounts } from "@/components/portal/search/detailStorage";
import TimeRangeSlider from "@/components/portal/search/TimeRangeSlider";
import FlightSearchHistoryPanel from "@/components/portal/search/FlightSearchHistoryPanel";
import {
  addFlightSearchHistoryEntry,
  clearFlightSearchHistory,
  getFlightSearchHistory,
  type FlightSearchHistoryEntry,
} from "@/lib/flightSearchHistory";

// --- model ---------------------------------------------------------------------------------

interface LastSearch {
  params: FlightParams;
  data: FlightSearchResult;
}

type SortKey = "cheapest" | "priciest" | "shortest" | "longest";
type StopsMax = "any" | "0" | "1" | "2";
const DAY_MINUTES: [number, number] = [0, 23 * 60 + 59];
const PAGE_SIZE = 10;
// The "Bundle this flight with a hotel" card is hidden for now, not removed: flip this to true to bring it back. While it is false the card is not
// rendered at all, so its nearby-hotel lookup does not run either.
const SHOW_TRIP_COMBO = false;

const STORAGE_PREFIX = "ptt_flight_search";

const ORIGIN_FIELD_ID = "flight-origin";

const CABIN_CLASSES: PassengerMix["cabinClass"][] = ["economy", "premium_economy", "business", "first"];

function defaultForm(today: string): FlightForm {
  return {
    origin: "",
    destination: "",
    departure: addDaysYmd(today, 14),
    ret: addDaysYmd(today, 21),
    oneWay: false,
    adults: 1,
    children: 0,
    infants: 0,
    cabinClass: "economy",
    maxStops: 1,
  };
}

/** Restores the last search of this browser tab (dates that have since
 * slipped into the past fall back to sensible defaults). */
function restore(storageKey: string, today: string): { form: FlightForm; last: LastSearch | null } {
  const defaults = defaultForm(today);
  const stored = readSession<{ form?: Partial<FlightForm>; last?: LastSearch | null }>(storageKey);
  const f = stored?.form;
  if (!f || typeof f !== "object") return { form: defaults, last: null };

  const departure =
    typeof f.departure === "string" && isValidYmd(f.departure) && f.departure >= today ? f.departure : defaults.departure;
  let ret = typeof f.ret === "string" && isValidYmd(f.ret) ? f.ret : "";
  if (!ret || ret < departure) ret = addDaysYmd(departure, 7);
  const adults = typeof f.adults === "number" && Number.isInteger(f.adults) && f.adults >= 1 && f.adults <= 9 ? f.adults : 1;
  const children = typeof f.children === "number" && Number.isInteger(f.children) && f.children >= 0 && f.children <= 8 ? f.children : 0;
  const infants =
    typeof f.infants === "number" && Number.isInteger(f.infants) && f.infants >= 0 && f.infants <= adults ? f.infants : 0;
  const form: FlightForm = {
    origin: typeof f.origin === "string" ? f.origin.slice(0, 80) : "",
    destination: typeof f.destination === "string" ? f.destination.slice(0, 80) : "",
    departure,
    ret,
    oneWay: f.oneWay === true,
    adults,
    children,
    infants,
    cabinClass: CABIN_CLASSES.includes(f.cabinClass as PassengerMix["cabinClass"]) ? (f.cabinClass as PassengerMix["cabinClass"]) : "economy",
    maxStops: f.maxStops === 0 || f.maxStops === 2 ? f.maxStops : 1,
  };

  const last = stored?.last;
  const lastOk =
    !!last &&
    typeof last.params?.departure_date === "string" &&
    last.params.departure_date >= today &&
    Array.isArray(last.data?.options);
  return { form, last: lastOk ? last : null };
}

/** A "Top searches" card (Popular Searches page) deep-links here as
 * `/flights?origin=...&destination=...` — same idea as restore() but
 * from the URL instead of this tab's own last search, and only
 * recognized when origin/destination/a valid departure date are all
 * present (a plain visit to /flights has none of these, so this safely
 * falls through to the normal restore-from-storage path). */
function formFromSearchParams(sp: URLSearchParams, today: string): FlightForm | null {
  const origin = sp.get("origin")?.trim();
  const destination = sp.get("destination")?.trim();
  const departure = sp.get("departure_date") ?? undefined;
  if (!origin || !destination || !departure || !isValidYmd(departure) || departure < today) return null;

  const oneWay = sp.get("one_way") === "1";
  const returnRaw = sp.get("return_date") ?? undefined;
  const ret = !oneWay && returnRaw && isValidYmd(returnRaw) && returnRaw >= departure ? returnRaw : addDaysYmd(departure, 7);
  const adults = clampInt(sp.get("adults"), 1, 1, 9);
  const children = clampInt(sp.get("children"), 0, 0, 8);
  const infants = clampInt(sp.get("infants"), 0, 0, adults);
  const cabinRaw = sp.get("cabin_class");
  const cabinClass = CABIN_CLASSES.includes(cabinRaw as PassengerMix["cabinClass"]) ? (cabinRaw as PassengerMix["cabinClass"]) : "economy";
  const stopsRaw = sp.get("max_stops");
  const maxStops: FlightForm["maxStops"] = stopsRaw === "0" ? 0 : stopsRaw === "2" ? 2 : 1;
  return { origin: origin.slice(0, 80), destination: destination.slice(0, 80), departure, ret, oneWay, adults, children, infants, cabinClass, maxStops };
}

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return raw !== null && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function sortFlights(options: FlightOfferOption[], sort: SortKey): FlightOfferOption[] {
  const price = (o: FlightOfferOption) => toAmount(o.price) ?? Number.POSITIVE_INFINITY;
  const minutes = (o: FlightOfferOption) => offerMinutes(o) || Number.POSITIVE_INFINITY;
  const list = [...options];
  if (sort === "priciest") list.sort((a, b) => price(b) - price(a));
  else if (sort === "shortest") list.sort((a, b) => minutes(a) - minutes(b) || price(a) - price(b));
  else if (sort === "longest") list.sort((a, b) => minutes(b) - minutes(a) || price(a) - price(b));
  else list.sort((a, b) => price(a) - price(b));
  return list;
}

function maxStops(offer: FlightOfferOption): number {
  return Math.max(0, ...offer.itineraries.map((itin) => itin.segments.length - 1));
}

/** Every distinct marketing carrier appearing in this result set, for the
 * "Airlines" filter dropdown — built from the actual results rather than
 * a static list, so it never offers an airline with zero matching flights. */
function carriersIn(options: FlightOfferOption[]): { code: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const o of options) {
    for (const itin of o.itineraries) {
      for (const seg of itin.segments) {
        if (seg.carrier && !seen.has(seg.carrier)) seen.set(seg.carrier, seg.carrier_name || seg.carrier);
      }
    }
  }
  return Array.from(seen, ([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name));
}

interface FlightFilters {
  stopsMax: StopsMax;
  airline: string;
  flightNumber: string;
  takeoffRange: [number, number];
  landingRange: [number, number];
}

function defaultFilters(): FlightFilters {
  return { stopsMax: "any", airline: "", flightNumber: "", takeoffRange: DAY_MINUTES, landingRange: DAY_MINUTES };
}

function hasActiveFilters(f: FlightFilters): boolean {
  return (
    f.stopsMax !== "any" ||
    f.airline !== "" ||
    f.flightNumber.trim() !== "" ||
    f.takeoffRange[0] !== DAY_MINUTES[0] ||
    f.takeoffRange[1] !== DAY_MINUTES[1] ||
    f.landingRange[0] !== DAY_MINUTES[0] ||
    f.landingRange[1] !== DAY_MINUTES[1]
  );
}

function filterFlights(options: FlightOfferOption[], f: FlightFilters): FlightOfferOption[] {
  const flightNumberQuery = f.flightNumber.trim().toLowerCase();
  return options.filter((o) => {
    if (f.stopsMax !== "any" && maxStops(o) > Number(f.stopsMax)) return false;
    if (f.airline && !o.itineraries.some((it) => it.segments.some((s) => s.carrier === f.airline))) return false;
    if (flightNumberQuery && !o.itineraries.some((it) => it.segments.some((s) => s.flight_number.toLowerCase().includes(flightNumberQuery)))) {
      return false;
    }
    const firstSeg = o.itineraries[0]?.segments[0];
    const lastItin = o.itineraries[0];
    const lastSeg = lastItin?.segments[lastItin.segments.length - 1];
    if (firstSeg) {
      const t = minutesOfDay(firstSeg.departure);
      if (t < f.takeoffRange[0] || t > f.takeoffRange[1]) return false;
    }
    if (lastSeg) {
      const t = minutesOfDay(lastSeg.arrival);
      if (t < f.landingRange[0] || t > f.landingRange[1]) return false;
    }
    return true;
  });
}

function flightPrompt(p: FlightParams): string {
  const who = `for ${travelersPhrase(p.adults, p.children, p.infants)}`;
  return p.return_date
    ? `Plan a trip from ${p.origin} to ${p.destination} from ${tripDate(p.departure_date)} to ${tripDate(p.return_date)} ${who}`
    : `Plan a trip from ${p.origin} to ${p.destination} departing ${tripDate(p.departure_date)} ${who}`;
}

// --- small controls ----------------------------------------------------------------------------

// --- view ------------------------------------------------------------------------------------

export default function FlightsView() {
  const tenant = useTenant();
  const router = useRouter();
  const searchParams = useSearchParams();
  const storageKey = `${STORAGE_PREFIX}:${tenant.agencyKey ?? "direct"}`;
  const [boot] = useState(() => {
    const today = todayYmd();
    const urlForm = formFromSearchParams(searchParams, today);
    if (urlForm) return { today, form: urlForm, last: null, autoSearch: true };
    return { today, ...restore(storageKey, today), autoSearch: false };
  });
  const [form, setForm] = useState<FlightForm>(boot.form);
  const [last, setLast] = useState<LastSearch | null>(boot.last);
  const [pending, setPending] = useState<FlightParams | null>(null);
  const [sort, setSort] = useState<SortKey>("cheapest");
  const [filters, setFilters] = useState<FlightFilters>(defaultFilters);
  // Collapsed to a compact summary once a search has run (restored from a
  // previous visit counts) — "Edit search" re-expands the same form
  // inline above the results, rather than a separate page/modal.
  const [editOpen, setEditOpen] = useState(() => !boot.last);
  const [history, setHistory] = useState<FlightSearchHistoryEntry[]>(() => getFlightSearchHistory(tenant.agencyKey));
  const search = useMutation(publicApi.searchFlights);
  const resultsRef = useRef<HTMLElement>(null);

  // Only on a genuinely fresh visit — no restored search, no deep-linked
  // ?origin= — pre-fill ORIGIN (never destination) from a best-effort
  // "where is this traveler probably flying from" IP geolocation guess,
  // so a first-time visitor doesn't have to type their own home airport.
  // The functional update only applies it if the origin field is STILL
  // empty by the time the lookup resolves, so a traveler who already
  // started typing (or picked something) before this returns is never
  // overwritten.
  useEffect(() => {
    if (boot.form.origin !== "") return;
    let cancelled = false;
    publicApi
      .geolocateOrigin()
      .then(({ origin }) => {
        if (cancelled || !origin) return;
        setForm((f) => (f.origin === "" ? { ...f, origin: origin.label } : f));
      })
      .catch(() => {
        // Best-effort only — the field just stays blank, same as if this
        // feature didn't exist.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function revealResults() {
    requestAnimationFrame(() => {
      const el = resultsRef.current;
      if (el && el.getBoundingClientRect().top > window.innerHeight * 0.75) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }

  async function runSearch(params: FlightParams, snapshot: FlightForm) {
    setPending(params);
    setSort("cheapest");
    setFilters(defaultFilters());
    revealResults();
    const data = await search.run(params);
    if (!data) return;
    const next = { params, data };
    setLast(next);
    setEditOpen(false);
    writeSession(storageKey, { form: snapshot, last: next });
    addFlightSearchHistoryEntry(tenant.agencyKey, {
      origin: snapshot.origin,
      destination: snapshot.destination,
      departure: snapshot.departure,
      ret: snapshot.ret,
      oneWay: snapshot.oneWay,
      adults: snapshot.adults,
      children: snapshot.children,
      infants: snapshot.infants,
      cabinClass: snapshot.cabinClass,
      maxStops: snapshot.maxStops,
    });
    setHistory(getFlightSearchHistory(tenant.agencyKey));
  }

  // A deep link from the Popular Searches page's "Top searches" cards
  // (see formFromSearchParams) runs its search once, immediately — the
  // whole point of clicking one of those cards is to land straight on
  // results, not an already-filled-in form the traveler still has to submit.
  useEffect(() => {
    if (!boot.autoSearch) return;
    // Deferred a tick so runSearch's own setState calls aren't made
    // synchronously from inside the effect body (react-hooks/set-state-in-effect).
    const timer = setTimeout(() => void runSearch(paramsFromForm(boot.form), boot.form), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyHistoryEntry(entry: FlightSearchHistoryEntry) {
    // Older entries predate the children/infants/cabin class fields and
    // fall back to an adults-only economy mix.
    const snapshot: FlightForm = {
      origin: entry.origin,
      destination: entry.destination,
      departure: entry.departure,
      ret: entry.ret,
      oneWay: entry.oneWay,
      adults: entry.adults,
      children: entry.children ?? 0,
      infants: entry.infants ?? 0,
      cabinClass: (CABIN_CLASSES.includes(entry.cabinClass as FlightForm["cabinClass"]) ? entry.cabinClass : "economy") as FlightForm["cabinClass"],
      maxStops: entry.maxStops === 0 || entry.maxStops === 2 ? entry.maxStops : 1,
    };
    setForm(snapshot);
    void runSearch(paramsFromForm(snapshot), snapshot);
  }

  function clearHistory() {
    clearFlightSearchHistory(tenant.agencyKey);
    setHistory([]);
  }

  const agencyName = tenant.agency?.name;

  const searchForm = (
    <FlightSearchForm
      form={form}
      onFormChange={setForm}
      onSubmit={(params, snapshot) => runSearch(params, snapshot)}
      busy={search.busy}
    />
  );

  return (
    <div className="flex-1">
      <SearchHero
        scene="flight"
        icon={Plane}
        highlights={[
          { icon: Radar, label: "Live airline fares" },
          { icon: Route, label: "Nonstop to multi-stop" },
          { icon: ShieldCheck, label: "Fare rules shown upfront" },
          { icon: Clock, label: "Hold fares where offered" },
        ]}
        eyebrow="Flights"
        title="Find your flight"
        subtitle={
          agencyName
            ? `Compare fares for your next trip, then let ${agencyName}'s AI planner build a day-by-day itinerary around the flight you like.`
            : "Compare fares on any route, then turn the flight you like into a day-by-day itinerary with our AI trip planner."
        }
      >
        {!last || editOpen ? (
          <SearchCard>
            {searchForm}
            {last && (
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="mt-2 text-xs font-medium text-muted hover:text-brand"
              >
                Cancel
              </button>
            )}
          </SearchCard>
        ) : (
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/25 bg-white/10 px-4 py-3 text-start text-white shadow-lg shadow-black/20 backdrop-blur transition hover:border-white/50 hover:bg-white/15"
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-bold">
                {last.params.origin} <ArrowRight className="inline h-3.5 w-3.5 text-[#ffd9a0]" /> {last.params.destination}
              </p>
              <p className="text-xs text-white/75">
                {last.params.return_date
                  ? `${tripDate(last.params.departure_date)} – ${tripDate(last.params.return_date)}`
                  : `${tripDate(last.params.departure_date)} · one way`}{" "}
                · {travelersPhrase(last.params.adults, last.params.children, last.params.infants)} · {CABIN_LABELS[last.params.cabin_class as keyof typeof CABIN_LABELS] ?? "Economy"}
              </p>
            </div>
            <span className="pointer-events-none inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-full bg-white px-4 text-xs font-bold text-[#1a1424]">
              Edit search
            </span>
          </button>
        )}
        <FlightSearchHistoryPanel entries={history} onSelect={applyHistoryEntry} onClearAll={clearHistory} />
      </SearchHero>

      <section
        ref={resultsRef}
        aria-live="polite"
        aria-busy={search.busy}
        aria-label="Flight results"
        className="mx-auto w-full max-w-6xl scroll-mt-32 px-4 py-8 sm:px-6 sm:py-10"
      >
        {search.busy ? (
          <div className="space-y-4">
            <ResultsHeader
              title="Searching flights…"
              summary={pending ? `${pending.origin} to ${pending.destination} · ${tripDate(pending.departure_date)}` : undefined}
            />
            <span className="sr-only">Searching for flights, please wait.</span>
            {[0, 1, 2].map((i) => (
              <FlightCardSkeleton key={i} />
            ))}
          </div>
        ) : search.error ? (
          <ErrorNotice message={search.error} onRetry={pending ? () => void runSearch(pending, form) : undefined} />
        ) : last ? (
          <FlightResults
            last={last}
            sort={sort}
            onSort={setSort}
            filters={filters}
            onFilters={setFilters}
            planHref={tenant.href(plannerPath(flightPrompt(last.params)))}
            onChangeSearch={() => document.getElementById(ORIGIN_FIELD_ID)?.focus()}
            onViewDetails={(flight) => {
              stashSelectedFlight(tenant.agencyKey, { params: last.params, flight, allFlights: last.data.options });
              syncTravelerDraftCounts(tenant.agencyKey, {
                adults: last.params.adults, children: last.params.children, infants: last.params.infants,
              });
              router.push(tenant.href("/flights/fare-options"));
            }}
          />
        ) : (
          <PlanWithAiCard
            href={tenant.href("/")}
            title="Not sure where to go yet?"
            description={`Describe the trip you have in mind and ${
              agencyName ? `${agencyName}'s` : "our"
            } AI planner drafts a day-by-day itinerary, checking flights, hotels and the weather along the way.`}
            cta="Plan with AI"
          />
        )}
      </section>
    </div>
  );
}

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "cheapest", label: "Least expensive" },
  { value: "priciest", label: "Most expensive" },
  { value: "shortest", label: "Shortest duration" },
  { value: "longest", label: "Longest duration" },
];

const STOPS_OPTIONS: { value: StopsMax; label: string }[] = [
  { value: "0", label: "Direct only" },
  { value: "1", label: "1 stop at most" },
  { value: "2", label: "2 stops at most" },
  { value: "any", label: "Any number of stops" },
];

function RadioGroup<T extends string>({
  name,
  value,
  onChange,
  options,
}: {
  name: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div role="radiogroup" className="space-y-2">
      {options.map((opt) => (
        <label key={opt.value} className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name={name}
            checked={value === opt.value}
            onChange={() => onChange(opt.value)}
            className="h-3.5 w-3.5 accent-brand"
          />
          {opt.label}
        </label>
      ))}
    </div>
  );
}

function FlightFiltersSidebar({
  options,
  sort,
  onSort,
  filters,
  onFilters,
}: {
  options: FlightOfferOption[];
  sort: SortKey;
  onSort: (s: SortKey) => void;
  filters: FlightFilters;
  onFilters: (f: FlightFilters) => void;
}) {
  const carriers = carriersIn(options);
  const [open, setOpen] = useState(false);
  const active = hasActiveFilters(filters);
  return (
    <aside className="min-w-0 space-y-3 lg:sticky lg:top-6 lg:self-start">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-start shadow-sm lg:hidden"
      >
        <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-brand" aria-hidden />
          <span className="truncate">Sort &amp; filter</span>
          {active && <span className="rounded-full bg-brand px-2 py-0.5 text-[10px] font-bold text-white">On</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
          {SORT_OPTIONS.find((o) => o.value === sort)?.label}
          <ChevronDown className={clsx("h-4 w-4 transition", open && "rotate-180")} aria-hidden />
        </span>
      </button>
      <Card className={clsx("space-y-5", !open && "hidden lg:block")}>
        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Sort by</h3>
          <RadioGroup name="flight-sort" value={sort} onChange={onSort} options={SORT_OPTIONS} />
        </div>

        <div className="border-t border-border pt-4">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Stops</h3>
          <RadioGroup
            name="flight-stops"
            value={filters.stopsMax}
            onChange={(v) => onFilters({ ...filters, stopsMax: v })}
            options={STOPS_OPTIONS}
          />
        </div>

        <div className="border-t border-border pt-4">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Airlines</h3>
          <select
            value={filters.airline}
            onChange={(e) => onFilters({ ...filters, airline: e.target.value })}
            className="h-9 w-full cursor-pointer rounded-lg border border-border bg-background px-2 text-sm focus:border-brand focus:outline-none"
          >
            <option value="">All airlines</option>
            {carriers.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="border-t border-border pt-4">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Flight number</h3>
          <input
            type="text"
            value={filters.flightNumber}
            onChange={(e) => onFilters({ ...filters, flightNumber: e.target.value })}
            placeholder="e.g. 3551"
            className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-sm focus:border-brand focus:outline-none"
          />
        </div>

        <div className="space-y-4 border-t border-border pt-4">
          <h3 className="text-xs font-bold uppercase tracking-wide text-muted">Flight time</h3>
          <TimeRangeSlider label="Take-off" value={filters.takeoffRange} onChange={(v) => onFilters({ ...filters, takeoffRange: v })} />
          <TimeRangeSlider label="Landing" value={filters.landingRange} onChange={(v) => onFilters({ ...filters, landingRange: v })} />
        </div>

        {hasActiveFilters(filters) && (
          <button
            type="button"
            onClick={() => onFilters(defaultFilters())}
            className="w-full border-t border-border pt-4 text-left text-xs font-semibold text-brand hover:underline"
          >
            Clear all filters
          </button>
        )}
      </Card>
    </aside>
  );
}

/** "Showing 1-10 of 34" + Previous/Next — plain page-at-a-time pagination
 * over the already-fetched, already-filtered/sorted results (the API
 * returns every matching offer in one response, so this is client-side
 * slicing, not another network request). */
function PaginationBar({
  page,
  totalPages,
  totalCount,
  onChange,
}: {
  page: number;
  totalPages: number;
  totalCount: number;
  onChange: (page: number) => void;
}) {
  if (totalPages <= 1) return null;
  const start = (page - 1) * PAGE_SIZE + 1;
  const end = Math.min(page * PAGE_SIZE, totalCount);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <p className="text-xs text-muted">
        Showing <span className="font-semibold text-foreground">{start}–{end}</span> of{" "}
        <span className="font-semibold text-foreground">{totalCount}</span> flights
      </p>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          icon={ChevronLeft}
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          Previous
        </Button>
        <span className="text-xs font-semibold tabular-nums text-muted">
          Page {page} of {totalPages}
        </span>
        <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>
          Next
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

function FlightResults({
  last,
  sort,
  onSort,
  filters,
  onFilters,
  planHref,
  onChangeSearch,
  onViewDetails,
}: {
  last: LastSearch;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  filters: FlightFilters;
  onFilters: (f: FlightFilters) => void;
  planHref: string;
  onChangeSearch: () => void;
  onViewDetails: (flight: FlightOfferOption) => void;
}) {
  const { params, data } = last;
  const filtered = filterFlights(data.options, filters);
  const options = sortFlights(filtered, sort);
  const [page, setPage] = useState(1);
  // A new route/dates/sort/filter combo should start back at page 1 — set
  // during render (comparing against the key we last saw), not an effect,
  // so there's no flash of the old page before React corrects it.
  const resetKey = `${params.origin}|${params.destination}|${params.departure_date}|${params.return_date ?? ""}|${params.adults}|${params.children}|${params.infants}|${sort}|${JSON.stringify(filters)}`;
  const [seenResetKey, setSeenResetKey] = useState(resetKey);
  if (resetKey !== seenResetKey) {
    setSeenResetKey(resetKey);
    setPage(1);
  }
  const totalPages = Math.max(1, Math.ceil(options.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageOptions = options.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const listTopRef = useRef<HTMLUListElement>(null);
  function goToPage(next: number) {
    setPage(next);
    listTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const dates = params.return_date
    ? `${tripDate(params.departure_date)} – ${tripDate(params.return_date)}`
    : `${tripDate(params.departure_date)} · one way`;
  const title = (
    <span className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 sm:flex-nowrap">
      <span className="sm:truncate">{params.origin}</span>
      <ArrowRight className="h-4 w-4 shrink-0 text-brand" aria-hidden />
      <span className="sr-only">to</span>
      <span className="sm:truncate">{params.destination}</span>
    </span>
  );

  const found = data.total_found ?? data.options.length;
  const nonstopFound = data.nonstop_found ?? 0;
  const stopsLabel = params.max_stops === 0 ? "Nonstop only" : params.max_stops === 2 ? "Up to 2 stops" : null;

  if (data.options.length === 0) {
    return (
      <div className="space-y-4">
        <ResultsHeader title={title} summary={`${dates} · ${travelersPhrase(params.adults, params.children, params.infants)}`} />
        {data.sample && (
          <SampleNote>Showing sample fares — live airline prices appear once the flight data provider is connected.</SampleNote>
        )}
        <Card>
          <EmptyState
            icon={SearchX}
            title="No flights found"
            description={data.error ?? "Try nearby dates, a different airport or the city's IATA code."}
            action={
              <Button variant="secondary" onClick={onChangeSearch}>
                Change search
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
      <FlightFiltersSidebar options={data.options} sort={sort} onSort={onSort} filters={filters} onFilters={onFilters} />

      <div className="min-w-0 space-y-4">
        <ResultsHeader
          title={title}
          summary={
            <span className="tabular-nums">
              <strong className="font-bold text-foreground">{plural(found, "flight")} found</strong>
              {nonstopFound > 0 && params.max_stops !== 0 && ` · ${nonstopFound} nonstop`}
              {stopsLabel && ` · ${stopsLabel}`}
              {options.length !== found && ` · showing ${options.length}`}
              <span className="hidden sm:inline"> · </span>
              <span className="block sm:inline">{`${dates} · ${travelersPhrase(params.adults, params.children, params.infants)}`}</span>
            </span>
          }
        />
        {data.sample && (
          <SampleNote>Showing sample fares — live airline prices appear once the flight data provider is connected.</SampleNote>
        )}
        {options.length === 0 ? (
          <Card>
            <EmptyState
              icon={SearchX}
              title="No flights match your filters"
              description="Try widening the time range, clearing the airline filter, or allowing more stops."
              action={
                <Button variant="secondary" onClick={() => onFilters(defaultFilters())}>
                  Clear filters
                </Button>
              }
            />
          </Card>
        ) : (
          <>
            {SHOW_TRIP_COMBO && (
              <TripComboCard
                key={`${params.destination}:${params.departure_date}:${params.return_date ?? ""}:${params.adults}:${params.children}:${params.infants}`}
                // data.options arrives price-sorted from the API regardless
                // of the page's current sort — this is deliberately always
                // the true cheapest fare.
                cheapestFlight={data.options[0]}
                origin={params.origin}
                destination={params.destination}
                checkIn={params.departure_date}
                checkOut={params.return_date ?? addDaysYmd(params.departure_date, 3)}
                adults={params.adults}
                planHref={planHref}
              />
            )}
            <ul ref={listTopRef} className="scroll-mt-28 space-y-3" aria-label="Flight options">
              {pageOptions.map((offer) => (
                <li key={offer.option_id}>
                  <FlightCard offer={offer} adults={params.adults} childCount={params.children} infantCount={params.infants} planHref={planHref} onViewDetails={() => onViewDetails(offer)} />
                </li>
              ))}
            </ul>
            <PaginationBar page={safePage} totalPages={totalPages} totalCount={options.length} onChange={goToPage} />
            <p className="pt-2 text-center text-xs text-muted">
              Fares are indicative and can change until booked. The AI planner uses your route and dates — you&apos;ll
              review the request before it&apos;s sent.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
