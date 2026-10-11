"use client";

/** A world-view map of the Popular Searches page's hotel previews,
 * enriched with everything the search already returned (photo, rating,
 * review count, address, amenities, price trend) rather than just a
 * plain dot — free OpenStreetMap tiles via Leaflet, same stack as
 * HotelMap.tsx, just zoomed out to fit every pin instead of one city. */
import { useId, useMemo } from "react";
import { MapContainer, Marker, Popup, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import clsx from "clsx";
import Link from "next/link";
import { Flame, Star, TrendingDown, TrendingUp } from "lucide-react";
import { formatPrice } from "@/lib/format";
import { toAmount, humanize } from "@/components/portal/search/utils";

export interface DestinationPin {
  id: string;
  city: string;
  hotelName: string | null;
  price: string | null;
  currency: string | null;
  latitude: number;
  longitude: number;
  href: string;
  rating: string | null;
  reviewScore: number | null;
  reviewCount: number | null;
  address: string | null;
  amenities: string[];
  photoUrl: string | null;
  searches: number;
  trending: boolean;
  priceChangePct: number | null;
}

function priceIcon(pin: DestinationPin, selected: boolean): L.DivIcon {
  const amount = toAmount(pin.price);
  const label = amount === null ? pin.city : formatPrice(amount, pin.currency || "USD").replace(/\.00$/, "");
  return L.divIcon({
    className: "",
    html: `<div class="${clsx(
      "whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-bold shadow-md transition",
      selected
        ? "scale-110 border-brand bg-brand text-white"
        : "border-border bg-surface text-foreground hover:border-brand/50"
    )}">${label}</div>`,
    iconSize: undefined,
    iconAnchor: [20, 16],
  });
}

function FitToPins({ pins }: { pins: DestinationPin[] }) {
  const map = useMap();
  const positionsKey = pins.map((p) => `${p.latitude},${p.longitude}`).join("|");
  useMemo(() => {
    if (pins.length === 0) return;
    if (pins.length === 1) {
      map.setView([pins[0].latitude, pins[0].longitude], 4);
      return;
    }
    map.fitBounds(
      pins.map((p) => [p.latitude, p.longitude] as [number, number]),
      { padding: [30, 30] }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionsKey]);
  return null;
}

function FlyToSelected({ pins, selectedId }: { pins: DestinationPin[]; selectedId: string | null }) {
  const map = useMap();
  useMemo(() => {
    if (!selectedId) return;
    const pin = pins.find((p) => p.id === selectedId);
    if (pin) map.flyTo([pin.latitude, pin.longitude], 9, { duration: 0.6 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  return null;
}

function PopupContent({ pin }: { pin: DestinationPin }) {
  const amount = toAmount(pin.price);
  const rating = pin.reviewScore ?? (pin.rating ? Number.parseFloat(pin.rating) : null);

  return (
    <div className="w-56">
      {pin.photoUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain
        <img src={pin.photoUrl} alt={pin.hotelName ?? pin.city} className="-mx-3 -mt-3 mb-2 h-24 w-[calc(100%+1.5rem)] object-cover" />
      )}
      <p className="font-semibold leading-tight">{pin.hotelName ?? pin.city}</p>
      <p className="text-xs text-muted">{pin.city}</p>

      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
        {rating !== null && Number.isFinite(rating) && (
          <span className="flex items-center gap-1 font-semibold">
            <Star className="h-3 w-3 fill-warning text-warning" />
            {rating.toFixed(1)}
            {pin.reviewCount ? <span className="font-normal text-muted">({pin.reviewCount})</span> : null}
          </span>
        )}
        {pin.trending && (
          <span className="flex items-center gap-1 rounded-full bg-warning/10 px-1.5 py-0.5 font-bold text-warning">
            <Flame className="h-3 w-3" />
            Trending
          </span>
        )}
        {pin.priceChangePct !== null && Math.abs(pin.priceChangePct) >= 1 && (
          <span
            className={clsx(
              "flex items-center gap-1 rounded-full px-1.5 py-0.5 font-bold",
              pin.priceChangePct < 0 ? "bg-success/10 text-success" : "bg-danger/10 text-danger"
            )}
          >
            {pin.priceChangePct < 0 ? <TrendingDown className="h-3 w-3" /> : <TrendingUp className="h-3 w-3" />}
            {pin.priceChangePct < 0 ? "" : "+"}
            {pin.priceChangePct}%
          </span>
        )}
      </div>

      {pin.address && <p className="mt-1.5 text-[11px] leading-snug text-muted">{pin.address}</p>}

      {pin.amenities.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {pin.amenities.slice(0, 3).map((a) => (
            <span key={a} className="rounded-full bg-foreground/5 px-1.5 py-0.5 text-[10px] text-muted">
              {humanize(a)}
            </span>
          ))}
        </div>
      )}

      <div className="mt-2 flex items-center justify-between border-t border-border pt-2">
        <div>
          <p className="text-[10px] text-muted">From</p>
          <p className="text-sm font-bold tabular-nums">{amount !== null ? formatPrice(amount, pin.currency || "USD") : "—"}</p>
        </div>
        <Link href={pin.href} className="text-xs font-semibold text-brand underline">
          View hotels
        </Link>
      </div>
    </div>
  );
}

export default function PopularDestinationsMap({
  pins,
  selectedId,
  onSelect,
  className,
}: {
  pins: DestinationPin[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
}) {
  const valid = pins.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  // Leaflet stamps its own internal state onto the container DOM node the
  // moment it initializes; if this component unmounts and a new instance
  // mounts before that teardown is fully processed (React Strict Mode's
  // deliberate double-invoke in dev, or just a fast route change landing
  // back on this page), Leaflet can throw "Map container is already
  // initialized" into a node React is trying to reuse — which silently
  // leaves the map area blank rather than a visible crash. A key that's
  // fresh per actual mount (not per re-render — useId is stable across
  // this instance's own re-renders) forces React to hand Leaflet a brand
  // new DOM node every time, so there's never a stale container to collide with.
  const mapInstanceKey = useId();
  if (valid.length === 0) return null;

  return (
    <div className={className}>
      <MapContainer
        key={mapInstanceKey}
        center={[20, 0]}
        zoom={2}
        scrollWheelZoom={false}
        className="h-full w-full"
        style={{ height: "100%", width: "100%" }}
      >
        <FitToPins pins={valid} />
        <FlyToSelected pins={valid} selectedId={selectedId ?? null} />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {valid.map((pin) => (
          <Marker
            key={pin.id}
            position={[pin.latitude, pin.longitude]}
            icon={priceIcon(pin, pin.id === selectedId)}
            eventHandlers={onSelect ? { click: () => onSelect(pin.id) } : undefined}
          >
            <Popup>
              <PopupContent pin={pin} />
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}
