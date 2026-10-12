"use client";

/** A world-view map of the Popular Searches page's hotel previews,
 * enriched with everything the search already returned (photo, rating,
 * review count, address, amenities, price trend) rather than just a
 * plain dot — free OpenStreetMap tiles via Leaflet, same stack as
 * HotelMap.tsx, just zoomed out to fit every pin instead of one city. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import clsx from "clsx";
import Link from "next/link";
import { Flame, Star, TrendingDown, TrendingUp } from "lucide-react";
import { useFormatPrice } from "@/lib/useFormatPrice";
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

// A real map-pin glyph (teardrop, pointed tip) anchored at its exact tip
// to the coordinate — not just a floating price label with no indication
// of precisely where it's pointing. The price tag floats just above it
// (that part keeps the bob/pulse "in motion" animation; the pin glyph
// itself stays still, since a bobbing pin tip would look like it's
// marking the wrong spot).
const PIN_GLYPH = `<svg width="16" height="20" viewBox="0 0 16 20" class="block"><path d="M8 20C8 20 0 10.8 0 6.5A8 7.5 0 1 1 16 6.5C16 10.8 8 20 8 20Z"/><circle cx="8" cy="6.5" r="2.6" fill="white" fill-opacity="0.9"/></svg>`;

function priceIcon(
  pin: DestinationPin,
  selected: boolean,
  fmtPrice: ReturnType<typeof useFormatPrice>,
  delayIndex: number
): L.DivIcon {
  const amount = toAmount(pin.price);
  const label = amount === null ? pin.city : fmtPrice(amount, pin.currency || "USD").replace(/\.00$/, "");
  // Staggered so a cluster of pins doesn't bob in robotic unison.
  const delay = `${-(delayIndex % 5) * 0.4}s`;
  // Leaflet positions its own 0x0-sized wrapper exactly at the lat/lng
  // point (iconAnchor [0,0]); the CSS transform below then centers this
  // variable-width content horizontally over that point and lifts it so
  // the pin glyph's tip — not the wrapper's corner — lands on it. This is
  // the standard trick for a dynamic-width Leaflet divIcon marker.
  return L.divIcon({
    className: "",
    html: `<div style="transform:translate(-50%,-100%)" class="flex flex-col items-center">
      <div class="${clsx(
        "map-pin-live whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-bold shadow-md transition",
        selected
          ? "scale-110 border-brand bg-brand text-white"
          : "border-border bg-surface text-foreground hover:border-brand/50"
      )}" style="animation-delay:${delay}">${label}</div>
      <div class="${clsx("-mt-0.5 drop-shadow", selected ? "pin-glyph-brand" : "pin-glyph-muted")}">${PIN_GLYPH}</div>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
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

export interface ActivePinPosition {
  x: number;
  y: number;
  mapWidth: number;
  mapHeight: number;
}

/** Reports the on-screen position (in CSS pixels, relative to the map's
 * own container — NOT the page) of whichever pin currently has its
 * detail card open, recomputed on every pan/zoom/flyTo animation frame so
 * the card tracks the pin instead of a position captured once and then
 * going stale the moment FlyToSelected starts animating toward it. */
function ActivePinTracker({
  activeId,
  pins,
  onPosition,
}: {
  activeId: string | null;
  pins: DestinationPin[];
  onPosition: (pos: ActivePinPosition | null) => void;
}) {
  const map = useMap();
  const pin = pins.find((p) => p.id === activeId) ?? null;

  const update = useCallback(() => {
    if (!pin) {
      onPosition(null);
      return;
    }
    const point = map.latLngToContainerPoint([pin.latitude, pin.longitude]);
    const size = map.getSize();
    onPosition({ x: point.x, y: point.y, mapWidth: size.x, mapHeight: size.y });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pin` is a fresh object each render; re-running on identity change would spam flyTo's animation frames with no benefit
  }, [map, pin?.id, onPosition]);

  useEffect(update, [update]);
  useMapEvents({ move: update, zoom: update, moveend: update, zoomend: update });
  return null;
}

/** Where to anchor the floating card relative to the pin's screen point —
 * flips to whichever side keeps it inside the map viewport instead of
 * always rendering above-and-centered (which is what let it get cut off
 * against the container edges). */
function cardPlacement(pos: ActivePinPosition) {
  const margin = 190;
  const vertical: "above" | "below" = pos.y < 170 ? "below" : "above";
  const horizontal: "left" | "center" | "right" =
    pos.x < margin ? "left" : pos.x > pos.mapWidth - margin ? "right" : "center";
  return { vertical, horizontal };
}

function cardStyle(pos: ActivePinPosition, placement: ReturnType<typeof cardPlacement>): CSSProperties {
  const translateX = placement.horizontal === "left" ? "0" : placement.horizontal === "right" ? "-100%" : "-50%";
  const translateY = placement.vertical === "above" ? "calc(-100% - 16px)" : "16px";
  return { left: pos.x, top: pos.y, transform: `translate(${translateX}, ${translateY})` };
}

function PopupContent({ pin }: { pin: DestinationPin }) {
  const fmtPrice = useFormatPrice();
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
          <p className="text-sm font-bold tabular-nums">{amount !== null ? fmtPrice(amount, pin.currency || "USD") : "—"}</p>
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
  onHover,
  className,
}: {
  pins: DestinationPin[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onHover?: (id: string) => void;
  className?: string;
}) {
  const valid = pins.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  // Which pin's detail card is open, and where to draw it. Rendered as a
  // plain React element OUTSIDE the map's own (clipped, rounded) DOM tree
  // — not a Leaflet Popup — so it can never be cut off by the map
  // container's edges or overflow, and can carry its own onMouseEnter so
  // the cursor can travel from the marker into the card (e.g. to click
  // "View hotels") without it closing underneath the pointer.
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activePos, setActivePos] = useState<ActivePinPosition | null>(null);
  // A short grace period before clearing the active card — without it,
  // the card closes the instant the cursor leaves the marker icon on its
  // way to the card itself.
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(() => setActiveId(null), 250);
  }, [cancelClose]);
  useEffect(() => () => cancelClose(), [cancelClose]);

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
  const fmtPrice = useFormatPrice();
  if (valid.length === 0) return null;

  const activePin = valid.find((p) => p.id === activeId) ?? null;

  return (
    <div className={clsx("relative", className)}>
      <div className="h-full w-full overflow-hidden rounded-2xl">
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
          <ActivePinTracker activeId={activeId} pins={valid} onPosition={setActivePos} />
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {valid.map((pin, index) => (
            <Marker
              key={pin.id}
              position={[pin.latitude, pin.longitude]}
              icon={priceIcon(pin, pin.id === selectedId, fmtPrice, index)}
              eventHandlers={{
                mouseover: () => {
                  cancelClose();
                  setActiveId(pin.id);
                  onHover?.(pin.id);
                },
                mouseout: scheduleClose,
                click: () => {
                  cancelClose();
                  setActiveId(pin.id);
                  onSelect?.(pin.id);
                },
              }}
            />
          ))}
        </MapContainer>
      </div>

      {activePin && activePos && (
        <div
          className="absolute z-1000 rounded-xl border border-border bg-surface p-3 shadow-xl"
          style={cardStyle(activePos, cardPlacement(activePos))}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          <PopupContent pin={activePin} />
        </div>
      )}
    </div>
  );
}
