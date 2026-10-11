"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpDown,
  CalendarCheck,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plane,
  PlaneLanding,
  PlaneTakeoff,
  SearchX,
  Users,
} from "lucide-react";
import { publicApi, type FlightSearchResult } from "@/lib/b2bApi";
import type { FlightOfferOption } from "@/lib/api";
import { useMutation } from "@/lib/useApi";
import { useTenant } from "@/components/portal/TenantProvider";
import { Button, Card, EmptyState, ErrorNotice } from "@/components/ui";
import FlightCard, { FlightCardSkeleton, offerMinutes } from "@/components/portal/search/FlightCard";
import TripComboCard from "@/components/portal/search/TripComboCard";
import AirportAutocomplete from "@/components/portal/search/AirportAutocomplete";
import {
  BOX_CONTROL,
  PlanWithAiCard,
  ResultsHeader,
  SampleNote,
  SearchCard,
  SearchField,
  SearchHero,
  SearchSubmit,
  fieldA11y,
} from "@/components/portal/search/shared";
import PassengersCabinPicker, { type PassengerMix } from "@/components/portal/search/PassengersCabinPicker";
import {
  addDaysYmd,
  adultsPhrase,
  daysBetween,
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
import { stashSelectedFlight } from "@/components/portal/search/detailStorage";
import TimeRangeSlider from "@/components/portal/search/TimeRangeSlider";
import FlightSearchHistoryPanel from "@/components/portal/search/FlightSearchHistoryPanel";
import {
  addFlightSearchHistoryEntry,
  clearFlightSearchHistory,
  getFlightSearchHistory,
  type FlightSearchHistoryEntry,
} from "@/lib/flightSearchHistory";

// --- model ---------------------------------------------------------------------------------

interface FlightForm {
  origin: string;
  destination: string;
  departure: string;
  ret: string;
  oneWay: boolean;
  adults: number;
  children: number;
  infants: number;
  cabinClass: PassengerMix["cabinClass"];
}

interface FlightParams {
  origin: string;
  destination: string;
  departure_date: string;
  return_date?: string;
  adults: number;
  children: number;
  infants: number;
  cabin_class: string;
}

interface LastSearch {
  params: FlightParams;
  data: FlightSearchResult;
}

type FieldKey = "origin" | "destination" | "departure" | "ret" | "adults";
type FlightErrors = Partial<Record<FieldKey, string>>;
type SortKey = "cheapest" | "priciest" | "shortest" | "longest";
type StopsMax = "any" | "0" | "1" | "2";
const DAY_MINUTES: [number, number] = [0, 23 * 60 + 59];
const PAGE_SIZE = 10;

const STORAGE_PREFIX = "ptt_flight_search";

const FIELD_IDS: Record<FieldKey, string> = {
  origin: "flight-origin",
  destination: "flight-destination",
  departure: "flight-depart",
  ret: "flight-return",
  adults: "flight-adults",
};
const FIELD_ORDER: FieldKey[] = ["origin", "destination", "departure", "ret", "adults"];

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
  return { origin: origin.slice(0, 80), destination: destination.slice(0, 80), departure, ret, oneWay, adults, children, infants, cabinClass };
}

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return raw !== null && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function paramsFromForm(f: FlightForm): FlightParams {
  return {
    origin: f.origin,
    destination: f.destination,
    departure_date: f.departure,
    adults: f.adults,
    children: f.children,
    infants: f.infants,
    cabin_class: f.cabinClass,
    ...(f.oneWay ? {} : { return_date: f.ret }),
  };
}

