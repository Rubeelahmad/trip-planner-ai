"use client";

import { useState } from "react";
import clsx from "clsx";
import { Check, Clock, MapPin, Mountain, TrendingUp } from "lucide-react";
import type { PublicPackage } from "@/lib/b2bApi";
import { Button, Skeleton } from "@/components/ui";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { shadeHex } from "@/lib/tenant";
import { plural } from "@/components/portal/search/utils";

const HEX = /^#[0-9a-f]{6}$/i;

/** Gradient in the owning agency's brand colour, with the destination as
 * the artwork — used when a package has no image or it fails to load. */
function PackageFallback({ pkg, large }: { pkg: PublicPackage; large?: boolean }) {
  const color = HEX.test(pkg.agency_brand_color) ? pkg.agency_brand_color : null;
  return (
    <div
      className={clsx(
        "relative flex h-full w-full items-end overflow-hidden",
        !color && "bg-linear-to-br from-brand to-accent"
      )}
      style={color ? { background: `linear-gradient(135deg, ${color} 0%, ${shadeHex(color, 0.45)} 100%)` } : undefined}
    >
      <div
        aria-hidden
        className="absolute inset-0 opacity-50"
        style={{
          backgroundImage: "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.3) 1px, transparent 0)",
          backgroundSize: "18px 18px",
        }}
      />
      <span aria-hidden className="absolute -right-10 -top-12 h-44 w-44 rounded-full bg-white/15 blur-2xl" />
      <Mountain
        aria-hidden
        className={clsx("absolute text-white/25", large ? "-right-4 bottom-2 h-40 w-40" : "-right-3 bottom-1 h-28 w-28")}
        strokeWidth={1.25}
      />
      <p
        className={clsx(
          "relative line-clamp-2 p-4 font-bold leading-tight tracking-tight text-white drop-shadow-sm",
          large ? "text-3xl sm:p-6" : "text-xl"
        )}
      >
        {pkg.destination}
      </p>
    </div>
  );
}

export function PackageImage({ pkg, large = false }: { pkg: PublicPackage; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (!pkg.image_url || failed) return <PackageFallback pkg={pkg} large={large} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- agency-provided image URL on an arbitrary host
    <img
      src={pkg.image_url}
      alt={`${pkg.title} — ${pkg.destination}`}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
    />
  );
}

export function DurationChip({ days }: { days: number }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-surface/95 px-2.5 py-1 text-[11px] font-semibold text-foreground shadow-sm tabular-nums">
      <Clock className="h-3 w-3 text-brand" />
      {plural(days, "day")}
    </span>
  );
}

export function PopularBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-[11px] font-bold text-white shadow-sm">
      <TrendingUp className="h-3 w-3" />
      Popular
    </span>
  );
}

export default function PackageCard({
  pkg,
  showAgency,
  popular = false,
  onView,
  onEnquire,
}: {
  pkg: PublicPackage;
  showAgency: boolean;
  /** True for a package travelers are actually engaging with the most —
   * see PackagesView, which derives this from the (already
   * popularity-sorted) list the backend returns. */
  popular?: boolean;
  onView: () => void;
  onEnquire: () => void;
}) {
  const fmtPrice = useFormatPrice();
  const highlights = pkg.highlights.filter((h) => h.trim()).slice(0, 3);
  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm transition hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-lg">
      <button
        type="button"
        onClick={onView}
        className="relative block aspect-4/3 overflow-hidden text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/60"
        aria-label={`View details of ${pkg.title}`}
      >
        <PackageImage key={pkg.image_url ?? "none"} pkg={pkg} />
        <span className="absolute left-3 top-3 flex items-center gap-1.5">
          <DurationChip days={pkg.duration_days} />
          {popular && <PopularBadge />}
        </span>
      </button>

      <div className="flex flex-1 flex-col p-5">
        <p className="flex items-center gap-1 text-xs font-semibold text-brand">
          <MapPin className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{pkg.destination}</span>
        </p>
        <h3 className="mt-1.5 line-clamp-2 text-base font-bold leading-snug tracking-tight">{pkg.title}</h3>
        {pkg.summary && <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted">{pkg.summary}</p>}

        {highlights.length > 0 && (
          <ul className="mt-3 space-y-1.5">
            {highlights.map((h, i) => (
              <li key={`${i}-${h}`} className="flex items-start gap-2 text-xs text-foreground/80">
                <span className="mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success/12 text-success">
                  <Check className="h-2.5 w-2.5" strokeWidth={3} />
                </span>
                <span className="line-clamp-1">{h}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-auto pt-5">
          <div className="flex items-end justify-between gap-3 border-t border-border pt-4">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">From</p>
              <p className="text-xl font-bold tracking-tight tabular-nums">{fmtPrice(pkg.price, pkg.currency)}</p>
            </div>
            {showAgency && (
              <p className="min-w-0 text-right text-xs text-muted">
                by <span className="font-semibold text-foreground">{pkg.agency_name}</span>
              </p>
            )}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={onView}>
              View details
            </Button>
            <Button onClick={onEnquire}>Enquire</Button>
          </div>
        </div>
      </div>
    </article>
  );
}

export function PackageCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface" aria-hidden>
      <div className="aspect-4/3 animate-pulse bg-foreground/6" />
      <div className="space-y-3 p-5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-5 w-4/5" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
        <div className="space-y-2 pt-1">
          <Skeleton className="h-3 w-3/5" />
          <Skeleton className="h-3 w-1/2" />
        </div>
        <div className="border-t border-border pt-4">
          <Skeleton className="h-6 w-24" />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Skeleton className="h-9 rounded-xl" />
          <Skeleton className="h-9 rounded-xl" />
        </div>
      </div>
    </div>
  );
}
