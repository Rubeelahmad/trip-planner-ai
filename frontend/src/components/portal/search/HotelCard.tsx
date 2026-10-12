"use client";

import clsx from "clsx";
import { Award, BadgePercent, BedDouble, Star } from "lucide-react";
import type { HotelOfferOption } from "@/lib/api";
import { Button, Skeleton } from "@/components/ui";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { CtaLink } from "@/components/portal/search/shared";
import { humanize, plural, toAmount } from "@/components/portal/search/utils";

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

const GRADIENTS = [
  "bg-linear-to-br from-brand to-accent",
  "bg-linear-to-tr from-brand via-brand to-accent",
  "bg-linear-to-bl from-accent to-brand",
  "bg-linear-to-tl from-brand-hover to-accent",
];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Tasteful generated cover (no stock photos): a brand gradient, a soft dot
 * pattern and a couple of light orbs placed deterministically per hotel. */
function HotelCover({ seed, labels }: { seed: string; labels: string[] }) {
  const h = hash(seed);
  const orbA = { left: `${10 + (h % 50)}%`, top: `${-30 + ((h >> 3) % 40)}%` };
  const orbB = { right: `${-10 + ((h >> 5) % 30)}%`, bottom: `${-40 + ((h >> 7) % 30)}%` };
  return (
    <div className={clsx("relative aspect-video overflow-hidden", GRADIENTS[h % GRADIENTS.length])}>
      <div
        aria-hidden
        className="absolute inset-0 opacity-60"
        style={{
          backgroundImage: "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.28) 1px, transparent 0)",
          backgroundSize: "18px 18px",
        }}
      />
      <span aria-hidden className="absolute h-40 w-40 rounded-full bg-white/15 blur-2xl" style={orbA} />
      <span aria-hidden className="absolute h-48 w-48 rounded-full bg-white/10 blur-xl" style={orbB} />
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/20 text-white shadow-lg ring-1 ring-white/35 backdrop-blur-sm transition duration-300 group-hover:scale-110">
          <BedDouble className="h-7 w-7" />
        </span>
      </div>
      {labels.length > 0 && (
        <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
          {labels.map((label) => (
            <span
              key={label}
              className={clsx(
                "inline-flex items-center gap-1 rounded-full bg-surface/95 px-2.5 py-1 text-[11px] font-semibold shadow-sm",
                label === "Cheapest" ? "text-success" : "text-brand"
              )}
            >
              {label === "Cheapest" ? <BadgePercent className="h-3 w-3" /> : <Award className="h-3 w-3" />}
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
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
  const amount = toAmount(hotel.price);
  const currency = hotel.currency || "USD";
  const perNight = amount !== null && nights > 0 ? amount / nights : null;
  const room = humanize(hotel.room_type);

  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm transition hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-lg">
      <HotelCover seed={hotel.hotel_id || hotel.name} labels={hotel.labels} />
      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <StarRating rating={hotel.rating} />
        <h3 className="mt-2 line-clamp-2 text-base font-semibold leading-snug">{hotel.name}</h3>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
          <BedDouble className="h-3.5 w-3.5 shrink-0" />
          {room ? `${room} room` : "Room type on request"}
        </p>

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
              <p className="shrink-0 text-right text-xs text-muted">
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
