"use client";

/** UI pieces shared by the flight-review and checkout steps — kept in
 * one place rather than duplicated so the step indicator, policy
 * display and baggage-extras picker stay visually identical across both
 * pages. */
import { useEffect, useState } from "react";
import { Armchair, Briefcase, CalendarDays, Check, ChevronDown, ChevronRight, Luggage, Plane, Route, Users, X, type LucideIcon } from "lucide-react";
import HeroScene from "@/components/portal/HeroScene";
import type { BaggageService, FlightItinerary, FlightOfferOption, FlightSegment } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { Card, Field, Input, Select } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { passengerType, type PassengerForm } from "@/components/portal/search/passengerForm";
import { clockTime, countryFlag, dayShift, formatMinutes, isoDurationMinutes, shortDay, todayYmd, toAmount, tripDate } from "@/components/portal/search/utils";

const STEPS = ["Search", "Results", "Fare options", "Checkout"] as const;

/** Consumer-facing equivalent of Duffel's own "Orders > New order > ..."
 * breadcrumb — a customer path (Search → Results → Fare options →
 * Checkout) rather than Duffel's internal agent-tool breadcrumb
 * language on a traveler-facing page. */
export function CheckoutSteps({ current }: { current: 3 | 4 }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1 text-xs text-muted">
      {STEPS.map((label, i) => (
        <span key={label} className="flex items-center gap-1">
          <span className={i + 1 === current ? "font-semibold text-brand" : i + 1 < current ? "text-foreground/70" : undefined}>
            {label}
          </span>
          {i < STEPS.length - 1 && <ChevronRight className="h-3 w-3 shrink-0" aria-hidden />}
        </span>
      ))}
    </div>
  );
}

/** "1 checked bag, 1 carry-on included" — Duffel gives a type+count per
 * passenger, never a weight, so none is invented here (the Emirates-style
 * "2 x 23 kg" the user pointed at isn't something this API returns). */
function includedBaggageLabel(baggage: FlightSegment["included_baggage"]): string | null {
  if (!baggage || baggage.length === 0) return null;
  const parts = baggage
    .filter((b) => b.quantity > 0)
    .map((b) => {
      const kind = b.type === "carry_on" ? "carry-on" : b.type === "checked" ? "checked bag" : b.type;
      return `${b.quantity} ${kind}${b.quantity > 1 ? "s" : ""}`;
    });
  return parts.length > 0 ? `${parts.join(", ")} included` : null;
}

/** Duffel's own airline logo art when available (segment.carrier_logo_url
 * — SVG, transparent, designed for a light surface), falling back to a
 * generic plane glyph for a carrier Duffel doesn't have art for or a
 * logo URL that 404s. Used everywhere a flight needs a visual badge —
 * never a hardcoded/mock icon regardless of which real airline it is. */
function CarrierBadge({ logoUrl, name, size = "md" }: { logoUrl?: string | null; name: string; size?: "sm" | "md" }) {
  const [failed, setFailed] = useState(false);
  const dims = size === "sm" ? "h-7 w-7" : "h-9 w-9";
  const imgDims = size === "sm" ? "h-5 w-5" : "h-6 w-6";
  const showLogo = logoUrl && !failed;
  return (
    <span className={`flex ${dims} shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand ring-1 ring-brand/15`}>
      {showLogo ? (
        // eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain; next/image would need every airline's host allow-listed
        <img src={logoUrl ?? undefined} alt={name} className={`${imgDims} object-contain`} onError={() => setFailed(true)} />
      ) : (
        <Plane className="h-4 w-4" />
      )}
    </span>
  );
}

function ItinerarySegment({ segment }: { segment: FlightItinerary["segments"][number] }) {
  const baggageLabel = includedBaggageLabel(segment.included_baggage);
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border bg-background p-3.5">
      <CarrierBadge logoUrl={segment.carrier_logo_url} name={segment.carrier_name || segment.carrier} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">
          {segment.carrier_name || segment.carrier} {segment.flight_number}
          {segment.aircraft && <span className="font-normal text-muted"> · {segment.aircraft}</span>}
        </p>
        <div className="mt-1.5 flex flex-col gap-1 text-xs text-muted sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
          <span className="flex items-baseline gap-2">
            <span className="w-11 shrink-0 text-sm font-semibold tabular-nums text-foreground">{clockTime(segment.departure)}</span>
            <span className="min-w-0">
              {countryFlag(segment.from_country) && <span aria-hidden>{countryFlag(segment.from_country)} </span>}
              {segment.from}
              {segment.origin_terminal && ` · Terminal ${segment.origin_terminal}`} · {shortDay(segment.departure)}
            </span>
          </span>
          <span aria-hidden className="hidden sm:inline">→</span>
          <span className="flex items-baseline gap-2">
            <span className="w-11 shrink-0 text-sm font-semibold tabular-nums text-foreground">{clockTime(segment.arrival)}</span>
            <span className="min-w-0">
              {countryFlag(segment.to_country) && <span aria-hidden>{countryFlag(segment.to_country)} </span>}
              {segment.to}
              {segment.destination_terminal && ` · Terminal ${segment.destination_terminal}`} · {shortDay(segment.arrival)}
            </span>
          </span>
        </div>
        {baggageLabel && (
          <p className="mt-1.5 flex items-center gap-1 text-xs text-muted">
            <Luggage className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {baggageLabel}
          </p>
        )}
      </div>
    </div>
  );
}

