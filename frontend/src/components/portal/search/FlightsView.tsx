"use client";

import { useRef, useState, type FormEvent } from "react";
import clsx from "clsx";
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpDown,
  CalendarCheck,
  CalendarDays,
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
import { Button, Card, EmptyState, ErrorNotice, Tabs } from "@/components/ui";
import FlightCard, { FlightCardSkeleton, offerMinutes } from "@/components/portal/search/FlightCard";
import TripComboCard from "@/components/portal/search/TripComboCard";
import {
  BOX_CONTROL,
  PlanWithAiCard,
  ResultsHeader,
  SampleNote,
  SearchCard,
  SearchField,
  SearchHero,
  SearchSubmit,
  countOptions,
  fieldA11y,
} from "@/components/portal/search/shared";
import {
  addDaysYmd,
  adultsPhrase,
  daysBetween,
  isValidYmd,
  plannerPath,
  plural,
  readSession,
  toAmount,
  todayYmd,
  tripDate,
  writeSession,
} from "@/components/portal/search/utils";

// --- model ---------------------------------------------------------------------------------

interface FlightForm {
  origin: string;
  destination: string;
  departure: string;
  ret: string;
  oneWay: boolean;
  adults: number;
}

interface FlightParams {
  origin: string;
  destination: string;
  departure_date: string;
  return_date?: string;
  adults: number;
}

interface LastSearch {
  params: FlightParams;
  data: FlightSearchResult;
}

type FieldKey = "origin" | "destination" | "departure" | "ret" | "adults";
type FlightErrors = Partial<Record<FieldKey, string>>;
type SortKey = "cheapest" | "fastest";

const STORAGE_PREFIX = "ptt_flight_search";

const FIELD_IDS: Record<FieldKey, string> = {
  origin: "flight-origin",
  destination: "flight-destination",
  departure: "flight-depart",
  ret: "flight-return",
  adults: "flight-adults",
};
const FIELD_ORDER: FieldKey[] = ["origin", "destination", "departure", "ret", "adults"];