/** Mirrors the query validation of GET /api/public/flights/search. */
function validate(form: FlightForm, today: string): FlightErrors {
  const errors: FlightErrors = {};
  const origin = form.origin.trim();
  const destination = form.destination.trim();

  if (!origin) errors.origin = "Where are you flying from?";
  else if (origin.length < 2) errors.origin = "Enter at least 2 characters (a city or airport code).";
  else if (origin.length > 80) errors.origin = "Keep it under 80 characters.";

  if (!destination) errors.destination = "Where are you flying to?";
  else if (destination.length < 2) errors.destination = "Enter at least 2 characters (a city or airport code).";
  else if (destination.length > 80) errors.destination = "Keep it under 80 characters.";
  else if (origin && origin.toLowerCase() === destination.toLowerCase())
    errors.destination = "Pick a destination different from where you're leaving.";

  if (!form.departure) errors.departure = "Pick a departure date.";
  else if (!isValidYmd(form.departure)) errors.departure = "Enter a valid date.";
  else if (form.departure < today) errors.departure = "Departure can't be in the past.";

  if (!form.oneWay) {
    if (!form.ret) errors.ret = "Pick a return date, or switch to one way.";
    else if (!isValidYmd(form.ret)) errors.ret = "Enter a valid date.";
    else if (isValidYmd(form.departure) && form.ret < form.departure) errors.ret = "Return must be on or after departure.";
  }

  const totalTravelers = form.adults + form.children + form.infants;
  if (!Number.isInteger(form.adults) || form.adults < 1 || form.adults > 9) errors.adults = "Choose 1 to 9 adults.";
  else if (form.infants > form.adults) errors.adults = "Each infant must travel with an adult.";
  else if (totalTravelers > 9) errors.adults = "A maximum of 9 travelers can be searched at once.";
  return errors;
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
  const extras = [p.children > 0 ? plural(p.children, "child", "children") : "", p.infants > 0 ? plural(p.infants, "infant") : ""]
    .filter(Boolean)
    .join(" and ");
  const who = `for ${adultsPhrase(p.adults)}${extras ? ` and ${extras}` : ""}`;
  return p.return_date
    ? `Plan a trip from ${p.origin} to ${p.destination} from ${tripDate(p.departure_date)} to ${tripDate(p.return_date)} ${who}`
    : `Plan a trip from ${p.origin} to ${p.destination} departing ${tripDate(p.departure_date)} ${who}`;
}

// --- small controls ----------------------------------------------------------------------------

