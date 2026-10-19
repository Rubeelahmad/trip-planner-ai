"use client";

import { FormEvent, useState } from "react";
import clsx from "clsx";
import {
  ArrowLeftRight,
  ArrowUpDown,
  CalendarCheck,
  CalendarDays,
  PlaneLanding,
  PlaneTakeoff,
  Users,
} from "lucide-react";
import type { PassengerMix } from "@/components/portal/search/PassengersCabinPicker";
import PassengersCabinPicker from "@/components/portal/search/PassengersCabinPicker";
import AirportAutocomplete from "@/components/portal/search/AirportAutocomplete";
import DatePicker from "@/components/portal/search/DatePicker";
import {
  BOX_CONTROL,
  SearchField,
  SearchSubmit,
  fieldA11y,
} from "@/components/portal/search/shared";
import {
  addDaysYmd,
  isValidYmd,
  daysBetween,
  todayYmd,
} from "@/components/portal/search/utils";

export interface FlightForm {
  origin: string;
  destination: string;
  departure: string;
  ret: string;
  oneWay: boolean;
  adults: number;
  children: number;
  infants: number;
  cabinClass: PassengerMix["cabinClass"];
  /** Most connections allowed per direction (0 = nonstop only). Sent to Duffel as max_connections. */
  maxStops: 0 | 1 | 2;
}

export interface FlightParams {
  origin: string;
  destination: string;
  departure_date: string;
  return_date?: string;
  adults: number;
  children: number;
  infants: number;
  cabin_class: string;
  max_stops?: number;
}

type FieldKey = "origin" | "destination" | "departure" | "ret" | "adults";
type FlightErrors = Partial<Record<FieldKey, string>>;

const FIELD_IDS: Record<FieldKey, string> = {
  origin: "flight-origin",
  destination: "flight-destination",
  departure: "flight-depart",
  ret: "flight-return",
  adults: "flight-adults",
};
const FIELD_ORDER: FieldKey[] = ["origin", "destination", "departure", "ret", "adults"];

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

export function paramsFromForm(f: FlightForm): FlightParams {
  return {
    origin: f.origin.trim(),
    destination: f.destination.trim(),
    departure_date: f.departure,
    adults: f.adults,
    children: f.children,
    infants: f.infants,
    cabin_class: f.cabinClass,
    max_stops: f.maxStops,
    ...(f.oneWay ? {} : { return_date: f.ret }),
  };
}

