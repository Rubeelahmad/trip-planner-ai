"use client";

/**
 * "Popular flights"/"Popular hotels"/"Popular trips" — auto-scrolling
 * carousels of real preview cards (not just a route name) for the
 * routes/cities other travelers search most. The routes/cities AND their
 * preview (cheapest fare/rate/combo) all come from one shared
 * publicApi.popularSearches() response fetched once by the Popular
 * Searches page and passed down as props — these components used to each
 * run their own live preview search per card (plus the destinations map
 * duplicating the hotels carousel's own search), which meant a single
 * page view could fire dozens of live flight/hotel searches. That fan-out
 * now happens server-side, once per cache window, shared by every
 * visitor (see public.py's _build_popular_previews) — these components
 * are now pure rendering over data they're handed, no fetching of their
 * own. Clicking a flight/hotel card deep-links straight into the
 * Flights/Hotels page with that search already applied (see
 * FlightsView/HotelsView's formFromSearchParams); a trip card hands off
 * to the AI planner instead, since no single search page shows a
 * combined result.
 */
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Bell, BedDouble, Flame, Map, Plane, Sparkles, Star, TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";
import { useTenant } from "@/components/portal/TenantProvider";
import { CarrierMark } from "@/components/portal/search/FlightCard";
import { hotelRating } from "@/components/portal/search/HotelCard";
import { publicApi, type PopularFlightRoute, type PopularHotelCity, type PopularTripDestination } from "@/lib/b2bApi";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { Button, Field, Input, Modal } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { getStoredLeadInfo, isValidEmail } from "@/lib/leadInfo";
import { getRecentPlaces } from "@/lib/recentPlaces";
import PopularDestinationsMapLazy, { type DestinationPin } from "@/components/portal/PopularDestinationsMapLazy";
import { addDaysYmd, formatMinutes, isoDurationMinutes, plannerPath, toAmount, todayYmd } from "@/components/portal/search/utils";

const DEFAULT_DEPARTURE_OFFSET = 14;
const DEFAULT_RETURN_OFFSET = 21;
const DEFAULT_HOTEL_STAY_NIGHTS = 4;

// However many routes/cities the backend's popular-searches bundle
// returns, the row itself is capped here too — a defensive ceiling,
// independent of the backend's own `limit`, so a future config change or
// a bug upstream can't accidentally ask a row to render dozens of cards.
const MAX_PREVIEW_CARDS = 10;

/** A non-string/empty value from a third-party source shouldn't silently
 * become a card that links nowhere useful — this is the one gate every
 * preview's route/city fields pass through before being used in a
 * search call or a URL. */
/** "Dubai (DXB)" -> { code: "DXB", name: "Dubai" }. A bare IATA code or a
 * free-text place falls back to itself, so a card always has a short headline
 * and a longer name to show beneath it. */
function splitPlace(label: string): { code: string; name: string } {
  const text = label.trim();
  const m = /^(.*?)\s*\(([A-Za-z]{3})\)\s*$/.exec(text);
  if (m) return { code: m[2].toUpperCase(), name: m[1] || m[2].toUpperCase() };
  if (/^[A-Za-z]{3}$/.test(text)) return { code: text.toUpperCase(), name: text.toUpperCase() };
  return { code: text, name: text };
}

function cleanLabel(value: unknown, maxLength = 80): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

/** Does this traveler have a recently-used place (from the Flights
 * search autocomplete, see recentPlaces.ts) matching this route's
 * origin? Used to float routes "from home" to the front of the row —
 * the cheapest personalization available without asking anyone to sign
 * in: just reusing a signal this browser already has. */
function matchesRecentOrigin(origin: string, recentCodes: string[]): boolean {
  const upper = origin.toUpperCase();
  return recentCodes.some((code) => upper.includes(code));
}

/** An auto-advancing row of cards (no manual arrows) built from several
 * back-to-back copies of the same items, animated with a single CSS
 * translateX from 0% to -50%: since every copy is identical, the jump
 * back to 0% at the end of each loop is invisible, giving a seamless,
 * hardware-accelerated scroll with no JS per-frame work.
 *
 * Exactly 2 copies only tiles seamlessly when one copy's own width is
 * already at least as wide as the visible row — with very few items
 * (e.g. an agency with only 2-3 popular routes so far), one copy can be
 * narrower than the container, so near the end of each loop the visible
 * window runs past the end of the real content before the reset,
 * showing a blank gap where the next card should already be sliding in
 * rather than cleanly handing off to it. `copies` scales up as item
 * count drops so the track stays comfortably wider than any realistic
 * viewport regardless of how few cards there are — a normal-sized row
 * (the common case, 5+ items) still gets exactly 2, unchanged. Duration
 * scales with `copies` too, so the per-card dwell time this is tuned by
 * stays the same no matter how many copies are actually in the DOM.
 *
 * Pauses on hover/focus (CSS) and on touch (JS) so a card is actually
 * clickable, and sits still for anyone with prefers-reduced-motion. */
