"use client";

import { useState } from "react";
import clsx from "clsx";
import { Plane } from "lucide-react";
import type { FlightItinerary, FlightOfferOption } from "@/lib/api";
import { Badge, Button, Skeleton } from "@/components/ui";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { CtaLink } from "@/components/portal/search/shared";
import {
  travelersPhrase,
  clockTime,
  countryFlag,
  dayShift,
  formatMinutes,
  isoDurationMinutes,
  plural,
  shortDay,
  toAmount,
} from "@/components/portal/search/utils";

/** Total minutes in the air + on the ground across every itinerary. */
export function offerMinutes(offer: FlightOfferOption): number {
  return offer.itineraries.reduce((sum, itin) => sum + isoDurationMinutes(itin.duration), 0);
}

/** The real airline logo (Duffel's own artwork, see flights.py's
 * carrier_logo_url) when one's available, falling back to the original
 * text-code badge — for a carrier Duffel has no logo art for, or if the
 * image fails to load (a broken/blocked URL shouldn't leave a blank gap). */
export function CarrierMark({ code, logoUrl, name, small = false }: { code: string; logoUrl?: string | null; name?: string; small?: boolean }) {
  const [failed, setFailed] = useState(false);
  const box = small ? "h-8 w-8 rounded-lg" : "h-10 w-10 rounded-xl";
  if (logoUrl && !failed) {
    return (
      <span
        className={clsx("flex shrink-0 items-center justify-center bg-background ring-1 ring-border", box)}
        title={name || `Airline ${code}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain; next/image would need every airline's host allow-listed */}
        <img src={logoUrl} alt={name || code} className={small ? "h-5 w-5 object-contain" : "h-7 w-7 object-contain"} onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span
      className={clsx("flex shrink-0 items-center justify-center bg-brand/10 font-mono text-xs font-bold tracking-wide text-brand ring-1 ring-brand/15", box)}
      title={name || `Airline ${code}`}
      aria-hidden
    >
      {code.slice(0, 3) || <Plane className="h-4 w-4" />}
    </span>
  );
}

function stopsLabel(itin: FlightItinerary): { text: string; nonstop: boolean } {
  const stops = Math.max(0, itin.segments.length - 1);
  if (!stops) return { text: "Nonstop", nonstop: true };
  const via = itin.segments
    .slice(0, -1)
    .map((s) => s.to)
    .join(", ");
  return { text: `${plural(stops, "stop")} via ${via}`, nonstop: false };
}

function ItineraryRow({ itin, label, badges }: { itin: FlightItinerary; label: string; badges?: string[] }) {
  const first = itin.segments[0];
  const last = itin.segments[itin.segments.length - 1];
  if (!first || !last) return null;
  const shift = dayShift(first.departure, last.arrival);
  const stops = stopsLabel(itin);
  const flightNumbers = itin.segments.map((s) => `${s.carrier} ${s.flight_number}`).join(" · ");

  return (
    <div className="flex gap-3 sm:gap-4">
      <span className="hidden sm:block">
        <CarrierMark code={first.carrier} logoUrl={first.carrier_logo_url} name={first.carrier_name} />
      </span>
      <div className="min-w-0 flex-1">
        {/* Phones: airline, direction and flight number on one header line, so the times below use the card's full width. */}
        <div className="flex items-center gap-2 sm:hidden">
          <CarrierMark small code={first.carrier} logoUrl={first.carrier_logo_url} name={first.carrier_name} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-xs font-semibold">{first.carrier_name || first.carrier}</p>
            <p className="truncate text-[11px] text-muted">
              <span className="font-semibold uppercase tracking-wide">{label}</span> · {flightNumbers}
            </p>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 sm:mt-0">
          <p className="hidden text-[11px] font-semibold uppercase tracking-wide text-muted sm:block">{label}</p>
          {badges && badges.length > 0 && (
            <span className="flex flex-wrap items-center gap-1.5">
              {badges.map((b) => (
                <Badge key={b} tone={LABEL_TONE[b] ?? "brand"} dot>
                  {b}
                </Badge>
              ))}
            </span>
          )}
        </div>

        <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 sm:mt-1.5 sm:gap-4">
          <div>
            <p className="text-lg font-bold leading-tight tabular-nums sm:text-xl">{clockTime(first.departure)}</p>
            <p className="text-xs font-semibold text-foreground/80">
              {countryFlag(first.from_country) && <span aria-hidden>{countryFlag(first.from_country)} </span>}
              {first.from}
            </p>
            <p className="text-[11px] text-muted">{shortDay(first.departure)}</p>
          </div>

          <div className="min-w-0 text-center">
            <p className="text-[11px] font-medium text-muted tabular-nums">
              {formatMinutes(isoDurationMinutes(itin.duration))}
            </p>
            <div className="relative my-1.5 flex items-center" aria-hidden>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-muted/60" />
              <span className="relative h-px flex-1 bg-border">
                {itin.segments.slice(0, -1).map((s, i, arr) => (
                  <span
                    key={`${s.to}-${i}`}
                    className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-warning"
                    style={{ left: `${((i + 1) / (arr.length + 1)) * 100}%` }}
                  />
                ))}
              </span>
              <Plane className="h-3.5 w-3.5 shrink-0 text-brand" />
            </div>
            <p className={clsx("truncate text-[11px] font-semibold", stops.nonstop ? "text-success" : "text-warning")}>
              {stops.text}
            </p>
          </div>

          <div className="text-right">
            <p className="text-lg font-bold leading-tight tabular-nums sm:text-xl">
              {clockTime(last.arrival)}
              {shift > 0 && (
                <sup className="ml-0.5 text-[10px] font-semibold text-accent" title={`Arrives ${plural(shift, "day")} later`}>
                  +{shift}
                </sup>
              )}
            </p>
            <p className="text-xs font-semibold text-foreground/80">
              {countryFlag(last.to_country) && <span aria-hidden>{countryFlag(last.to_country)} </span>}
              {last.to}
            </p>
            <p className="text-[11px] text-muted">{shortDay(last.arrival)}</p>
          </div>
        </div>

        <p className="mt-2 hidden truncate text-[11px] text-muted sm:block">
          <span className="sr-only">Flight numbers: </span>
          {flightNumbers}
        </p>
      </div>
    </div>
  );
}

const LABEL_TONE: Record<string, "success" | "info" | "brand"> = {
  Cheapest: "success",
  Fastest: "info",
};

export default function FlightCard({
  offer,
  adults,
  childCount = 0,
  infantCount = 0,
  planHref,
  onViewDetails,
}: {
  offer: FlightOfferOption;
  adults: number;
  childCount?: number;
  infantCount?: number;
  planHref: string;
  onViewDetails: () => void;
}) {
  const fmtPrice = useFormatPrice();
  // The customer-facing total (what checkout will charge), so the list never shows a lower number than the next step.
  const customerAmount = toAmount(offer.customer_price);
  const amount = customerAmount ?? toAmount(offer.price);
  const priceCurrency = customerAmount !== null ? offer.customer_currency || offer.currency : offer.currency;
  const roundTrip = offer.itineraries.length > 1;
  return (
    <article className="rounded-2xl border border-border bg-surface p-4 shadow-sm transition hover:border-brand/40 hover:shadow-md sm:p-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-stretch">
        <div className="min-w-0 flex-1 space-y-5">
          {offer.itineraries.map((itin, i) => (
            <ItineraryRow
              key={i}
              itin={itin}
              label={roundTrip ? (i === 0 ? "Outbound" : "Return") : "Outbound"}
              badges={i === 0 ? offer.labels : undefined}
            />
          ))}
        </div>

        <div className="flex flex-col gap-2.5 border-t border-border pt-3 md:w-56 md:justify-center md:border-l md:border-t-0 md:pl-5 md:pt-0">
          <div className="flex items-baseline justify-between gap-3 md:block md:text-right">
            <p className="text-2xl font-bold tracking-tight tabular-nums">
              {amount === null ? "Price on request" : fmtPrice(amount, priceCurrency)}
            </p>
            <p className="text-right text-xs text-muted md:text-right">
              total · {travelersPhrase(adults, childCount, infantCount)}
              {roundTrip ? " · round trip" : ""}
            </p>
          </div>
          {/* Two equal-width buttons: side by side from tablet-portrait up to the card's right column, stacked on phones and in the column. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-1">
            <Button onClick={onViewDetails} className="w-full">
              View details &amp; book
            </Button>
            <CtaLink href={planHref} variant="soft" className="w-full">
              Plan this trip with AI
            </CtaLink>
          </div>
        </div>
      </div>
    </article>
  );
}

export function FlightCardSkeleton() {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4 sm:p-5" aria-hidden>
      <div className="flex flex-col gap-4 md:flex-row">
        <div className="flex-1 space-y-5">
          <Skeleton className="h-4 w-20 rounded-full" />
          {[0, 1].map((i) => (
            <div key={i} className="flex gap-4">
              <Skeleton className="h-10 w-10 rounded-xl" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-32" />
                <div className="flex items-center gap-4">
                  <Skeleton className="h-6 w-14" />
                  <Skeleton className="h-px flex-1" />
                  <Skeleton className="h-6 w-14" />
                </div>
                <Skeleton className="h-3 w-24" />
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border pt-4 md:w-56 md:flex-col md:items-end md:justify-center md:border-l md:border-t-0 md:pl-5 md:pt-0">
          <div className="space-y-2 md:flex md:flex-col md:items-end">
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-10 w-44 rounded-xl" />
        </div>
      </div>
    </div>
  );
}