function defaultForm(today: string): FlightForm {
  return {
    origin: "",
    destination: "",
    departure: addDaysYmd(today, 14),
    ret: addDaysYmd(today, 21),
    oneWay: false,
    adults: 1,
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
  const form: FlightForm = {
    origin: typeof f.origin === "string" ? f.origin.slice(0, 80) : "",
    destination: typeof f.destination === "string" ? f.destination.slice(0, 80) : "",
    departure,
    ret,
    oneWay: f.oneWay === true,
    adults: typeof f.adults === "number" && Number.isInteger(f.adults) && f.adults >= 1 && f.adults <= 9 ? f.adults : 1,
  };

  const last = stored?.last;
  const lastOk =
    !!last &&
    typeof last.params?.departure_date === "string" &&
    last.params.departure_date >= today &&
    Array.isArray(last.data?.options);
  return { form, last: lastOk ? last : null };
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

  if (!Number.isInteger(form.adults) || form.adults < 1 || form.adults > 9) errors.adults = "Choose 1 to 9 adults.";
  return errors;
}

function sortFlights(options: FlightOfferOption[], sort: SortKey): FlightOfferOption[] {
  const price = (o: FlightOfferOption) => toAmount(o.price) ?? Number.POSITIVE_INFINITY;
  const minutes = (o: FlightOfferOption) => offerMinutes(o) || Number.POSITIVE_INFINITY;
  const list = [...options];
  if (sort === "fastest") list.sort((a, b) => minutes(a) - minutes(b) || price(a) - price(b));
  else list.sort((a, b) => price(a) - price(b));
  return list;
}

function flightPrompt(p: FlightParams): string {
  const who = `for ${adultsPhrase(p.adults)}`;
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
  const storageKey = `${STORAGE_PREFIX}:${tenant.agencyKey ?? "direct"}`;
  const [boot] = useState(() => {
    const today = todayYmd();
    return { today, ...restore(storageKey, today) };
  });
  const today = boot.today;
  const [form, setForm] = useState<FlightForm>(boot.form);
  const [errors, setErrors] = useState<FlightErrors>({});
  const [last, setLast] = useState<LastSearch | null>(boot.last);
  const [pending, setPending] = useState<FlightParams | null>(null);
  const [sort, setSort] = useState<SortKey>("cheapest");
  const search = useMutation(publicApi.searchFlights);
  const resultsRef = useRef<HTMLElement>(null);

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
    revealResults();
    const data = await search.run(params);
    if (!data) return;
    const next = { params, data };
    setLast(next);
    writeSession(storageKey, { form: snapshot, last: next });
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
    void runSearch(
      {
        origin: snapshot.origin,
        destination: snapshot.destination,
        departure_date: snapshot.departure,
        adults: snapshot.adults,
        ...(snapshot.oneWay ? {} : { return_date: snapshot.ret }),
      },
      snapshot
    );
  }

  const agencyName = tenant.agency?.name;

  return (
    <div className="flex-1">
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
        <SearchCard>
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
                  <input
                    {...fieldA11y(FIELD_IDS.origin, errors.origin)}
                    className={BOX_CONTROL}
                    value={form.origin}
                    onChange={(e) => setField("origin", e.target.value)}
                    placeholder="City or airport, e.g. London"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={80}
                  />
                </SearchField>
                <SearchField
                  id={FIELD_IDS.destination}
                  label="To"
                  icon={PlaneLanding}
                  error={errors.destination}
                  boxClassName="sm:pl-7"
                >
                  <input
                    {...fieldA11y(FIELD_IDS.destination, errors.destination)}
                    className={BOX_CONTROL}
                    value={form.destination}
                    onChange={(e) => setField("destination", e.target.value)}
                    placeholder="City or airport, e.g. JFK"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={80}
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

              <SearchField id={FIELD_IDS.adults} label="Adults" icon={Users} error={errors.adults}>
                <select
                  {...fieldA11y(FIELD_IDS.adults, errors.adults)}
                  className={clsx(BOX_CONTROL, "cursor-pointer")}
                  value={form.adults}
                  onChange={(e) => setField("adults", Number(e.target.value))}
                >
                  {countOptions(9, "adult")}
                </select>
              </SearchField>

              <SearchSubmit busy={search.busy} />
            </div>
          </form>
        </SearchCard>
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
            planHref={tenant.href(plannerPath(flightPrompt(last.params)))}
            onChangeSearch={() => document.getElementById(FIELD_IDS.origin)?.focus()}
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

function FlightResults({
  last,
  sort,
  onSort,
  planHref,
  onChangeSearch,
}: {
  last: LastSearch;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  planHref: string;
  onChangeSearch: () => void;
}) {
  const { params, data } = last;
  const options = sortFlights(data.options, sort);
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

  if (options.length === 0) {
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
    <div className="space-y-4">
      <ResultsHeader
        title={title}
        summary={
          <span className="tabular-nums">
            {plural(options.length, "flight")} · {dates} · {adultsPhrase(params.adults)}
          </span>
        }
        controls={
          <Tabs<SortKey>
            value={sort}
            onChange={onSort}
            options={[
              { value: "cheapest", label: "Cheapest" },
              { value: "fastest", label: "Fastest" },
            ]}
          />
        }
      />
      {data.sample && (
        <SampleNote>Showing sample fares — live airline prices appear once the flight data provider is connected.</SampleNote>
      )}
      <TripComboCard
        key={`${params.destination}:${params.departure_date}:${params.return_date ?? ""}:${params.adults}`}
        // data.options arrives price-sorted from the API regardless of the
        // page's current cheapest/fastest toggle — this is deliberately
        // always the true cheapest fare.
        cheapestFlight={data.options[0]}
        destination={params.destination}
        checkIn={params.departure_date}
        checkOut={params.return_date ?? addDaysYmd(params.departure_date, 3)}
        adults={params.adults}
        planHref={planHref}
      />
      <ul className="space-y-3" aria-label="Flight options">
        {options.map((offer) => (
          <li key={offer.option_id}>
            <FlightCard offer={offer} adults={params.adults} planHref={planHref} />
          </li>
        ))}
      </ul>
      <p className="pt-2 text-center text-xs text-muted">
        Fares are indicative and can change until booked. The AI planner uses your route and dates — you&apos;ll review
        the request before it&apos;s sent.
      </p>
    </div>
  );
}
