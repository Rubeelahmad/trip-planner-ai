"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import { BedDouble, CalendarCheck, CalendarDays, MapPin, SearchX, Users } from "lucide-react";
import { publicApi, type HotelSearchResult } from "@/lib/b2bApi";
import type { HotelOfferOption } from "@/lib/api";
import { useMutation } from "@/lib/useApi";
import { useTenant } from "@/components/portal/TenantProvider";
import { Button, Card, EmptyState, ErrorNotice, Tabs } from "@/components/ui";
import HotelCard, { HotelCardSkeleton, hotelRating } from "@/components/portal/search/HotelCard";
import {
  BOX_CONTROL,
  FilterBar,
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
import { hotelDetailsPath, stashSelectedHotel } from "@/components/portal/search/detailStorage";
import DatePicker from "@/components/portal/search/DatePicker";

// --- model ---------------------------------------------------------------------------------

interface HotelForm {
  city: string;
  checkIn: string;
  checkOut: string;
  guests: number;
}

interface HotelParams {
  city: string;
  check_in: string;
  check_out: string;
  adults: number;
}

interface LastSearch {
  params: HotelParams;
  data: HotelSearchResult;
}

type FieldKey = keyof HotelForm;
type HotelErrors = Partial<Record<FieldKey, string>>;
type SortKey = "price" | "rating";

const STORAGE_PREFIX = "ptt_hotel_search";

const FIELD_IDS: Record<FieldKey, string> = {
  city: "hotel-city",
  checkIn: "hotel-check-in",
  checkOut: "hotel-check-out",
  guests: "hotel-guests",
};
const FIELD_ORDER: FieldKey[] = ["city", "checkIn", "checkOut", "guests"];

function defaultForm(today: string): HotelForm {
  return { city: "", checkIn: addDaysYmd(today, 14), checkOut: addDaysYmd(today, 18), guests: 2 };
}

function restore(storageKey: string, today: string): { form: HotelForm; last: LastSearch | null } {
  const defaults = defaultForm(today);
  const stored = readSession<{ form?: Partial<HotelForm>; last?: LastSearch | null }>(storageKey);
  const f = stored?.form;
  if (!f || typeof f !== "object") return { form: defaults, last: null };

  const checkIn =
    typeof f.checkIn === "string" && isValidYmd(f.checkIn) && f.checkIn >= today ? f.checkIn : defaults.checkIn;
  let checkOut = typeof f.checkOut === "string" && isValidYmd(f.checkOut) ? f.checkOut : "";
  if (!checkOut || checkOut <= checkIn) checkOut = addDaysYmd(checkIn, 4);
  const form: HotelForm = {
    city: typeof f.city === "string" ? f.city.slice(0, 80) : "",
    checkIn,
    checkOut,
    guests: typeof f.guests === "number" && Number.isInteger(f.guests) && f.guests >= 1 && f.guests <= 9 ? f.guests : 2,
  };

  const last = stored?.last;
  const lastOk =
    !!last &&
    typeof last.params?.check_in === "string" &&
    last.params.check_in >= today &&
    Array.isArray(last.data?.options);
  return { form, last: lastOk ? last : null };
}

/** A "Top searches" card (Popular Searches page) deep-links here as
 * `/hotels?city=...&check_in=...&check_out=...` — same idea as restore()
 * but from the URL instead of this tab's own last search. */
function formFromSearchParams(sp: URLSearchParams, today: string): HotelForm | null {
  const city = sp.get("city")?.trim();
  const checkIn = sp.get("check_in") ?? undefined;
  if (!city || !checkIn || !isValidYmd(checkIn) || checkIn < today) return null;

  const checkOutRaw = sp.get("check_out") ?? undefined;
  const checkOut = checkOutRaw && isValidYmd(checkOutRaw) && checkOutRaw > checkIn ? checkOutRaw : addDaysYmd(checkIn, 4);
  const guestsRaw = Number(sp.get("adults"));
  const guests = sp.get("adults") !== null && Number.isInteger(guestsRaw) && guestsRaw >= 1 && guestsRaw <= 9 ? guestsRaw : 2;
  return { city: city.slice(0, 80), checkIn, checkOut, guests };
}

/** Mirrors the query validation of GET /api/public/hotels/search. */
function validate(form: HotelForm, today: string): HotelErrors {
  const errors: HotelErrors = {};
  const city = form.city.trim();
  if (!city) errors.city = "Where would you like to stay?";
  else if (city.length < 2) errors.city = "Enter at least 2 characters.";
  else if (city.length > 80) errors.city = "Keep it under 80 characters.";

  if (!form.checkIn) errors.checkIn = "Pick a check-in date.";
  else if (!isValidYmd(form.checkIn)) errors.checkIn = "Enter a valid date.";
  else if (form.checkIn < today) errors.checkIn = "Check-in can't be in the past.";

  if (!form.checkOut) errors.checkOut = "Pick a check-out date.";
  else if (!isValidYmd(form.checkOut)) errors.checkOut = "Enter a valid date.";
  else if (isValidYmd(form.checkIn) && form.checkOut <= form.checkIn) errors.checkOut = "Check-out must be after check-in.";

  if (!Number.isInteger(form.guests) || form.guests < 1 || form.guests > 9) errors.guests = "Choose 1 to 9 guests.";
  return errors;
}

function sortHotels(options: HotelOfferOption[], sort: SortKey): HotelOfferOption[] {
  const price = (h: HotelOfferOption) => toAmount(h.price) ?? Number.POSITIVE_INFINITY;
  const list = [...options];
  if (sort === "rating") {
    list.sort((a, b) => (hotelRating(b.rating) ?? -1) - (hotelRating(a.rating) ?? -1) || price(a) - price(b));
  } else {
    list.sort((a, b) => price(a) - price(b));
  }
  return list;
}

const RATING_CHIPS = [
  { key: "3", label: "3+ stars" },
  { key: "4", label: "4+ stars" },
  { key: "5", label: "5 stars" },
];

function filterHotels(options: HotelOfferOption[], ratingFilters: Set<string>, maxPrice: string): HotelOfferOption[] {
  const max = maxPrice.trim() ? Number(maxPrice) : null;
  const minRating = ratingFilters.size > 0 ? Math.max(...Array.from(ratingFilters).map(Number)) : null;
  return options.filter((h) => {
    if (minRating !== null && (hotelRating(h.rating) ?? 0) < minRating) return false;
    if (max !== null && Number.isFinite(max)) {
      const price = toAmount(h.price);
      if (price !== null && price > max) return false;
    }
    return true;
  });
}

function hotelPrompt(p: HotelParams, hotelName: string): string {
  return `Plan a trip to ${p.city} from ${tripDate(p.check_in)} to ${tripDate(p.check_out)} for ${adultsPhrase(
    p.adults
  )}, staying at ${hotelName}`;
}

// --- view ------------------------------------------------------------------------------------

export default function HotelsView() {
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
  const [form, setForm] = useState<HotelForm>(boot.form);
  const [errors, setErrors] = useState<HotelErrors>({});
  const [last, setLast] = useState<LastSearch | null>(boot.last);
  const [pending, setPending] = useState<HotelParams | null>(null);
  const [sort, setSort] = useState<SortKey>("price");
  const [ratingFilters, setRatingFilters] = useState<Set<string>>(new Set());
  const [maxPrice, setMaxPrice] = useState("");
  const search = useMutation(publicApi.searchHotels);
  const resultsRef = useRef<HTMLElement>(null);

  const nights =
    isValidYmd(form.checkIn) && isValidYmd(form.checkOut) ? daysBetween(form.checkIn, form.checkOut) : 0;

  function clearErrors(...keys: FieldKey[]) {
    if (keys.some((k) => errors[k])) {
      setErrors((prev) => {
        const next = { ...prev };
        for (const k of keys) delete next[k];
        return next;
      });
    }
  }

  function setField<K extends FieldKey>(key: K, value: HotelForm[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    clearErrors(key);
  }

  function changeCheckIn(value: string) {
    setForm((f) => {
      const next = { ...f, checkIn: value };
      // Keep the length of stay when the new check-in overtakes check-out.
      if (isValidYmd(value) && isValidYmd(f.checkOut) && f.checkOut <= value) {
        const span = isValidYmd(f.checkIn) ? Math.max(daysBetween(f.checkIn, f.checkOut), 1) : 1;
        next.checkOut = addDaysYmd(value, span);
      }
      return next;
    });
    clearErrors("checkIn", "checkOut");
  }

  function revealResults() {
    requestAnimationFrame(() => {
      const el = resultsRef.current;
      if (el && el.getBoundingClientRect().top > window.innerHeight * 0.75) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }

  async function runSearch(params: HotelParams, snapshot: HotelForm) {
    setPending(params);
    setSort("price");
    setRatingFilters(new Set());
    setMaxPrice("");
    revealResults();
    const data = await search.run(params);
    if (!data) return;
    const next = { params, data };
    setLast(next);
    writeSession(storageKey, { form: snapshot, last: next });
  }

  // A deep link from the Popular Searches page's "Top searches" cards
  // (see formFromSearchParams) runs its search once, immediately.
  useEffect(() => {
    if (!boot.autoSearch) return;
    // Deferred a tick so runSearch's own setState calls aren't made
    // synchronously from inside the effect body (react-hooks/set-state-in-effect).
    const timer = setTimeout(
      () =>
        void runSearch(
          { city: boot.form.city, check_in: boot.form.checkIn, check_out: boot.form.checkOut, adults: boot.form.guests },
          boot.form
        ),
      0
    );
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const snapshot: HotelForm = { ...form, city: form.city.trim() };
    setForm(snapshot);
    void runSearch(
      { city: snapshot.city, check_in: snapshot.checkIn, check_out: snapshot.checkOut, adults: snapshot.guests },
      snapshot
    );
  }

  const agencyName = tenant.agency?.name;
  const minCheckOut = isValidYmd(form.checkIn) ? addDaysYmd(form.checkIn, 1) : addDaysYmd(today, 1);

  return (
    <div className="flex-1">
      <SearchHero
        scene="city"
        icon={BedDouble}
        eyebrow="Hotels"
        title="Find a place to stay"
        subtitle={
          agencyName
            ? `Compare hotels for your dates, then let ${agencyName}'s AI planner build the rest of the trip around your stay.`
            : "Compare hotels for your dates, then let our AI trip planner build the rest of the trip around your stay."
        }
      >
        <SearchCard>
          <form onSubmit={handleSubmit} noValidate aria-label="Search hotels">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,4fr)_minmax(0,4fr)_minmax(0,1.7fr)_auto]">
              <SearchField
                id={FIELD_IDS.city}
                label="Destination"
                icon={MapPin}
                error={errors.city}
                className="sm:col-span-2 lg:col-span-1"
              >
                <input
                  {...fieldA11y(FIELD_IDS.city, errors.city)}
                  className={BOX_CONTROL}
                  value={form.city}
                  onChange={(e) => setField("city", e.target.value)}
                  placeholder="City, e.g. Paris"
                  autoComplete="off"
                  maxLength={80}
                />
              </SearchField>

              <div className="grid grid-cols-2 gap-2 sm:col-span-2 lg:col-span-1">
                <SearchField id={FIELD_IDS.checkIn} label="Check-in" icon={CalendarDays} error={errors.checkIn}>
                  <DatePicker
                    {...fieldA11y(FIELD_IDS.checkIn, errors.checkIn)}
                    value={form.checkIn}
                    min={today}
                    rangeFrom={form.checkIn}
                    rangeTo={form.checkOut}
                    onChange={changeCheckIn}
                  />
                </SearchField>
                <SearchField
                  id={FIELD_IDS.checkOut}
                  label="Check-out"
                  icon={CalendarCheck}
                  error={errors.checkOut}
                  hint={nights > 0 ? <span className="hidden tabular-nums sm:inline">{plural(nights, "night")}</span> : undefined}
                >
                  <DatePicker
                    {...fieldA11y(FIELD_IDS.checkOut, errors.checkOut)}
                    value={form.checkOut}
                    min={minCheckOut}
                    rangeFrom={form.checkIn}
                    rangeTo={form.checkOut}
                    onChange={(v) => setField("checkOut", v)}
                  />
                </SearchField>
              </div>

              {nights > 0 && <p className="px-1 text-xs font-medium text-muted tabular-nums sm:hidden">{plural(nights, "night")}</p>}

              <SearchField id={FIELD_IDS.guests} label="Guests" icon={Users} error={errors.guests}>
                <select
                  {...fieldA11y(FIELD_IDS.guests, errors.guests)}
                  className={clsx(BOX_CONTROL, "cursor-pointer")}
                  value={form.guests}
                  onChange={(e) => setField("guests", Number(e.target.value))}
                >
                  {countOptions(9, "guest")}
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
        aria-label="Hotel results"
        className="mx-auto w-full max-w-6xl scroll-mt-32 px-4 py-8 sm:px-6 sm:py-10"
      >
        {search.busy ? (
          <div className="space-y-4">
            <ResultsHeader
              title="Searching hotels…"
              summary={pending ? `${pending.city} · ${tripDate(pending.check_in)} – ${tripDate(pending.check_out)}` : undefined}
            />
            <span className="sr-only">Searching for hotels, please wait.</span>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <HotelCardSkeleton key={i} />
              ))}
            </div>
          </div>
        ) : search.error ? (
          <ErrorNotice message={search.error} onRetry={pending ? () => void runSearch(pending, form) : undefined} />
        ) : last ? (
          <HotelResults
            last={last}
            sort={sort}
            onSort={setSort}
            ratingFilters={ratingFilters}
            onToggleRating={(key) =>
              setRatingFilters((prev) => {
                const next = new Set(prev);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })
            }
            maxPrice={maxPrice}
            onMaxPrice={setMaxPrice}
            onClearFilters={() => {
              setRatingFilters(new Set());
              setMaxPrice("");
            }}
            planHref={(name) => tenant.href(plannerPath(hotelPrompt(last.params, name)))}
            onChangeSearch={() => document.getElementById(FIELD_IDS.city)?.focus()}
            onViewDetails={(hotel) => {
              stashSelectedHotel(tenant.agencyKey, {
                params: last.params, hotel, allHotels: last.data.options,
                nights: last.data.nights || daysBetween(last.params.check_in, last.params.check_out),
              });
              router.push(tenant.href(hotelDetailsPath(last.params, hotel.hotel_id)));
            }}
          />
        ) : (
          <PlanWithAiCard
            href={tenant.href("/")}
            title="Planning more than a hotel?"
            description={`Tell ${
              agencyName ? `${agencyName}'s` : "our"
            } AI planner where and when you're going — it drafts a day-by-day itinerary, checking flights, hotels and the weather along the way.`}
            cta="Plan with AI"
          />
        )}
      </section>
    </div>
  );
}

