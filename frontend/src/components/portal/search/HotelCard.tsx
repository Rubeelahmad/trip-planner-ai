"use client";

import { BedDouble, MapPin, Star } from "lucide-react";
import clsx from "clsx";
import type { HotelOfferOption } from "@/lib/api";
import { Button, Skeleton } from "@/components/ui";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { CtaLink } from "@/components/portal/search/shared";
import { HotelCover } from "@/components/portal/search/HotelMedia";
import { humanize, plural, toAmount, tripDate } from "@/components/portal/search/utils";

/** A hotel's rating string ("4", "4.2") as a 0–5 number, or null when unrated. */
export function hotelRating(rating: string | null | undefined): number | null {
  if (rating === null || rating === undefined || rating === "") return null;
  const n = Number.parseFloat(rating);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(5, n);
}

export function StarRating({ rating }: { rating: string | null | undefined }) {
  const value = hotelRating(rating);
  if (value === null) {
    return <span className="text-xs font-medium text-muted">Unrated</span>;
  }
  const shown = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return (
    <span className="inline-flex items-center gap-1.5" role="img" aria-label={`Rated ${shown} out of 5 stars`}>
      <span className="inline-flex items-center gap-0.5" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => {
          const fill = Math.max(0, Math.min(1, value - i));
          return (
            <span key={i} className="relative inline-block h-3.5 w-3.5">
              <Star className="absolute inset-0 h-3.5 w-3.5 text-foreground/15" />
              {fill > 0 && (
                <span className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
                  <Star className="h-3.5 w-3.5 fill-warning text-warning" />
                </span>
              )}
            </span>
          );
        })}
      </span>
      <span className="text-xs font-semibold text-muted tabular-nums" aria-hidden>
        {shown}
      </span>
    </span>
  );
}

const BOARD_LABELS: Record<string, string> = {
  room_only: "Room only",
  breakfast: "Breakfast included",
  half_board: "Half board",
  full_board: "Full board",
  all_inclusive: "All inclusive",
};

export function boardLabel(type: string | null | undefined): string | null {
  return type ? BOARD_LABELS[type] ?? humanize(type) : null;
}

/** "Free cancellation until Dec 8" / "Non-refundable", from a rate's cancellation facts; null when the supplier gave none. */
export function cancellationLabel(c: { refundable: boolean; free_until?: string | null } | undefined): { text: string; free: boolean } | null {
  if (!c) return null;
  if (!c.refundable) return { text: "Non-refundable", free: false };
  return { text: c.free_until ? `Free cancellation until ${tripDate(c.free_until.slice(0, 10))}` : "Free cancellation", free: true };
}

export default function HotelCard({
  hotel,
  nights,
  planHref,
  onViewDetails,
}: {
  hotel: HotelOfferOption;
  nights: number;
  planHref: string;
  onViewDetails: () => void;
}) {
  const fmtPrice = useFormatPrice();
  // The customer-facing total (what the details page and checkout charge), so the list never shows a lower number than the next step.
  const customerAmount = toAmount(hotel.customer_price);
  const amount = customerAmount ?? toAmount(hotel.price);
  const currency = (customerAmount !== null ? hotel.customer_currency : null) || hotel.currency || "USD";
  const perNight = amount !== null && nights > 0 ? amount / nights : null;
  const room = humanize(hotel.room_type);
  const photo = hotel.photo_url || hotel.detail?.photos?.[0]?.url || null;
  const roomDetail = hotel.detail?.room;
  const cancel = cancellationLabel(roomDetail?.cancellation);
  const board = boardLabel(roomDetail?.board_type);
  const amenities = hotel.amenities ?? [];

  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm transition hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-lg">
      <button type="button" onClick={onViewDetails} aria-label={`See ${hotel.name}`} className="block w-full text-start">
        <HotelCover seed={hotel.hotel_id || hotel.name} labels={hotel.labels} photoUrl={photo} />
      </button>
      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <StarRating rating={hotel.rating} />
          {hotel.review_score != null && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted">
              <span className="rounded-md bg-brand px-1.5 py-0.5 font-bold text-white tabular-nums">{hotel.review_score.toFixed(1)}</span>
              {hotel.review_count != null && <span>{plural(hotel.review_count, "review")}</span>}
            </span>
          )}
        </div>
        <h3 className="mt-2 line-clamp-2 text-base font-semibold leading-snug">
          <button type="button" onClick={onViewDetails} className="text-start transition hover:text-brand">
            {hotel.name}
          </button>
        </h3>
        {hotel.address && (
          <p className="mt-1 flex items-start gap-1.5 text-xs text-muted">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="line-clamp-1">{hotel.address}</span>
          </p>
        )}
        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
          <BedDouble className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{roomDetail?.name ?? (room ? `${room} room` : "Room type on request")}{board && ` · ${board}`}</span>
        </p>
        {amenities.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {amenities.slice(0, 3).map((a) => (
              <li key={a} className="rounded-full bg-foreground/5 px-2.5 py-1 text-[11px] font-medium text-foreground/80">
                {a}
              </li>
            ))}
            {amenities.length > 3 && <li className="rounded-full px-1.5 py-1 text-[11px] font-medium text-muted">+{amenities.length - 3} more</li>}
          </ul>
        )}
        {cancel && (
          <p className={clsx("mt-3 text-xs font-semibold", cancel.free ? "text-success" : "text-muted")}>{cancel.text}</p>
        )}

        <div className="mt-auto pt-5">
          <div className="flex items-end justify-between gap-3 border-t border-border pt-4">
            <div className="min-w-0">
              <p className="text-xl font-bold tracking-tight tabular-nums">
                {amount === null ? "Price on request" : fmtPrice(amount, currency)}
              </p>
              {amount !== null && (
                <p className="text-xs text-muted">
                  total for {plural(nights, "night")}
                </p>
              )}
            </div>
            {perNight !== null && nights > 1 && (
              <p className="shrink-0 text-end text-xs text-muted">
                <span className="font-semibold text-foreground tabular-nums">
                  ≈ {fmtPrice(Math.round(perNight), currency)}
                </span>
                <br />
                per night
              </p>
            )}
          </div>
          <Button onClick={onViewDetails} className="mt-4 w-full">
            View details &amp; book
          </Button>
          <CtaLink href={planHref} variant="soft" className="mt-2 w-full">
            Plan a stay with AI
          </CtaLink>
        </div>
      </div>
    </article>
  );
}

export function HotelCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface" aria-hidden>
      <div className="aspect-video animate-pulse bg-foreground/6" />
      <div className="space-y-3 p-5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-3 w-1/3" />
        <div className="flex items-end justify-between border-t border-border pt-4">
          <div className="space-y-2">
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-8 w-16" />
        </div>
        <Skeleton className="h-10 w-full rounded-xl" />
      </div>
    </div>
  );
}