function AutoCarousel<T>({
  items,
  keyFor,
  renderItem,
  secondsPerItem = 4,
}: {
  items: T[];
  keyFor: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  secondsPerItem?: number;
}) {
  const [paused, setPaused] = useState(false);
  if (items.length === 0) return null;
  const copies = Math.max(2, Math.ceil(8 / items.length));
  const duration = Math.max(12, (copies / 2) * items.length * secondsPerItem);

  return (
    <div
      className="no-scrollbar overflow-x-hidden"
      // JS is the single source of truth for pausing (mouse hover, touch,
      // and keyboard focus all set the same state) rather than splitting
      // it between this and a CSS :hover rule — an inline style always
      // wins over a stylesheet rule, so a CSS-only pause would only ever
      // have appeared to work until this inline style was added, then
      // silently stopped applying.
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={() => setPaused(true)}
      onTouchEnd={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div
        className="marquee-track flex w-max items-stretch gap-4"
        style={{ animationDuration: `${duration}s`, animationPlayState: paused ? "paused" : "running" }}
      >
        {Array.from({ length: copies }, (_, copy) => copy).map((copy) =>
          items.map((item) => (
            // Only the first copy is "real" to assistive tech/tab order —
            // `inert` removes every later copy from both, not just
            // visually hiding it.
            <div key={`${copy}-${keyFor(item)}`} className="flex shrink-0" inert={copy !== 0}>
              {renderItem(item)}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function CardSkeletonRow() {
  return (
    <div className="flex gap-4 overflow-hidden">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-60 w-72 shrink-0 animate-pulse rounded-3xl border border-border bg-foreground/4 sm:w-80" aria-hidden />
      ))}
    </div>
  );
}

/** Search-count + trending + price-trend badges — shared by all three
 * card types so "124 searched · 🔥 Trending · ↓12%" always looks and
 * behaves the same no matter which row it's in. */
export function PopularSectionTitle({ icon: Icon, title, subtitle }: { icon: LucideIcon; title: string; subtitle?: string }) {
  return (
    <div className="mb-5 flex items-center gap-3.5">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-brand/10 text-brand ring-1 ring-brand/15">
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <h2 className="font-display text-2xl leading-tight tracking-tight sm:text-3xl">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
      </div>
    </div>
  );
}

function StatsBadges({ searches, trending, priceChangePct, onDark = false }: { searches: number; trending: boolean; priceChangePct: number | null; onDark?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span
        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold tabular-nums ${
          onDark ? "bg-white/15 text-white/85" : "bg-foreground/5 text-muted"
        }`}
      >
        {searches} searched
      </span>
      {trending && (
        <span
          className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
            onDark ? "bg-[#ffb454]/20 text-[#ffd9a0]" : "bg-warning/10 text-warning"
          }`}
        >
          <Flame className="h-3 w-3" />
          Trending
        </span>
      )}
      {priceChangePct !== null && Math.abs(priceChangePct) >= 1 && (
        <span
          className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
            priceChangePct < 0
              ? onDark ? "bg-[#4ade80]/20 text-[#86efac]" : "bg-success/10 text-success"
              : onDark ? "bg-[#f87171]/20 text-[#fca5a5]" : "bg-danger/10 text-danger"
          }`}
        >
          {priceChangePct < 0 ? <TrendingDown className="h-3 w-3" /> : <TrendingUp className="h-3 w-3" />}
          {priceChangePct < 0 ? "" : "+"}
          {priceChangePct}%
        </span>
      )}
    </div>
  );
}

interface PriceAlertTarget {
  kind: "flight" | "hotel";
  origin?: string;
  destination?: string;
  city?: string;
  label: string;
  observedPrice: number | null;
  currency: string;
}

/** "Notify me if this gets cheaper" — captures email (+ optional phone)
 * and stores a subscription (repo.create_price_alert). There's no
 * live price-drop email yet (that needs a recurring job reading
 * repo.get_price_trend against pending alerts) — this is the capture
 * half, with an immediate confirmation email sent server-side. */
function PriceAlertModal({ target, onClose }: { target: PriceAlertTarget | null; onClose: () => void }) {
  const [email, setEmail] = useState(() => getStoredLeadInfo().email);
  const [phone, setPhone] = useState(() => getStoredLeadInfo().phone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!target) return null;

  async function handleSubmit() {
    if (!isValidEmail(email)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await publicApi.createPriceAlert({
        kind: target!.kind,
        email: email.trim().toLowerCase(),
        phone: phone.trim() || null,
        origin: target!.origin ?? null,
        destination: target!.destination ?? null,
        city: target!.city ?? null,
        observed_price: target!.observedPrice !== null ? String(target!.observedPrice) : null,
        currency: target!.currency,
      });
      setDone(true);
    } catch {
      setError("Could not set up this alert — please try again.");
    } finally {
      setBusy(false);
    }
  }

  function handleClose() {
    setDone(false);
    setError(null);
    onClose();
  }

  return (
    <Modal open={Boolean(target)} onClose={handleClose} title="Notify me if this gets cheaper" description={target.label}>
      {done ? (
        <div className="space-y-4 py-2 text-center">
          <p className="text-sm">
            You&apos;re on the list — we&apos;ll email <span className="font-semibold">{email}</span> if the price drops.
          </p>
          <Button onClick={handleClose} className="w-full">
            Done
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {error && <p className="text-xs font-medium text-danger">{error}</p>}
          <Field label="Email" htmlFor="price-alert-email">
            <Input id="price-alert-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </Field>
          <Field label="Phone (optional)" htmlFor="price-alert-phone">
            <PhoneInput id="price-alert-phone" value={phone} onChange={setPhone} />
          </Field>
          <Button onClick={handleSubmit} loading={busy} icon={Bell} className="w-full">
            Notify me
          </Button>
        </div>
      )}
    </Modal>
  );
}

function NotifyButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      aria-label="Notify me if this gets cheaper"
      title="Notify me if this gets cheaper"
      className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-surface/90 text-muted shadow-sm ring-1 ring-border transition hover:text-brand"
    >
      <Bell className="h-3.5 w-3.5" />
    </button>
  );
}

interface FlightRouteMeta {
  origin: string;
  destination: string;
  searches: number;
  trending: boolean;
  price_change_pct: number | null;
}

interface FlightPreview {
  route: FlightRouteMeta;
  cheapest: FlightOfferOption | null;
  href: string;
}

function FlightPreviewCard({ preview, onNotify }: { preview: FlightPreview; onNotify: () => void }) {
  const fmtPrice = useFormatPrice();
  const { route, cheapest, href } = preview;
  const first = cheapest?.itineraries[0]?.segments[0];
  const amount = cheapest ? toAmount(cheapest.price) : null;
  const minutes = cheapest ? cheapest.itineraries.reduce((s, i) => s + isoDurationMinutes(i.duration), 0) : 0;
  const stops = cheapest ? Math.max(0, (cheapest.itineraries[0]?.segments.length ?? 1) - 1) : null;

  return (
    <Link href={href} className="group relative flex h-full w-72 shrink-0 snap-start flex-col overflow-hidden rounded-3xl border border-border bg-surface shadow-sm transition duration-300 hover:-translate-y-1 hover:border-brand/40 hover:shadow-xl hover:shadow-brand/15 sm:w-80">
      <div className="relative isolate overflow-hidden bg-[#140a28] px-5 pb-5 pt-5 text-white">
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-linear-to-br from-[#1f0d44] via-[#5a1a62] to-[#c2316f]" />
        <div aria-hidden className="pointer-events-none absolute -right-8 -top-10 -z-10 h-32 w-32 rounded-full bg-[#ffc98a]/30 blur-2xl" />
        <NotifyButton onClick={onNotify} />
        <div className="flex items-center gap-2.5 pr-10">
          {first ? (
            <CarrierMark code={first.carrier} logoUrl={first.carrier_logo_url} name={first.carrier_name} />
          ) : (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-[#ffd9a0]">
              <Plane className="h-4.5 w-4.5" />
            </span>
          )}
          <p className="truncate text-xs font-medium text-white/80">{first?.carrier_name || "Round trip"}</p>
        </div>
        <p className="font-display mt-4 flex items-center gap-2 text-3xl leading-none">
          <span>{splitPlace(route.origin).code}</span>
          <span aria-hidden className="shrink-0 text-[#ffd9a0]">→</span>
          <span>{splitPlace(route.destination).code}</span>
        </p>
        <p className="mt-2 truncate text-xs text-white/85" title={`${route.origin} → ${route.destination}`}>
          {splitPlace(route.origin).name} → {splitPlace(route.destination).name}
        </p>
        <p className="mt-0.5 text-xs text-white/65">
          {cheapest ? `${formatMinutes(minutes)} · ${stops === 0 ? "Nonstop" : `${stops} stop${stops === 1 ? "" : "s"}`}` : "Round trip"}
        </p>
      </div>
      <div className="flex flex-1 flex-col p-5">
        <StatsBadges searches={route.searches} trending={route.trending} priceChangePct={route.price_change_pct} />
        <div className="mt-auto flex items-end justify-between gap-3 pt-4">
          <div>
            {amount !== null ? (
              <>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">From</p>
                <p className="font-display text-3xl tabular-nums leading-none">{fmtPrice(amount, cheapest?.currency ?? "USD")}</p>
              </>
            ) : (
              <p className="max-w-[9rem] text-xs leading-snug text-muted">Live fares appear when you search this route</p>
            )}
          </div>
          <span className="inline-flex h-9 shrink-0 items-center rounded-full bg-brand px-4 text-xs font-semibold text-brand-foreground shadow-sm transition group-hover:bg-brand-hover">
            View flights →
          </span>
        </div>
      </div>
    </Link>
  );
}

const REGION_FILTERS = [
  { key: "all", label: "All" },
  { key: "domestic", label: "Domestic" },
  { key: "international", label: "International" },
] as const;
type RegionFilter = (typeof REGION_FILTERS)[number]["key"];

function regionOf(preview: FlightPreview): RegionFilter | null {
  const itin = preview.cheapest?.itineraries[0];
  const first = itin?.segments[0];
  const last = itin?.segments[itin.segments.length - 1];
  if (!first?.from_country || !last?.to_country) return null;
  return first.from_country === last.to_country ? "domestic" : "international";
}

/** Builds the renderable preview list from the raw rows the Popular
 * Searches page already fetched — pure data shaping (labels/filtering/
 * href-building/personalization ordering), no network of its own. */
function flightPreviewsFrom(routes: PopularFlightRoute[], tenantHref: (path: string) => string): FlightPreview[] {
  const today = todayYmd();
  const departure = addDaysYmd(today, DEFAULT_DEPARTURE_OFFSET);
  const ret = addDaysYmd(today, DEFAULT_RETURN_OFFSET);
  const recentCodes = getRecentPlaces().map((p) => p.iata_code.toUpperCase());
  return routes
    .map((r): FlightPreview | null => {
      const origin = cleanLabel(r.origin);
      const destination = cleanLabel(r.destination);
      if (!origin || !destination) return null;
      const qs = new URLSearchParams({ origin, destination, departure_date: departure, return_date: ret, adults: "1" });
      return {
        route: { origin, destination, searches: r.searches, trending: r.trending, price_change_pct: r.price_change_pct },
        cheapest: r.cheapest,
        href: tenantHref(`/flights?${qs.toString()}`),
      };
    })
    .filter((p): p is FlightPreview => p !== null)
    .slice(0, MAX_PREVIEW_CARDS)
    // Routes matching a place this traveler recently searched from float
    // to the front — everything else keeps its popularity order.
    .sort((a, b) => Number(matchesRecentOrigin(b.route.origin, recentCodes)) - Number(matchesRecentOrigin(a.route.origin, recentCodes)));
}

export function PopularFlightsCarousel({ routes }: { routes: PopularFlightRoute[] | null }) {
  const tenant = useTenant();
  const [region, setRegion] = useState<RegionFilter>("all");
  const [alertTarget, setAlertTarget] = useState<PriceAlertTarget | null>(null);

  const previews = routes === null ? null : flightPreviewsFrom(routes, tenant.href);

  if (previews && previews.length === 0) return null;

  const filtered = previews === null ? null : region === "all" ? previews : previews.filter((p) => regionOf(p) === region);

  return (
    <div>
      {previews !== null && previews.some((p) => regionOf(p) !== null) && (
        <div className="mb-3 flex gap-1.5">
          {REGION_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setRegion(f.key)}
              aria-pressed={region === f.key}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                region === f.key ? "border-brand bg-brand text-brand-foreground" : "border-border text-muted hover:border-brand/40"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
      {filtered === null ? (
        <CardSkeletonRow />
      ) : (
        <AutoCarousel
          items={filtered}
          keyFor={(p) => `${p.route.origin}-${p.route.destination}`}
          renderItem={(p) => (
            <FlightPreviewCard
              preview={p}
              onNotify={() =>
                setAlertTarget({
                  kind: "flight", origin: p.route.origin, destination: p.route.destination,
                  label: `${p.route.origin} → ${p.route.destination}`,
                  observedPrice: p.cheapest ? toAmount(p.cheapest.price) : null,
                  currency: p.cheapest?.currency ?? "USD",
                })
              }
            />
          )}
        />
      )}
      <PriceAlertModal target={alertTarget} onClose={() => setAlertTarget(null)} />
    </div>
  );
}

interface HotelCityMeta {
  city: string;
  searches: number;
  trending: boolean;
  price_change_pct: number | null;
}

interface HotelPreview {
  city: HotelCityMeta;
  cheapest: HotelOfferOption | null;
  href: string;
}

function HotelThumb({ photoUrl, name }: { photoUrl?: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (photoUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain
      <img src={photoUrl} alt={name} loading="lazy" decoding="async" className="h-40 w-full object-cover transition duration-500 group-hover:scale-105" onError={() => setFailed(true)} />
    );
  }
  return (
    <div className="flex h-40 w-full items-center justify-center bg-linear-to-br from-[#1f0d44] via-[#5a1a62] to-[#c2316f] text-white/80">
      <BedDouble className="h-8 w-8" />
    </div>
  );
}

function HotelPreviewCard({ preview, onNotify }: { preview: HotelPreview; onNotify: () => void }) {
  const fmtPrice = useFormatPrice();
  const { city, cheapest, href } = preview;
  const amount = cheapest ? toAmount(cheapest.price) : null;
  const rating = cheapest ? hotelRating(cheapest.rating) : null;

  return (
    <Link href={href} className="group relative flex h-full w-64 shrink-0 snap-start flex-col overflow-hidden rounded-3xl border border-border bg-surface shadow-sm transition duration-300 hover:-translate-y-1 hover:border-brand/40 hover:shadow-xl hover:shadow-brand/15 sm:w-72">
      <div className="relative overflow-hidden">
        <HotelThumb photoUrl={cheapest?.photo_url} name={cheapest?.name ?? city.city} />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-linear-to-t from-[#0f0824]/70 via-transparent to-transparent" />
        <NotifyButton onClick={onNotify} />
        <span className="absolute bottom-3 left-4 rounded-full bg-white/90 px-3 py-1 text-[11px] font-bold text-[#1a1424] backdrop-blur">{city.city}</span>
      </div>
      <div className="flex flex-1 flex-col p-5">
        <p className="truncate text-sm font-bold" title={cheapest?.name ?? city.city}>{cheapest?.name ?? city.city}</p>
        <div className="mt-2">
          <StatsBadges searches={city.searches} trending={city.trending} priceChangePct={city.price_change_pct} />
        </div>
        <div className="mt-auto flex items-end justify-between pt-4">
          <div>
            {amount !== null ? (
              <>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">From</p>
                <p className="font-display text-3xl tabular-nums leading-none">{fmtPrice(amount, cheapest?.currency ?? "USD")}</p>
              </>
            ) : (
              <p className="max-w-[9rem] text-xs leading-snug text-muted">Live rates appear when you search this city</p>
            )}
          </div>
          {rating !== null && (
            <span className="flex items-center gap-1 rounded-full bg-foreground/5 px-2.5 py-1 text-xs font-semibold">
              <Star className="h-3.5 w-3.5 fill-warning text-warning" />
              {rating.toFixed(1)}
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}

function hotelPreviewsFrom(cities: PopularHotelCity[], tenantHref: (path: string) => string): HotelPreview[] {
  const today = todayYmd();
  const checkIn = addDaysYmd(today, DEFAULT_DEPARTURE_OFFSET);
  const checkOut = addDaysYmd(checkIn, DEFAULT_HOTEL_STAY_NIGHTS);
  return cities
    .map((h): HotelPreview | null => {
      const city = cleanLabel(h.city);
      if (!city) return null;
      const qs = new URLSearchParams({ city, check_in: checkIn, check_out: checkOut, adults: "2" });
      return {
        city: { city, searches: h.searches, trending: h.trending, price_change_pct: h.price_change_pct },
        cheapest: h.cheapest,
        href: tenantHref(`/hotels?${qs.toString()}`),
      };
    })
    .filter((p): p is HotelPreview => p !== null)
    .slice(0, MAX_PREVIEW_CARDS);
}

export function PopularHotelsCarousel({ cities }: { cities: PopularHotelCity[] | null }) {
  const tenant = useTenant();
  const [alertTarget, setAlertTarget] = useState<PriceAlertTarget | null>(null);

  const previews = cities === null ? null : hotelPreviewsFrom(cities, tenant.href);

  if (previews && previews.length === 0) return null;

  return (
    <div>
      {previews === null ? (
        <CardSkeletonRow />
      ) : (
        <AutoCarousel
          items={previews}
          keyFor={(p) => p.city.city}
          renderItem={(p) => (
            <HotelPreviewCard
              preview={p}
              onNotify={() =>
                setAlertTarget({
                  kind: "hotel", city: p.city.city, label: p.city.city,
                  observedPrice: p.cheapest ? toAmount(p.cheapest.price) : null,
                  currency: p.cheapest?.currency ?? "USD",
                })
              }
            />
          )}
        />
      )}
      <PriceAlertModal target={alertTarget} onClose={() => setAlertTarget(null)} />
    </div>
  );
}

/** A compact row in the map's sidebar list — same info as the map popup,
 * laid out for scanning several destinations at once rather than
 * clicking through pins one at a time. Hovering/clicking syncs the map
 * (see PopularDestinationsMapSection's selectedId). */
function DestinationListRow({ pin, selected, onHover, onSelect }: { pin: DestinationPin; selected: boolean; onHover: () => void; onSelect: () => void }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(pin.price);
  const rating = pin.reviewScore ?? (pin.rating ? Number.parseFloat(pin.rating) : null);

  return (
    <button
      type="button"
      onMouseEnter={onHover}
      onFocus={onHover}
      onClick={onSelect}
      className={`flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition ${
        selected ? "border-brand bg-brand/5" : "border-transparent hover:border-border hover:bg-foreground/4"
      }`}
    >
      <span className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-brand/10">
        {pin.photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain
          <img src={pin.photoUrl} alt={pin.city} loading="lazy" decoding="async" className="h-full w-full object-cover" />
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold">{pin.city}</span>
          {pin.trending && <Flame className="h-3 w-3 shrink-0 text-warning" />}
        </span>
        <span className="flex items-center gap-2 text-xs text-muted">
          {amount !== null && <span className="font-semibold tabular-nums text-foreground">{fmtPrice(amount, pin.currency || "USD")}</span>}
          {rating !== null && Number.isFinite(rating) && (
            <span className="flex items-center gap-0.5">
              <Star className="h-3 w-3 fill-warning text-warning" />
              {rating.toFixed(1)}
            </span>
          )}
          <span>{pin.searches} searched</span>
        </span>
      </span>
    </button>
  );
}

/** Every popular hotel preview with usable coordinates, for the "Popular
 * destinations" world map — reuses the SAME `cities` data (and therefore
 * the same already-fetched `cheapest` hotel) as PopularHotelsCarousel
 * rather than searching again: these two used to run independent,
 * identically-keyed live hotel searches that could race each other on a
 * cold cache, each paying for the same lookup. */
function pinsFrom(cities: PopularHotelCity[], tenantHref: (path: string) => string): DestinationPin[] {
  const today = todayYmd();
  const checkIn = addDaysYmd(today, DEFAULT_DEPARTURE_OFFSET);
  const checkOut = addDaysYmd(checkIn, DEFAULT_HOTEL_STAY_NIGHTS);
  return cities
    .map((h): DestinationPin | null => {
      const city = cleanLabel(h.city);
      const hotel = h.cheapest;
      if (!city || !hotel || hotel.latitude == null || hotel.longitude == null) return null;
      const qs = new URLSearchParams({ city, check_in: checkIn, check_out: checkOut, adults: "2" });
      return {
        id: city, city, hotelName: hotel.name,
        price: hotel.price, currency: hotel.currency,
        latitude: hotel.latitude, longitude: hotel.longitude,
        href: tenantHref(`/hotels?${qs.toString()}`),
        rating: hotel.rating ?? null, reviewScore: hotel.review_score ?? null, reviewCount: hotel.review_count ?? null,
        address: hotel.address ?? null, amenities: hotel.amenities ?? [], photoUrl: hotel.photo_url ?? null,
        searches: h.searches, trending: h.trending, priceChangePct: h.price_change_pct,
      };
    })
    .filter((p): p is DestinationPin => p !== null)
    .slice(0, MAX_PREVIEW_CARDS);
}

export function PopularDestinationsMapSection({ cities }: { cities: PopularHotelCity[] | null }) {
  const tenant = useTenant();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Bumps a destination to the top of the sidebar stack — set from a MAP
  // pin hover/click (and from an explicit list click), but deliberately
  // NOT from merely hovering a list row: reordering the list out from
  // under the cursor the moment it's hovered would make the row jump away
  // before it can be read or clicked.
  const [recentId, setRecentId] = useState<string | null>(null);

  const pins = cities === null ? null : pinsFrom(cities, tenant.href);
  const orderedPins = useMemo(() => {
    if (!pins || !recentId) return pins;
    const index = pins.findIndex((p) => p.id === recentId);
    if (index <= 0) return pins;
    const rest = [...pins];
    const [recent] = rest.splice(index, 1);
    return [recent, ...rest];
  }, [pins, recentId]);

  // Unlike the other three carousels (which only need a route/city NAME to
  // show something), a map pin needs real latitude/longitude — data that's
  // only available from a genuine hotel search result, never the mock
  // fallback used while Duffel Stays access is pending (see
  // app/tools/hotels.py). So this section empties out far more easily
  // than the others in that situation, and showing its header with
  // nothing underneath reads as broken rather than "nothing to show yet"
  // — the caller (the Popular Searches page) renders this section's own
  // header alongside it (not above it, unconditionally) for exactly this
  // reason, so both disappear together.
  if (pins && pins.length === 0) return null;

  return (
    <div>
      <PopularSectionTitle icon={Map} title="Popular destinations" subtitle="Where travelers are heading, on the map" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="h-72 overflow-hidden rounded-3xl border border-border shadow-sm sm:h-96">
        {pins === null ? (
          <div className="h-full w-full animate-pulse bg-foreground/4" />
        ) : (
          <PopularDestinationsMapLazy
            pins={pins}
            selectedId={selectedId}
            onSelect={(id) => {
              setSelectedId(id);
              setRecentId(id);
            }}
            onHover={(id) => {
              setSelectedId(id);
              setRecentId(id);
            }}
            className="h-full w-full"
          />
        )}
      </div>
      <div className="max-h-72 space-y-1 overflow-y-auto rounded-3xl border border-border bg-surface p-2.5 shadow-sm sm:max-h-96">
        {orderedPins === null
          ? [0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-foreground/4" />)
          : orderedPins.map((pin) => (
              <DestinationListRow
                key={pin.id}
                pin={pin}
                selected={pin.id === selectedId}
                onHover={() => setSelectedId(pin.id)}
                onSelect={() => {
                  setSelectedId(pin.id);
                  setRecentId(pin.id);
                }}
              />
            ))}
      </div>
      </div>
    </div>
  );
}

interface TripPreview {
  origin: string;
  destination: string;
  meta: FlightRouteMeta;
  combo: PopularTripDestination["combo"];
  href: string;
}

function TripPreviewCard({ preview }: { preview: TripPreview }) {
  const fmtPrice = useFormatPrice();
  const { origin, destination, meta, combo, href } = preview;
  const amount = combo?.total_price ?? null;
  const flight = combo?.flight;
  const hotel = combo?.hotel;
  const first = flight?.itineraries[0]?.segments[0];
  const minutes = flight ? flight.itineraries.reduce((s, i) => s + isoDurationMinutes(i.duration), 0) : 0;
  const stops = flight ? Math.max(0, (flight.itineraries[0]?.segments.length ?? 1) - 1) : null;
  const nights = DEFAULT_RETURN_OFFSET - DEFAULT_DEPARTURE_OFFSET;
  const flightAmount = flight ? toAmount(flight.price) : null;
  const hotelAmount = hotel ? toAmount(hotel.price) : null;

  return (
    <Link
      href={href}
      className="group relative isolate flex h-full w-72 shrink-0 snap-start flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#140a28] p-5 text-white shadow-sm transition duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-brand/25 sm:w-80"
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-linear-to-br from-[#1f0d44] via-[#4a1658] to-[#a8286a]" />
      <div aria-hidden className="pointer-events-none absolute -bottom-12 -right-10 -z-10 h-40 w-40 rounded-full bg-[#ffc98a]/25 blur-3xl" />
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/15 text-[#ffd9a0] ring-1 ring-white/20">
          <Sparkles className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display flex items-center gap-1.5 text-2xl leading-none">
            <span>{splitPlace(origin).code}</span>
            <span aria-hidden className="text-[#ffd9a0]">→</span>
            <span>{splitPlace(destination).code}</span>
          </p>
          <p className="mt-1.5 truncate text-xs text-white/85" title={`${origin} → ${destination}`}>
            {splitPlace(origin).name} → {splitPlace(destination).name}
          </p>
          <p className="truncate text-[11px] text-white/65">
            {flight ? `${formatMinutes(minutes)} · ${stops === 0 ? "Nonstop" : `${stops} stop${stops === 1 ? "" : "s"}`}` : "Flight + hotel"}
          </p>
        </div>
      </div>
      <div className="mt-3">
        <StatsBadges searches={meta.searches} trending={meta.trending} priceChangePct={meta.price_change_pct} onDark />
      </div>

      {(flight || hotel) && (
        <div className="mt-4 mb-4 space-y-2 border-t border-white/15 pt-3 text-xs">
          {flight && (
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-white/80">
                <CarrierMark code={first?.carrier ?? ""} logoUrl={first?.carrier_logo_url} name={first?.carrier_name} />
                <span className="truncate">{first?.carrier_name || "Flight"}</span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums">
                {flightAmount !== null ? fmtPrice(flightAmount, flight.currency) : "—"}
              </span>
            </div>
          )}
          {hotel && (
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-white/80">
                {hotel.name} · {nights} night{nights === 1 ? "" : "s"}
              </span>
              <span className="shrink-0 font-semibold tabular-nums">
                {hotelAmount !== null ? fmtPrice(hotelAmount, hotel.currency ?? "USD") : "—"}
              </span>
            </div>
          )}
        </div>
      )}

      <div className="mt-auto flex items-end justify-between gap-3 border-t border-white/15 pt-4">
        <div>
          {amount !== null ? (
            <>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-white/70">Combined from</p>
              <p className="font-display text-3xl tabular-nums leading-none">{fmtPrice(amount, combo?.currency ?? "USD")}</p>
            </>
          ) : (
            <p className="max-w-[9rem] text-xs leading-snug text-white/75">Flight and hotel prices appear in the planner</p>
          )}
        </div>
        <span className="inline-flex h-9 shrink-0 items-center rounded-full bg-white px-4 text-xs font-semibold text-[#1a1424] transition group-hover:bg-[#ffd9a0]">
          Plan with AI →
        </span>
      </div>
    </Link>
  );
}

function tripPreviewsFrom(trips: PopularTripDestination[], tenantHref: (path: string) => string): TripPreview[] {
  const today = todayYmd();
  const departure = addDaysYmd(today, DEFAULT_DEPARTURE_OFFSET);
  const ret = addDaysYmd(today, DEFAULT_RETURN_OFFSET);
  return trips
    .map((t): TripPreview | null => {
      const origin = cleanLabel(t.origin);
      const destination = cleanLabel(t.destination);
      if (!origin || !destination) return null;
      const prompt = `Plan a trip from ${origin} to ${destination}, departing ${departure} and returning ${ret}, for 1 adult`;
      return {
        origin, destination,
        meta: { origin, destination, searches: t.searches, trending: t.trending, price_change_pct: t.price_change_pct },
        combo: t.combo,
        href: tenantHref(plannerPath(prompt)),
      };
    })
    .filter((p): p is TripPreview => p !== null)
    .slice(0, MAX_PREVIEW_CARDS);
}

export function PopularTripsCarousel({ trips }: { trips: PopularTripDestination[] | null }) {
  const tenant = useTenant();
  const previews = trips === null ? null : tripPreviewsFrom(trips, tenant.href);

  if (previews && previews.length === 0) return null;

  return previews === null ? (
    <CardSkeletonRow />
  ) : (
    <AutoCarousel items={previews} keyFor={(p) => `${p.origin}-${p.destination}`} renderItem={(p) => <TripPreviewCard preview={p} />} />
  );
}
