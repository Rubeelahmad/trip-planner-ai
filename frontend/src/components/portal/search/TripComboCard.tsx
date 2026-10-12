"use client";

/**
 * "Complete your trip" — shown alongside flight results: the cheapest
 * flight already found, paired side by side with the cheapest hotel for
 * the same destination and dates, plus one combined price and a single
 * "Plan this trip with AI" hand-off for both. Fetches hotels on its own
 * (hotel search is free by default, same as the Hotels tab) rather than
 * re-running the flight search, so it never double-bills the flight side.
 */
import { useEffect, useState } from "react";
import { ArrowRight, BedDouble, ChevronDown, Sparkles } from "lucide-react";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { Badge, Card, Skeleton } from "@/components/ui";
import { CtaLink } from "@/components/portal/search/shared";
import { StarRating } from "@/components/portal/search/HotelCard";
import { humanize, plural, formatMinutes, toAmount } from "@/components/portal/search/utils";
import { CarrierMark, offerMinutes } from "@/components/portal/search/FlightCard";

/** The hotel's own photo (from Duffel Stays, or the enriched mock fallback —
 * see hotels.py) when one's available, falling back to a plain icon badge —
 * same graceful-degrade pattern as FlightCard's airline logos. */
function HotelThumb({ photoUrl, name }: { photoUrl?: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (photoUrl && !failed) {
    return (
      <span className="h-10 w-10 shrink-0 overflow-hidden rounded-xl ring-1 ring-border">
        {/* eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain; next/image would need every provider's host allow-listed */}
        <img src={photoUrl} alt={name} className="h-full w-full object-cover" onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
      <BedDouble className="h-4.5 w-4.5" />
    </span>
  );
}

export default function TripComboCard({
  cheapestFlight,
  origin,
  destination,
  checkIn,
  checkOut,
  adults,
  planHref,
}: {
  cheapestFlight: FlightOfferOption;
  origin: string;
  destination: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  planHref: string;
}) {
  const fmtPrice = useFormatPrice();
  const [state, setState] = useState<"loading" | "found" | "none">("loading");
  const [hotel, setHotel] = useState<HotelOfferOption | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // No need to reset `state` here: FlightsView keys this component by
    // destination/dates/adults, so a new trip always starts as a fresh
    // mount with the "loading" initial state already.
    publicApi
      .searchHotels({ city: destination, check_in: checkIn, check_out: checkOut, adults })
      .then((res) => {
        if (cancelled) return;
        const cheapest = [...res.options].sort((a, b) => (toAmount(a.price) ?? Infinity) - (toAmount(b.price) ?? Infinity))[0];
        setHotel(cheapest ?? null);
        setState(cheapest ? "found" : "none");
        // The one genuine "a real traveler saw a bundle opportunity"
        // signal behind the Popular Searches page's "Popular trips" row
        // — fire-and-forget, never awaited, never blocks this card.
        if (cheapest) void publicApi.tripComboViewed(origin, destination);
      })
      .catch(() => {
        if (!cancelled) setState("none");
      });
    return () => {
      cancelled = true;
    };
  }, [origin, destination, checkIn, checkOut, adults]);

  if (state === "none") return null;

  const flightAmount = toAmount(cheapestFlight.price);
  const hotelAmount = hotel ? toAmount(hotel.price) : null;
  const total = flightAmount !== null && hotelAmount !== null ? flightAmount + hotelAmount : null;
  const currency = cheapestFlight.currency || hotel?.currency || "USD";
  const nights = Math.max(1, Math.round((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 86_400_000));
  const minutes = offerMinutes(cheapestFlight);
  const firstSeg = cheapestFlight.itineraries[0]?.segments[0];

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="group flex w-full items-center justify-between gap-3 rounded-2xl border border-brand/25 bg-linear-to-br from-brand/10 to-accent/10 p-4 text-left shadow-sm transition hover:border-brand/40 hover:shadow-md sm:p-5"
      >
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground shadow-md shadow-brand/25">
            <Sparkles className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold">Bundle this flight with a hotel</span>
            <span className="block truncate text-xs text-muted">
              {state === "loading"
                ? "Finding the cheapest nearby stay…"
                : total !== null
                  ? `Combined from ${fmtPrice(total, currency)} · ${plural(nights, "night")}`
                  : "See a combined price for your trip"}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-semibold text-brand shadow-sm transition group-hover:bg-brand group-hover:text-brand-foreground">
          View bundle
          <ChevronDown className="h-3.5 w-3.5" />
        </span>
      </button>
    );
  }

  return (
    <Card className="border-brand/25 bg-linear-to-br from-brand/5 to-accent/5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-bold">
          <Sparkles className="h-4 w-4 text-brand" />
          Complete your trip
        </h2>
        <div className="flex items-center gap-2">
          {total !== null && (
            <Badge tone="brand">
              <span className="tabular-nums">{fmtPrice(total, currency)}</span>&nbsp;combined
            </Badge>
          )}
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="text-xs font-semibold text-muted hover:text-brand"
          >
            Hide
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-border bg-surface p-3.5">
          <CarrierMark code={firstSeg?.carrier ?? ""} logoUrl={firstSeg?.carrier_logo_url} name={firstSeg?.carrier_name} />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">Cheapest flight</p>
            <p className="truncate text-sm font-semibold">{minutes > 0 ? formatMinutes(minutes) : "Flight found"}</p>
            <p className="text-lg font-bold tabular-nums">{fmtPrice(flightAmount, currency)}</p>
          </div>
        </div>

        {state === "loading" ? (
          <div className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3.5">
            <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-32" />
            </div>
          </div>
        ) : hotel ? (
          <div className="flex items-start gap-3 rounded-xl border border-border bg-surface p-3.5">
            <HotelThumb photoUrl={hotel.photo_url} name={hotel.name} />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                Cheapest hotel · {plural(nights, "night")}
              </p>
              <p className="truncate text-sm font-semibold">{hotel.name}</p>
              <div className="flex items-center justify-between gap-2">
                <p className="text-lg font-bold tabular-nums">{fmtPrice(hotelAmount, currency)}</p>
                <StarRating rating={hotel.rating} />
              </div>
              {humanize(hotel.room_type) && <p className="text-[11px] text-muted">{humanize(hotel.room_type)} room</p>}
            </div>
          </div>
        ) : null}
      </div>

      <CtaLink href={planHref} icon={ArrowRight} className="mt-4 w-full">
        Plan this whole trip with AI
      </CtaLink>
    </Card>
  );
}