function TripTypeSwitch({ oneWay, onChange }: { oneWay: boolean; onChange: (oneWay: boolean) => void }) {
  const options = [
    { value: false, label: "Round trip" },
    { value: true, label: "One way" },
  ];
  return (
    <div role="group" aria-label="Trip type" className="inline-flex rounded-full bg-foreground/5 p-1">
      {options.map((opt) => {
        const active = opt.value === oneWay;
        return (
          <button
            key={opt.label}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={clsx(
              "rounded-full px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
              active ? "bg-surface text-foreground shadow-sm" : "text-muted hover:text-foreground"
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function SwapButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Swap origin and destination"
      title="Swap origin and destination"
      className="absolute bottom-0 right-4 z-10 flex h-9 w-9 translate-y-[calc(50%+5px)] items-center justify-center rounded-full border border-border bg-surface text-brand shadow-sm transition hover:border-brand hover:bg-brand hover:text-brand-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 sm:bottom-auto sm:right-0 sm:top-1/2 sm:translate-x-[calc(50%+5px)] sm:-translate-y-1/2"
    >
      <ArrowUpDown className="h-4 w-4 sm:hidden" />
      <ArrowLeftRight className="hidden h-4 w-4 sm:block" />
    </button>
  );
}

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
  const today = boot.today;
  const [form, setForm] = useState<FlightForm>(boot.form);
  const [errors, setErrors] = useState<FlightErrors>({});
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

  function clearErrors(...keys: FieldKey[]) {
    if (keys.some((k) => errors[k])) {
      setErrors((prev) => {
        const next = { ...prev };
        for (const k of keys) delete next[k];
        return next;
      });
    }
  }

  function setField<K extends keyof FlightForm>(key: K, value: FlightForm[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    if (key !== "oneWay") clearErrors(key as FieldKey);
    else clearErrors("ret");
  }

  function changeDeparture(value: string) {
    setForm((f) => {
      const next = { ...f, departure: value };
      // Keep the trip length when the new departure overtakes the return.
      if (isValidYmd(value) && isValidYmd(f.ret) && f.ret < value) {
        const span = isValidYmd(f.departure) ? Math.max(daysBetween(f.departure, f.ret), 1) : 7;
        next.ret = addDaysYmd(value, span);
      }
      return next;
    });
    clearErrors("departure", "ret");
  }

  function swap() {
    setForm((f) => ({ ...f, origin: f.destination, destination: f.origin }));
    clearErrors("origin", "destination");
  }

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
    // History entries predate the children/infants/cabin class fields —
    // re-running one always starts from a plain adults-only, economy mix,
    // which the traveler can still adjust before searching.
    const snapshot: FlightForm = {
      origin: entry.origin,
      destination: entry.destination,
      departure: entry.departure,
      ret: entry.ret,
      oneWay: entry.oneWay,
      adults: entry.adults,
      children: 0,
      infants: 0,
      cabinClass: "economy",
    };
    setForm(snapshot);
    setErrors({});
    void runSearch(paramsFromForm(snapshot), snapshot);
  }

  function clearHistory() {
    clearFlightSearchHistory(tenant.agencyKey);
    setHistory([]);
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (search.busy) return;
    const errs = validate(form, todayYmd());
    setErrors(errs);
    const firstInvalid = FIELD_ORDER.find((k) => errs[k]);
    if (firstInvalid) {
      document.getElementById(FIELD_IDS[firstInvalid])?.focus();
      return;
    }
    const snapshot: FlightForm = { ...form, origin: form.origin.trim(), destination: form.destination.trim() };
    setForm(snapshot);
    void runSearch(paramsFromForm(snapshot), snapshot);
  }

  const agencyName = tenant.agency?.name;

  const searchForm = (
    <form onSubmit={handleSubmit} noValidate aria-label="Search flights">
      <div className="mb-3 flex items-center px-1">
        <TripTypeSwitch oneWay={form.oneWay} onChange={(v) => setField("oneWay", v)} />
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,1.7fr)_auto]">
        <div className="grid gap-2 sm:col-span-2 sm:grid-cols-2 lg:col-span-1">
          <SearchField
            id={FIELD_IDS.origin}
            label="From"
            icon={PlaneTakeoff}
            error={errors.origin}
            boxClassName="sm:pr-7"
            adornment={<SwapButton onClick={swap} />}
          >
            <AirportAutocomplete
              id={FIELD_IDS.origin}
              value={form.origin}
              onChange={(v) => setField("origin", v)}
              error={errors.origin}
              placeholder="City or airport, e.g. London"
            />
          </SearchField>
          <SearchField
            id={FIELD_IDS.destination}
            label="To"
            icon={PlaneLanding}
            error={errors.destination}
            boxClassName="sm:pl-7"
          >
            <AirportAutocomplete
              id={FIELD_IDS.destination}
              value={form.destination}
              onChange={(v) => setField("destination", v)}
              error={errors.destination}
              placeholder="City or airport, e.g. JFK"
            />
          </SearchField>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:col-span-2 lg:col-span-1">
          <SearchField id={FIELD_IDS.departure} label="Depart" icon={CalendarDays} error={errors.departure}>
            <input
              {...fieldA11y(FIELD_IDS.departure, errors.departure)}
              type="date"
              className={BOX_CONTROL}
              value={form.departure}
              min={today}
              onChange={(e) => changeDeparture(e.target.value)}
            />
          </SearchField>
          <SearchField id={FIELD_IDS.ret} label="Return" icon={CalendarCheck} error={errors.ret}>
            {form.oneWay ? (
              <button
                type="button"
                id={FIELD_IDS.ret}
                onClick={() => setField("oneWay", false)}
                className={clsx(BOX_CONTROL, "cursor-pointer text-left font-medium text-muted hover:text-brand")}
              >
                + Add return
              </button>
            ) : (
              <input
                {...fieldA11y(FIELD_IDS.ret, errors.ret)}
                type="date"
                className={BOX_CONTROL}
                value={form.ret}
                min={form.departure && isValidYmd(form.departure) ? form.departure : today}
                onChange={(e) => setField("ret", e.target.value)}
              />
            )}
          </SearchField>
        </div>

        <SearchField id={FIELD_IDS.adults} label="Travelers" icon={Users} error={errors.adults}>
          <PassengersCabinPicker
            id={FIELD_IDS.adults}
            value={{ adults: form.adults, children: form.children, infants: form.infants, cabinClass: form.cabinClass }}
            onChange={(mix) => {
              setForm((f) => ({ ...f, adults: mix.adults, children: mix.children, infants: mix.infants, cabinClass: mix.cabinClass }));
              clearErrors("adults");
            }}
          />
        </SearchField>

        <SearchSubmit busy={search.busy} />
      </div>
    </form>
  );

  return (
    <div className="flex-1">
      {!last ? (
        <SearchHero
          icon={Plane}
          eyebrow="Flights"
          title="Find your flight"
          subtitle={
            agencyName
              ? `Compare fares for your next trip, then let ${agencyName}'s AI planner build a day-by-day itinerary around the flight you like.`
              : "Compare fares on any route, then turn the flight you like into a day-by-day itinerary with our AI trip planner."
          }
        >
          <SearchCard>{searchForm}</SearchCard>
          <FlightSearchHistoryPanel entries={history} onSelect={applyHistoryEntry} onClearAll={clearHistory} />
        </SearchHero>
      ) : (
        <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
          {editOpen ? (
            <SearchCard>
              {searchForm}
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="mt-2 text-xs font-medium text-muted hover:text-brand"
              >
                Cancel
              </button>
            </SearchCard>
          ) : (
            <button
              type="button"
              onClick={() => setEditOpen(true)}
              className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-left shadow-sm transition hover:border-brand/40 hover:shadow-md"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">
                  {last.params.origin} <ArrowRight className="inline h-3.5 w-3.5 text-brand" /> {last.params.destination}
                </p>
                <p className="text-xs text-muted">
                  {last.params.return_date
                    ? `${tripDate(last.params.departure_date)} – ${tripDate(last.params.return_date)}`
                    : `${tripDate(last.params.departure_date)} · one way`}{" "}
                  · {adultsPhrase(last.params.adults)}
                </p>
              </div>
              <span className="pointer-events-none inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-semibold">
                Edit search
              </span>
            </button>
          )}
          <FlightSearchHistoryPanel entries={history} onSelect={applyHistoryEntry} onClearAll={clearHistory} />
        </div>
      )}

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
            onChangeSearch={() => document.getElementById(FIELD_IDS.origin)?.focus()}
            onViewDetails={(flight) => {
              stashSelectedFlight(tenant.agencyKey, { params: last.params, flight, allFlights: last.data.options });
              router.push(tenant.href("/flights/details"));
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
  return (
    <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
      <Card className="space-y-5">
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
  const resetKey = `${params.origin}|${params.destination}|${params.departure_date}|${params.return_date ?? ""}|${params.adults}|${sort}|${JSON.stringify(filters)}`;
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
    <span className="inline-flex max-w-full items-center gap-2">
      <span className="truncate">{params.origin}</span>
      <ArrowRight className="h-4 w-4 shrink-0 text-brand" aria-hidden />
      <span className="sr-only">to</span>
      <span className="truncate">{params.destination}</span>
    </span>
  );

  if (data.options.length === 0) {
    return (
      <div className="space-y-4">
        <ResultsHeader title={title} summary={`${dates} · ${adultsPhrase(params.adults)}`} />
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
    <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
      <FlightFiltersSidebar options={data.options} sort={sort} onSort={onSort} filters={filters} onFilters={onFilters} />

      <div className="space-y-4">
        <ResultsHeader
          title={title}
          summary={
            <span className="tabular-nums">
              {plural(options.length, "flight")} · {dates} · {adultsPhrase(params.adults)}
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
            <TripComboCard
              key={`${params.destination}:${params.departure_date}:${params.return_date ?? ""}:${params.adults}`}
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
            <ul ref={listTopRef} className="scroll-mt-28 space-y-3" aria-label="Flight options">
              {pageOptions.map((offer) => (
                <li key={offer.option_id}>
                  <FlightCard offer={offer} adults={params.adults} planHref={planHref} onViewDetails={() => onViewDetails(offer)} />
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