function ItineraryAccordion({ itin, label, defaultOpen }: { itin: FlightItinerary; label: string; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const first = itin.segments[0];
  const last = itin.segments[itin.segments.length - 1];
  const shift = first && last ? dayShift(first.departure, last.arrival) : 0;
  const stops = itin.segments.length - 1;
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 p-4 text-left transition hover:bg-foreground/2"
      >
        <div className="flex min-w-0 items-center gap-3">
          {first && <CarrierBadge logoUrl={first.carrier_logo_url} name={first.carrier_name || first.carrier} />}
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
            {first && last && (
              <p className="text-sm font-semibold sm:truncate">
                {clockTime(first.departure)} {first.from} <span className="text-muted">→</span> {clockTime(last.arrival)} {last.to}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <div className="text-right text-xs text-muted">
            <p className="font-medium tabular-nums">
              {formatMinutes(isoDurationMinutes(itin.duration))}
              {shift > 0 && ` · +${shift}d`}
            </p>
            <p>{stops === 0 ? "Nonstop" : `${stops} stop${stops > 1 ? "s" : ""}`}</p>
          </div>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </div>
      </button>
      {open && (
        <div className="space-y-2 border-t border-border p-3">
          {itin.segments.map((seg, j) => (
            <ItinerarySegment key={j} segment={seg} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The full per-segment itinerary breakdown — carrier, flight number,
 * aircraft, local departure/arrival times — shown once, up front on the
 * fare-options page (the flight was already picked on the results list;
 * this is "here's exactly what you picked" rather than a separate
 * click-through detail page). Each leg collapses to a one-line summary
 * by default — only the outbound starts open — with a dropdown to the
 * full segment breakdown, so a round trip doesn't take up the whole
 * screen before the traveler even sees fare options. */
export function ItineraryDetail({ flight }: { flight: FlightOfferOption }) {
  const roundTrip = flight.itineraries.length > 1;
  return (
    <div className="space-y-2">
      {flight.itineraries.map((itin, i) => (
        <ItineraryAccordion key={i} itin={itin} label={roundTrip ? (i === 0 ? "Outbound" : "Return") : "Outbound"} defaultOpen={i === 0} />
      ))}
    </div>
  );
}

/** The "Selected flights" summary matching the reference checkout
 * screen's level of detail — every itinerary (outbound and, for a round
 * trip, return), every segment, stops included, not just the headline
 * origin/destination. */
export function SelectedFlightSummary({ fare }: { fare: FlightOfferOption }) {
  return (
    <div className="space-y-3">
      {fare.itineraries.map((itin, i) => (
        <div key={i} className="rounded-xl border border-border bg-background p-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-muted">
            <Plane className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {i === 0 ? "Outbound" : "Return"}
            {itin.segments.length > 1 && <span className="font-normal">· {itin.segments.length - 1} stop{itin.segments.length > 2 ? "s" : ""}</span>}
          </p>
          <div className="mt-2 space-y-2">
            {itin.segments.map((seg, j) => (
              <div key={j} className="text-xs">
                <p className="font-medium text-foreground">
                  {seg.from} {clockTime(seg.departure)} → {seg.to} {clockTime(seg.arrival)}
                </p>
                <p className="mt-0.5 text-muted">
                  {seg.carrier_name || seg.carrier} {seg.flight_number}
                  {seg.aircraft ? ` · ${seg.aircraft}` : ""}
                </p>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function PolicyCard({ title, allowed, fee, currency, fmtPrice }: {
  title: string; allowed: boolean; fee: string | null; currency: string | null; fmtPrice: (a: number, c: string) => string;
}) {
  const amount = toAmount(fee);
  return (
    <div className="flex-1 rounded-xl border border-border bg-background p-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold">
        {allowed ? <Check className="h-3.5 w-3.5 shrink-0 text-success" /> : <X className="h-3.5 w-3.5 shrink-0 text-muted" />}
        {title}
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        {allowed
          ? amount !== null && amount > 0
            ? `Allowed — a ${fmtPrice(amount, currency || "USD")} penalty applies.`
            : "Allowed, no penalty quoted."
          : "Not allowed on this fare."}
      </p>
    </div>
  );
}

/** "Add extras" — real checked/carry-on baggage this specific offer
 * supports (Duffel's return_available_services), fetched on demand.
 * Seat selection is deliberately absent: Duffel doesn't expose it the
 * same way, and this app doesn't fabricate options a provider can't
 * actually fulfill. */
export function ExtrasSection({ offerId, quantities, onChange, fmtPrice, onServicesLoaded, passengerLabels, segmentLabels }: {
  offerId: string;
  quantities: Record<string, number>;
  onChange: (serviceId: string, quantity: number) => void;
  fmtPrice: (a: number, c: string) => string;
  onServicesLoaded?: (services: BaggageService[]) => void;
  /** Duffel passenger id -> "Passenger 1 · Jane Doe" */
  passengerLabels?: Record<string, string>;
  /** Duffel segment id -> "DXB → EWR" */
  segmentLabels?: Record<string, string>;
}) {
  const isMock = offerId.startsWith("mock-");
  const [services, setServices] = useState<BaggageService[] | null>(() => (isMock ? [] : null));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (isMock) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await publicApi.flightOfferExtras(offerId);
        if (cancelled) return;
        setServices(res.baggage_services);
        onServicesLoaded?.(res.baggage_services);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerId, isMock]);

  if (failed) return null; // non-fatal — booking still works with no extras
  if (services !== null && services.length === 0) return null;

  return (
    <Card>
      <h2 className="text-sm font-semibold">Add extras</h2>
      <p className="mt-1 text-[11px] text-muted">Optional — extra baggage for this flight, priced per bag.</p>
      <div className="mt-3 space-y-2">
        {services === null ? (
          <p className="text-xs text-muted">Loading extras…</p>
        ) : (
          services.map((s) => {
            const qty = quantities[s.id] ?? 0;
            const amount = toAmount(s.price);
            return (
              <div key={s.id} className="flex items-center justify-between rounded-xl border border-border bg-background p-3">
                <div className="flex items-center gap-2 text-xs">
                  {s.baggage_type === "carry_on" ? <Briefcase className="h-4 w-4 shrink-0 text-muted" aria-hidden /> : <Luggage className="h-4 w-4 shrink-0 text-muted" aria-hidden />}
                  <div>
                    <p className="font-medium capitalize">{(s.baggage_type || "extra").replace("_", " ")} bag</p>
                    {(() => {
                      const who = s.passenger_ids.map((id) => passengerLabels?.[id]).filter(Boolean).join(", ");
                      const where = s.segment_ids.map((id) => segmentLabels?.[id]).filter(Boolean).join(", ");
                      const context = [who, where].filter(Boolean).join(" · ");
                      return context ? <p className="text-muted">{context}</p> : null;
                    })()}
                    <p className="text-muted">{amount === null ? "" : fmtPrice(amount, s.currency)} each</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onChange(s.id, Math.max(0, qty - 1))}
                    disabled={qty === 0}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-sm disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="w-4 text-center text-sm tabular-nums">{qty}</span>
                  <button
                    type="button"
                    onClick={() => onChange(s.id, Math.min(s.maximum_quantity, qty + 1))}
                    disabled={qty >= s.maximum_quantity}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-sm disabled:opacity-40"
                  >
                    +
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Card>
  );
}

/** Contact + per-passenger details — the one shared form behind both the
 * fare-options sidebar's "Edit travelers" panel and checkout's always-
 * visible version, so there's exactly one implementation of this (fairly
 * long) form rather than two copies that could drift. Fully controlled —
 * the caller owns the state and is responsible for persisting it (see
 * detailStorage.ts's stashTravelerDraft), so typing here is reflected
 * and saved immediately, not held in a separate draft that needs an
 * explicit "save". */
export function TravelerDetailsForm({
  email, onEmailChange, phone, onPhoneChange, passengers, onPassengerChange, passportRequired, params,
}: {
  email: string;
  onEmailChange: (value: string) => void;
  phone: string;
  onPhoneChange: (value: string) => void;
  passengers: PassengerForm[];
  onPassengerChange: (index: number, key: keyof PassengerForm, value: string) => void;
  passportRequired: boolean;
  params: { adults: number; children: number };
}) {
  const today = todayYmd();
  return (
    <div className="space-y-4">
      <Card>
        <h2 className="text-sm font-semibold">Contact details</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label="Email" htmlFor="traveler-email">
            <Input id="traveler-email" type="email" value={email} onChange={(e) => onEmailChange(e.target.value)} />
          </Field>
          <Field label="Phone" htmlFor="traveler-phone">
            <PhoneInput id="traveler-phone" value={phone} onChange={onPhoneChange} />
          </Field>
        </div>
      </Card>

      {passengers.map((p, i) => (
        <Card key={i}>
          <h2 className="text-sm font-semibold">
            Passenger {i + 1} <span className="font-normal text-muted">({passengerType(i, params)})</span>
          </h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-4">
            <Field label="Title" htmlFor={`p${i}-title`}>
              <Select id={`p${i}-title`} value={p.title} onChange={(e) => onPassengerChange(i, "title", e.target.value)}>
                <option value="mr">Mr</option>
                <option value="mrs">Mrs</option>
                <option value="ms">Ms</option>
                <option value="dr">Dr</option>
              </Select>
            </Field>
            <Field label="Gender" htmlFor={`p${i}-gender`}>
              <Select id={`p${i}-gender`} value={p.gender} onChange={(e) => onPassengerChange(i, "gender", e.target.value)}>
                <option value="m">Male</option>
                <option value="f">Female</option>
              </Select>
            </Field>
            <Field label="Given name" htmlFor={`p${i}-given`} className="sm:col-span-2">
              <Input id={`p${i}-given`} value={p.given_name} onChange={(e) => onPassengerChange(i, "given_name", e.target.value)} />
            </Field>
            <Field label="Family name" htmlFor={`p${i}-family`} className="sm:col-span-2">
              <Input id={`p${i}-family`} value={p.family_name} onChange={(e) => onPassengerChange(i, "family_name", e.target.value)} />
            </Field>
            <Field label="Date of birth" htmlFor={`p${i}-dob`} className="sm:col-span-2">
              <Input
                id={`p${i}-dob`} type="date" max={today} value={p.born_on}
                onChange={(e) => onPassengerChange(i, "born_on", e.target.value)}
                className="scheme-light dark:scheme-dark"
              />
            </Field>
          </div>

          {passportRequired && (
            <div className="mt-4 border-t border-border pt-4">
              <p className="mb-3 text-xs font-semibold text-warning">Passport required for this route</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Passport number" htmlFor={`p${i}-passport`}>
                  <Input id={`p${i}-passport`} value={p.passport_number} onChange={(e) => onPassengerChange(i, "passport_number", e.target.value)} />
                </Field>
                <Field label="Expiry date" htmlFor={`p${i}-passport-exp`}>
                  <Input
                    id={`p${i}-passport-exp`} type="date" min={today} value={p.passport_expiry}
                    onChange={(e) => onPassengerChange(i, "passport_expiry", e.target.value)}
                    className="scheme-light dark:scheme-dark"
                  />
                </Field>
                <Field label="Issuing country (2-letter)" htmlFor={`p${i}-passport-country`}>
                  <Input
                    id={`p${i}-passport-country`} maxLength={2} placeholder="e.g. US" value={p.passport_country}
                    onChange={(e) => onPassengerChange(i, "passport_country", e.target.value.toUpperCase())}
                  />
                </Field>
              </div>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

/** The scenic route header shared by the fare-options and checkout steps:
 * the route in large serif type, with chips for trip type, dates,
 * travellers and cabin class (plus any `extra` chips), so the traveller
 * can always see exactly what they're booking. */
export function TripBanner({
  origin, destination, roundTrip, departureDate, returnDate, travelers, cabin, extra = [],
}: {
  origin: string;
  destination: string;
  roundTrip: boolean;
  departureDate: string;
  returnDate?: string | null;
  travelers: string;
  cabin: string;
  extra?: { icon: LucideIcon; label: string }[];
}) {
  const chips: { icon: LucideIcon; label: string }[] = [
    { icon: Route, label: roundTrip ? "Round trip" : "One way" },
    {
      icon: CalendarDays,
      label: roundTrip && returnDate ? `${tripDate(departureDate)} – ${tripDate(returnDate)}` : tripDate(departureDate),
    },
    { icon: Users, label: travelers },
    { icon: Armchair, label: cabin },
    ...extra,
  ];
  return (
    <div className="relative isolate overflow-hidden rounded-3xl bg-[#0f0824] px-5 py-6 text-white sm:px-8 sm:py-9">
      <HeroScene scene="flight" shade="left" />
      <h1 className="font-display flex min-w-0 items-center gap-2.5 text-3xl font-normal tracking-tight sm:gap-3 sm:text-4xl">
        <Plane className="h-6 w-6 shrink-0 text-[#ff9cc8]" aria-hidden />
        {origin} → {destination}
      </h1>
      <ul className="mt-4 flex flex-wrap gap-1.5 text-[11px] font-semibold sm:gap-2 sm:text-xs">
        {chips.map((chip) => (
          <li key={chip.label} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 backdrop-blur sm:px-3 sm:py-1.5">
            <chip.icon className="h-3.5 w-3.5 text-[#ffd9a0]" aria-hidden />
            {chip.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
