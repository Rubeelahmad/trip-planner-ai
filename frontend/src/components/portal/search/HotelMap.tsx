"use client";

/** A TripAdvisor/Booking.com-style price-pin map for hotel results — free
 * OpenStreetMap tiles via Leaflet, no API key. Custom divIcon price
 * bubbles instead of react-leaflet's default marker (which needs image
 * assets that don't resolve cleanly through Next's bundler) — clicking
 * one calls onSelect so the list and map can stay in sync. */
import { useId, useMemo } from "react";
import { MapContainer, Marker, Popup, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import clsx from "clsx";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { toAmount } from "@/components/portal/search/utils";

export interface MapPin {
  id: string;
  name: string;
  price: string | null;
  currency: string | null;
  latitude: number;
  longitude: number;
}

function priceIcon(pin: MapPin, selected: boolean, fmtPrice: ReturnType<typeof useFormatPrice>): L.DivIcon {
  const amount = toAmount(pin.price);
  const label = amount === null ? "—" : fmtPrice(amount, pin.currency || "USD").replace(/\.00$/, "");
  return L.divIcon({
    className: "",
    html: `<div class="${clsx(
      "whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-bold shadow-md transition",
      selected
        ? "border-brand bg-brand text-white scale-110"
        : "border-border bg-surface text-foreground hover:border-brand/50"
    )}">${label}</div>`,
    iconSize: undefined,
    iconAnchor: [20, 16],
  });
}

function RecenterOnChange({ center }: { center: [number, number] }) {
  const map = useMap();
  useMemo(() => {
    map.setView(center, map.getZoom());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center[0], center[1]]);
  return null;
}

export default function HotelMap({
  pins,
  selectedId,
  onSelect,
  className,
}: {
  pins: MapPin[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
}) {
  const valid = pins.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  const center: [number, number] =
    valid.length > 0
      ? [valid.reduce((s, p) => s + p.latitude, 0) / valid.length, valid.reduce((s, p) => s + p.longitude, 0) / valid.length]
      : [0, 0];
  // Fresh key per actual mount (not per re-render) so a fast remount (React
  // Strict Mode's dev-only double-invoke, or a quick route change back to
  // this page) never hands Leaflet a DOM node it's already stamped —
  // avoids a silent "Map container is already initialized" crash that
  // leaves the map area blank. See PopularDestinationsMap.tsx for the
  // same fix with the full explanation.
  const mapInstanceKey = useId();
  const fmtPrice = useFormatPrice();

  if (valid.length === 0) {
    return (
      <div className={clsx("flex items-center justify-center rounded-2xl border border-border bg-foreground/4 text-xs text-muted", className)}>
        Map unavailable for these results.
      </div>
    );
  }

  return (
    <div className={clsx("isolate overflow-hidden rounded-2xl border border-border", className)}>
      <MapContainer
        key={mapInstanceKey}
        center={center}
        zoom={13}
        scrollWheelZoom
        className="h-full w-full"
        style={{ height: "100%", width: "100%" }}
      >
        <RecenterOnChange center={center} />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {valid.map((pin) => (
          <Marker
            key={pin.id}
            position={[pin.latitude, pin.longitude]}
            icon={priceIcon(pin, pin.id === selectedId, fmtPrice)}
            eventHandlers={onSelect ? { click: () => onSelect(pin.id) } : undefined}
          >
            <Popup>{pin.name}</Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}