function TripTypeSwitch({ oneWay, onChange }: { oneWay: boolean; onChange: (oneWay: boolean) => void }) {
  const options = [
    { value: false, label: "Round trip" },
    { value: true, label: "One way" },
  ];
  return (
    <div role="group" aria-label="Trip type" className="inline-flex">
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

const STOP_OPTIONS: { value: 0 | 1 | 2; label: string }[] = [
  { value: 0, label: "Nonstop" },
  { value: 1, label: "Up to 1 stop" },
  { value: 2, label: "Up to 2 stops" },
];

function StopsSwitch({ value, onChange }: { value: 0 | 1 | 2; onChange: (v: 0 | 1 | 2) => void }) {
  return (
    <div role="group" aria-label="Maximum stops" className="inline-flex">
      {STOP_OPTIONS.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={clsx(
              "rounded-full px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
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

interface FlightSearchFormProps {
  form: FlightForm;
  onFormChange: (form: FlightForm) => void;
  onSubmit: (params: FlightParams, snapshot: FlightForm) => void | Promise<void>;
  busy?: boolean;
  showCancel?: boolean;
  onCancel?: () => void;
  /** Two-row layout (route on top, dates / travelers / search below) — the default everywhere. Pass false for a single row. */
  compact?: boolean;
}

export function FlightSearchForm({
  form,
  onFormChange,
  onSubmit,
  busy = false,
  showCancel = false,
  onCancel,
  compact = true,
}: FlightSearchFormProps) {
  const today = todayYmd();
  const [errors, setErrors] = useState<FlightErrors>({});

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
    onFormChange({ ...form, [key]: value });
    if (key !== "oneWay") clearErrors(key as FieldKey);
    else clearErrors("ret");
  }

  function changeDeparture(value: string) {
    const next = { ...form, departure: value };
    // Keep the trip length when the new departure overtakes the return.
    if (isValidYmd(value) && isValidYmd(form.ret) && form.ret < value) {
      const span = isValidYmd(form.departure) ? Math.max(daysBetween(form.departure, form.ret), 1) : 7;
      next.ret = addDaysYmd(value, span);
    }
    onFormChange(next);
    clearErrors("departure", "ret");
  }

  function swap() {
    onFormChange({ ...form, origin: form.destination, destination: form.origin });
    clearErrors("origin", "destination");
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const errs = validate(form, today);
    setErrors(errs);
    const firstInvalid = FIELD_ORDER.find((k) => errs[k]);
    if (firstInvalid) {
      document.getElementById(FIELD_IDS[firstInvalid])?.focus();
      return;
    }
    const snapshot: FlightForm = { ...form, origin: form.origin.trim(), destination: form.destination.trim() };
    onFormChange(snapshot);
    void onSubmit(paramsFromForm(snapshot), snapshot);
  }

  return (
    <>
      <form onSubmit={handleSubmit} noValidate aria-label="Search flights">
        <div className="mb-3 flex px-1">
          <div className="inline-flex max-w-full flex-wrap items-center gap-y-1 rounded-3xl bg-foreground/5 p-1 sm:rounded-full">
            <TripTypeSwitch oneWay={form.oneWay} onChange={(v) => setField("oneWay", v)} />
            <span aria-hidden className="mx-1.5 hidden h-5 w-px bg-border sm:block" />
            <StopsSwitch value={form.maxStops} onChange={(v) => setField("maxStops", v)} />
          </div>
        </div>

        <div
          className={clsx(
            "grid gap-2 sm:grid-cols-2",
            compact
              ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.15fr)_auto]"
              : "lg:grid-cols-[minmax(0,5fr)_minmax(0,4.2fr)_minmax(0,2fr)_auto]"
          )}
        >
          <div className={clsx("grid gap-2 sm:col-span-2 sm:grid-cols-2", compact ? "lg:col-span-4" : "lg:col-span-1")}>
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

          <div className={clsx("grid grid-cols-2 gap-2 sm:col-span-2", compact ? "lg:col-span-2" : "lg:col-span-1")}>
            <SearchField id={FIELD_IDS.departure} label="Depart" icon={CalendarDays} error={errors.departure}>
              <DatePicker
                {...fieldA11y(FIELD_IDS.departure, errors.departure)}
                value={form.departure}
                min={today}
                rangeFrom={form.oneWay ? undefined : form.departure}
                rangeTo={form.oneWay ? undefined : form.ret}
                onChange={changeDeparture}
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
                <DatePicker
                  {...fieldA11y(FIELD_IDS.ret, errors.ret)}
                  value={form.ret}
                  min={form.departure && isValidYmd(form.departure) ? form.departure : today}
                  rangeFrom={form.departure}
                  rangeTo={form.ret}
                  onChange={(v) => setField("ret", v)}
                />
              )}
            </SearchField>
          </div>

          <SearchField id={FIELD_IDS.adults} label="Travelers" icon={Users} error={errors.adults}>
            <PassengersCabinPicker
              id={FIELD_IDS.adults}
              value={{ adults: form.adults, children: form.children, infants: form.infants, cabinClass: form.cabinClass }}
              onChange={(mix) => {
                onFormChange({ ...form, adults: mix.adults, children: mix.children, infants: mix.infants, cabinClass: mix.cabinClass });
                clearErrors("adults");
              }}
            />
          </SearchField>

          <SearchSubmit busy={busy} />
        </div>
      </form>
      {showCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="mt-2 text-xs font-medium text-muted hover:text-brand"
        >
          Cancel
        </button>
      )}
    </>
  );
}