function HotelResults({
  last,
  sort,
  onSort,
  ratingFilters,
  onToggleRating,
  maxPrice,
  onMaxPrice,
  onClearFilters,
  planHref,
  onChangeSearch,
  onViewDetails,
}: {
  last: LastSearch;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  ratingFilters: Set<string>;
  onToggleRating: (key: string) => void;
  maxPrice: string;
  onMaxPrice: (value: string) => void;
  onClearFilters: () => void;
  planHref: (hotelName: string) => string;
  onChangeSearch: () => void;
  onViewDetails: (hotel: HotelOfferOption) => void;
}) {
  const { params, data } = last;
  const nights = data.nights || daysBetween(params.check_in, params.check_out);
  const filtered = filterHotels(data.options, ratingFilters, maxPrice);
  const options = sortHotels(filtered, sort);
  const stay = `${tripDate(params.check_in)} – ${tripDate(params.check_out)} · ${plural(nights, "night")} · ${plural(
    params.adults,
    "guest"
  )}`;
  const note = data.sample ? (
    <SampleNote>Showing sample hotels — live rates appear once the hotel data provider is connected.</SampleNote>
  ) : null;

  if (data.options.length === 0) {
    return (
      <div className="space-y-4">
        <ResultsHeader title={`Hotels in ${params.city}`} summary={stay} />
        {note}
        <Card>
          <EmptyState
            icon={SearchX}
            title="No hotels found"
            description={data.error ?? "Try different dates or a nearby city."}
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

  const filterBar = (
    <FilterBar
      chips={RATING_CHIPS}
      active={ratingFilters}
      onToggle={onToggleRating}
      maxPrice={maxPrice}
      onMaxPrice={onMaxPrice}
      onClear={onClearFilters}
    />
  );

  if (options.length === 0) {
    return (
      <div className="space-y-4">
        <ResultsHeader title={`Hotels in ${params.city}`} summary={stay} />
        {note}
        {filterBar}
        <Card>
          <EmptyState
            icon={SearchX}
            title="No hotels match your filters"
            description="Try a higher max price or fewer star-rating filters."
            action={
              <Button variant="secondary" onClick={onClearFilters}>
                Clear filters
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
        title={`Hotels in ${params.city}`}
        summary={
          <span className="tabular-nums">
            {plural(options.length, "hotel")} · {stay}
          </span>
        }
        controls={
          <Tabs<SortKey>
            value={sort}
            onChange={onSort}
            options={[
              { value: "price", label: "Price" },
              { value: "rating", label: "Top rated" },
            ]}
          />
        }
      />
      {note}
      {filterBar}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Hotel options">
        {options.map((hotel) => (
          <li key={hotel.option_id}>
            <HotelCard hotel={hotel} nights={nights} planHref={planHref(hotel.name)} onViewDetails={() => onViewDetails(hotel)} />
          </li>
        ))}
      </ul>
      <p className="pt-2 text-center text-xs text-muted">
        Rates are indicative and can change until booked. Per-night figures are the total divided by the number of nights.
      </p>
    </div>
  );
}
