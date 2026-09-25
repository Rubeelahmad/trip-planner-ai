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
import { ArrowRight, BedDouble, Plane, Sparkles } from "lucide-react";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { formatPrice } from "@/lib/format";
import { Badge, Card, Skeleton } from "@/components/ui";
import { CtaLink } from "@/components/portal/search/shared";
import { StarRating } from "@/components/portal/search/HotelCard";
import { humanize, plural, formatMinutes, toAmount } from "@/components/portal/search/utils";
import { offerMinutes } from "@/components/portal/search/FlightCard";

export default function TripComboCard({
  cheapestFlight,
  destination,
  checkIn,
  checkOut,
  adults,
  planHref,
}: {
  cheapestFlight: FlightOfferOption;
  destination: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  planHref: string;
}) {
  const [state, setState] = useState<"loading" | "found" | "none">("loading");
  const [hotel, setHotel] = useState<HotelOfferOption | null>(null);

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
      })
      .catch(() => {
        if (!cancelled) setState("none");
      });
    return () => {
      cancelled = true;
    };
  }, [destination, checkIn, checkOut, adults]);

  if (state === "none") return null;

  const flightAmount = toAmount(cheapestFlight.price);
  const hotelAmount = hotel ? toAmount(hotel.price) : null;
  const total = flightAmount !== null && hotelAmount !== null ? flightAmount + hotelAmount : null;
  const currency = cheapestFlight.currency || hotel?.currency || "USD";
  const nights = Math.max(1, Math.round((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 86_400_000));
  const minutes = offerMinutes(cheapestFlight);

  return (
    <Card className="border-brand/25 bg-linear-to-br from-brand/5 to-accent/5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-bold">
          <Sparkles className="h-4 w-4 text-brand" />
          Complete your trip
        </h2>
        {total !== null && (
          <Badge tone="brand">
            <span className="tabular-nums">{formatPrice(total, currency)}</span>&nbsp;combined
          </Badge>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-border bg-surface p-3.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <Plane className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">Cheapest flight</p>
            <p className="truncate text-sm font-semibold">{minutes > 0 ? formatMinutes(minutes) : "Flight found"}</p>
            <p className="text-lg font-bold tabular-nums">{formatPrice(flightAmount, currency)}</p>
          </div>
        </div>

        {state === "loading" ? (
          <div className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3.5">
            <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-32" />
            </div>
          </div>
        ) : hotel ? (
          <div className="flex items-start gap-3 rounded-xl border border-border bg-surface p-3.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
              <BedDouble className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                Cheapest hotel · {plural(nights, "night")}
              </p>
              <p className="truncate text-sm font-semibold">{hotel.name}</p>
              <div className="flex items-center justify-between gap-2">
                <p className="text-lg font-bold tabular-nums">{formatPrice(hotelAmount, currency)}</p>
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
