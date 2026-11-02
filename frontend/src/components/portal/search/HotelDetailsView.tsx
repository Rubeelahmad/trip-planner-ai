"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import clsx from "clsx";
import {
  BedDouble,
  Bell,
  Building2,
  CalendarCheck,
  CalendarX,
  Car,
  Check,
  ChevronLeft,
  Coffee,
  CreditCard,
  Dumbbell,
  Mail,
  MapPin,
  MessageSquareWarning,
  Phone,
  Plane,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  Utensils,
  Waves,
  Wifi,
  Wind,
  Wine,
  type LucideIcon,
} from "lucide-react";
import { ApiError, type HotelOfferOption } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { useMutation } from "@/lib/useApi";
import { Button, Card, EmptyState, Skeleton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTenant } from "@/components/portal/TenantProvider";
import { formatPrice } from "@/lib/format";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { StarRating, boardLabel, cancellationLabel } from "@/components/portal/search/HotelCard";
import { HotelGallery } from "@/components/portal/search/HotelMedia";
import HotelMapLazy, { type MapPin as HotelMapPin } from "@/components/portal/search/HotelMapLazy";
import BookingModal from "@/components/portal/search/BookingModal";
import { hotelDetailsPath, readSelectedHotel, stashSelectedHotel, type SelectedHotelDetail } from "@/components/portal/search/detailStorage";
import { daysBetween, humanize, isValidYmd, plural, toAmount, tripDate } from "@/components/portal/search/utils";

function distanceKm(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return R * 2 * Math.asin(Math.sqrt(h));
}

/** An icon for an amenity, picked from its wording; a tick when nothing fits. */
function amenityIcon(label: string): LucideIcon {
  const t = label.toLowerCase();
  if (/wi-?fi|internet/.test(t)) return Wifi;
  if (/pool|beach|swim/.test(t)) return Waves;
  if (/spa|massage|sauna/.test(t)) return Sparkles;
  if (/breakfast|coffee/.test(t)) return Coffee;
  if (/gym|fitness/.test(t)) return Dumbbell;
  if (/parking|valet|car/.test(t)) return Car;
  if (/air.?condition|a\/c/.test(t)) return Wind;
  if (/restaurant|dining|kitchen/.test(t)) return Utensils;
  if (/bar|lounge/.test(t)) return Wine;
  if (/shuttle|airport/.test(t)) return Plane;
  if (/front desk|concierge|room service|reception/.test(t)) return Bell;
  return Check;
}

const PAYMENT_LABELS: Record<string, string> = {
  pay_now: "Pay now, when you book",
  guarantee: "Pay at the property (card held to guarantee)",
  deposit: "Part now, the rest at the property",
};

function bedsLabel(beds: { type: string; count: number }[] | undefined): string | null {
  if (!beds || beds.length === 0) return null;
  return beds.map((b) => `${b.count} ${humanize(b.type)?.toLowerCase() ?? b.type} bed${b.count === 1 ? "" : "s"}`).join(" + ");
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-4 shadow-sm sm:p-5">
      <h2 className="text-base font-bold tracking-tight">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Fact({ icon: Icon, label, value, hint }: { icon: LucideIcon; label: string; value: string; hint?: string | null }) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-surface p-3">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
        <Icon className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
        {label}
      </p>
      <p className="mt-1 truncate text-sm font-bold">{value}</p>
      {hint && <p className="truncate text-xs text-muted">{hint}</p>}
    </div>
  );
}

function SimilarHotelRow({ hotel, onSelect }: { hotel: HotelOfferOption; onSelect: () => void }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(hotel.price);
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-3 rounded-xl border border-border bg-surface p-3 text-start transition hover:border-brand/40 hover:shadow-sm"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
        <BedDouble className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{hotel.name}</span>
        <span className="mt-0.5 block text-xs text-muted">
          <StarRating rating={hotel.rating} />
        </span>
      </span>
      <span className="shrink-0 text-end text-sm font-bold tabular-nums">
        {amount === null ? "—" : fmtPrice(amount, hotel.currency || "USD")}
      </span>
    </button>
  );
}

function PageSkeleton() {
  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-8 sm:px-6" aria-busy>
      <Skeleton className="h-5 w-32" />
      <Skeleton className="aspect-4/3 w-full rounded-2xl sm:aspect-21/9" />
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-40 w-full rounded-2xl" />
    </div>
  );
}

export default function HotelDetailsView() {
  const tenant = useTenant();
  const fmtPrice = useFormatPrice();
  const sp = useSearchParams();
  const wantedId = sp.get("hotel");
  const [detail, setDetail] = useState<SelectedHotelDetail | null>(() => {
    const stashed = readSelectedHotel(tenant.agencyKey);
    return stashed && (!wantedId || stashed.hotel.hotel_id === wantedId) ? stashed : null;
  });
  const [loadFailed, setLoadFailed] = useState(false);
  const reload = useMutation(publicApi.searchHotels);
  const [booking, setBooking] = useState(false);
  const [showAllText, setShowAllText] = useState(false);
  // Set when the server says the hotel's price moved (409): the new supplier
  // price is what the next attempt is checked against, and the customer's
  // total is shown only if the server sent one. Never retried automatically.
  const [priceChange, setPriceChange] = useState<{ supplier: string; currency: string; customer: string | null; customerCurrency: string | null } | null>(null);

  // Opened from a shared link or after a reload (no hand-off in this tab): run the same search again and pick the hotel by id.
  useEffect(() => {
    if (detail || !wantedId) return;
    const city = sp.get("city")?.trim();
    const checkIn = sp.get("check_in") ?? "";
    const checkOut = sp.get("check_out") ?? "";
    const adults = Math.min(9, Math.max(1, Number(sp.get("adults")) || 1));
    if (!city || !isValidYmd(checkIn) || !isValidYmd(checkOut) || checkOut <= checkIn) {
      const timer = setTimeout(() => setLoadFailed(true), 0);
      return () => clearTimeout(timer);
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await reload.run({ city, check_in: checkIn, check_out: checkOut, adults });
      if (cancelled) return;
      const hotel = result?.options.find((h) => h.hotel_id === wantedId);
      if (!result || !hotel) {
        setLoadFailed(true);
        return;
      }
      const next: SelectedHotelDetail = {
        params: { city, check_in: checkIn, check_out: checkOut, adults },
        hotel,
        allHotels: result.options,
        nights: result.nights || daysBetween(checkIn, checkOut),
      };
      stashSelectedHotel(tenant.agencyKey, next);
      setDetail(next);
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedId, detail]);

  const similar = useMemo(() => {
    if (!detail) return [];
    const { hotel, allHotels } = detail;
    const hasCoords = Number.isFinite(hotel.latitude) && Number.isFinite(hotel.longitude);
    return allHotels
      .filter((h) => h.option_id !== hotel.option_id)
      .map((h) => ({
        hotel: h,
        distance:
          hasCoords && Number.isFinite(h.latitude) && Number.isFinite(h.longitude)
            ? distanceKm(hotel as { latitude: number; longitude: number }, h as { latitude: number; longitude: number })
            : null,
      }))
      .sort((a, b) => {
        if (a.distance !== null && b.distance !== null) return a.distance - b.distance;
        return (toAmount(a.hotel.price) ?? Infinity) - (toAmount(b.hotel.price) ?? Infinity);
      })
      .slice(0, 4)
      .map((x) => x.hotel);
  }, [detail]);

  if (!detail) {
    if (wantedId && !loadFailed) return <PageSkeleton />;
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card>
          <EmptyState
            icon={MessageSquareWarning}
            title={wantedId ? "We couldn't load this hotel" : "No hotel selected"}
            description={
              wantedId
                ? "The hotel may no longer be available for those dates. Search again to see current options."
                : "Pick a hotel from the search results to see its details."
            }
            action={
              <Link href={tenant.href("/hotels")}>
                <Button icon={ChevronLeft}>Back to hotel search</Button>
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  const { hotel, params, nights } = detail;
  const info = hotel.detail;
  const room = info?.room;
  const cancel = cancellationLabel(room?.cancellation);
  const board = boardLabel(room?.board_type);
  const photos = [hotel.photo_url, ...(info?.photos ?? []).map((p) => p.url)].filter((u, i, all): u is string => !!u && all.indexOf(u) === i);
  const sample = hotel.hotel_id?.startsWith("MOCK") ?? false;
  const amenityList = info?.amenities?.length ? info.amenities.map((a) => a.description) : hotel.amenities ?? [];
  const addressLine = [info?.address?.line_one ?? hotel.address, info?.address?.city, info?.address?.region].filter(Boolean).join(", ") || params.city;
  const description = info?.description ?? null;
  const longText = (description?.length ?? 0) > 230;

  // What the customer is charged = the booking modal's price (customer_price:
  // supplier + commissions, tax and fee). The supplier price is only the
  // fallback and what the server re-checks (total_amount).
  const supplierPrice = priceChange?.supplier ?? hotel.price;
  const supplierCurrency = priceChange?.currency ?? (hotel.currency || "USD");
  const customerPrice = priceChange ? priceChange.customer : hotel.customer_price ?? null;
  const customerCurrency = (priceChange ? priceChange.customerCurrency : hotel.customer_currency) || supplierCurrency;
  const awaitingCustomerPrice = priceChange !== null && priceChange.customer === null;
  const amount = toAmount(customerPrice) ?? toAmount(supplierPrice);
  const amountCurrency = toAmount(customerPrice) !== null ? customerCurrency : supplierCurrency;
  const perNight = amount !== null && nights > 0 ? amount / nights : null;
  const mapPins: HotelMapPin[] = [hotel, ...similar]
    .filter((h): h is HotelOfferOption & { latitude: number; longitude: number } => Number.isFinite(h.latitude) && Number.isFinite(h.longitude))
    .map((h) => ({ id: h.option_id, name: h.name, price: h.price, currency: h.currency, latitude: h.latitude, longitude: h.longitude }));
  const priceLine = amount === null ? "Price on request" : fmtPrice(amount, amountCurrency);

  return (
    <div className="mx-auto max-w-6xl px-4 pb-28 pt-6 sm:px-6 sm:pt-8 lg:pb-10">
      <Link href={tenant.href("/hotels")} className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand">
        <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
        Back to results
      </Link>

      <div className="mt-4">
        <HotelGallery name={hotel.name} seed={hotel.hotel_id || hotel.name} photos={photos} sample={sample} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          <div>
            {(info?.chain || info?.brand) && (
              <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                <Building2 className="h-3.5 w-3.5" aria-hidden />
                {[info?.brand, info?.chain].filter(Boolean).join(" · ")}
              </p>
            )}
            <h1 className="font-display text-3xl font-normal leading-tight tracking-tight text-balance sm:text-4xl">{hotel.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
              <StarRating rating={hotel.rating} />
              {hotel.review_score != null && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-3 py-1 text-xs font-semibold text-brand">
                  <Star className="h-3.5 w-3.5 fill-current" />
                  {hotel.review_score.toFixed(1)} / 10
                  {hotel.review_count != null && <span className="font-normal text-brand/80">· {plural(hotel.review_count, "review")}</span>}
                </span>
              )}
            </div>
            <p className="mt-3 flex items-start gap-1.5 text-sm text-muted">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>{addressLine}</span>
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Fact icon={CalendarCheck} label="Check-in" value={tripDate(params.check_in)} hint={info?.check_in_after ? `from ${info.check_in_after}` : null} />
            <Fact icon={CalendarX} label="Check-out" value={tripDate(params.check_out)} hint={info?.check_out_before ? `until ${info.check_out_before}` : null} />
            <Fact icon={BedDouble} label="Stay" value={plural(nights, "night")} />
            <Fact icon={Users} label="Guests" value={String(params.adults)} />
          </div>

          {description && (
            <Section title="About this place">
              <p className={clsx("whitespace-pre-line text-sm leading-relaxed text-foreground/85", longText && !showAllText && "line-clamp-4")}>{description}</p>
              {longText && (
                <button type="button" onClick={() => setShowAllText((v) => !v)} className="mt-2 text-sm font-semibold text-brand hover:underline">
                  {showAllText ? "Show less" : "Read more"}
                </button>
              )}
            </Section>
          )}

          <Section title="Your room">
            {room ? (
              <div className="space-y-3">
                <div>
                  <p className="text-base font-semibold">{room.name}</p>
                  {bedsLabel(room.beds) && <p className="mt-0.5 text-sm text-muted">{bedsLabel(room.beds)}</p>}
                </div>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {board && (
                    <li className="flex items-center gap-2 text-sm">
                      <Coffee className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                      {board}
                    </li>
                  )}
                  {cancel && (
                    <li className={clsx("flex items-center gap-2 text-sm font-medium", cancel.free ? "text-success" : "text-foreground/80")}>
                      <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
                      {cancel.text}
                    </li>
                  )}
                  {room.payment_type && (
                    <li className="flex items-center gap-2 text-sm">
                      <CreditCard className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                      {PAYMENT_LABELS[room.payment_type] ?? humanize(room.payment_type)}
                    </li>
                  )}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-muted">
                {humanize(hotel.room_type) ? `${humanize(hotel.room_type)} room. ` : ""}
                The exact room, bed type and cancellation terms are confirmed before you pay.
              </p>
            )}
          </Section>

          {amenityList.length > 0 && (
            <Section title="What this place offers">
              <ul className="grid grid-cols-1 gap-x-4 gap-y-3 min-[420px]:grid-cols-2 sm:grid-cols-3">
                {amenityList.map((a) => {
                  const Icon = amenityIcon(a);
                  return (
                    <li key={a} className="flex items-center gap-2.5 text-sm text-foreground/85">
                      <Icon className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                      {a}
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}

          <Section title="Location">
            <p className="mb-3 flex items-start gap-1.5 text-sm text-muted">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {[addressLine, info?.address?.postal_code, info?.address?.country_code].filter(Boolean).join(" · ")}
            </p>
            <HotelMapLazy pins={mapPins} selectedId={hotel.option_id} className="h-64 w-full overflow-hidden rounded-xl sm:h-80" />
          </Section>

          <Section title="Good to know">
            <ul className="space-y-2.5 text-sm">
              <li className="flex items-start gap-2.5">
                <CalendarCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                <span>
                  <span className="font-semibold">Check-in</span>{" "}
                  {info?.check_in_after ? `from ${info.check_in_after}${info.check_in_before ? ` until ${info.check_in_before}` : ""}` : "time confirmed with your booking"}
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <CalendarX className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                <span>
                  <span className="font-semibold">Check-out</span>{" "}
                  {info?.check_out_before ? `before ${info.check_out_before}` : "time confirmed with your booking"}
                </span>
              </li>
              {cancel && (
                <li className="flex items-start gap-2.5">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  <span>
                    <span className="font-semibold">Cancellation</span> {cancel.text}
                    {room?.cancellation?.free_until && cancel.free && ` (until ${room.cancellation.free_until.slice(11, 16)} local time)`}
                  </span>
                </li>
              )}
              {info?.phone && (
                <li className="flex items-start gap-2.5">
                  <Phone className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  <span>
                    <span className="font-semibold">Phone</span> <a href={`tel:${info.phone.replace(/\s+/g, "")}`} className="text-brand hover:underline">{info.phone}</a>
                  </span>
                </li>
              )}
              {info?.email && (
                <li className="flex items-start gap-2.5">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  <span>
                    <span className="font-semibold">Email</span> <a href={`mailto:${info.email}`} className="break-all text-brand hover:underline">{info.email}</a>
                  </span>
                </li>
              )}
            </ul>
            {sample && <p className="mt-3 rounded-lg bg-foreground/5 px-3 py-2 text-xs text-muted">Sample hotel for demonstration: details like these come from the hotel supplier once live hotel data is connected.</p>}
          </Section>
        </div>

        <aside className="min-w-0 space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="space-y-4">
            <div>
              <p className="text-3xl font-bold tracking-tight tabular-nums">{priceLine}</p>
              <p className="text-xs text-muted">
                total for {plural(nights, "night")}
                {perNight !== null && nights > 1 && <> · ≈ {fmtPrice(Math.round(perNight), amountCurrency)}/night</>}
              </p>
              {awaitingCustomerPrice && (
                <p className="mt-1 text-xs font-medium text-warning">Price updated. The final total is confirmed at checkout.</p>
              )}
              {cancel && <p className={clsx("mt-2 text-xs font-semibold", cancel.free ? "text-success" : "text-muted")}>{cancel.text}</p>}
            </div>
            <div className="space-y-1.5 border-t border-border pt-3 text-sm">
              <p className="flex items-center justify-between gap-3">
                <span className="text-muted">Check-in</span>
                <span className="font-semibold">{tripDate(params.check_in)}</span>
              </p>
              <p className="flex items-center justify-between gap-3">
                <span className="text-muted">Check-out</span>
                <span className="font-semibold">{tripDate(params.check_out)}</span>
              </p>
              <p className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1 text-muted">
                  <Users className="h-3.5 w-3.5" /> Guests
                </span>
                <span className="font-semibold">{params.adults}</span>
              </p>
            </div>
            <Button className="w-full" disabled={amount === null} onClick={() => setBooking(true)}>
              Book now
            </Button>
          </Card>

          {similar.length > 0 && (
            <div>
              <h2 className="mb-2 px-1 text-sm font-semibold">Similar hotels nearby</h2>
              <div className="space-y-2">
                {similar.map((h) => (
                  <SimilarHotelRow
                    key={h.option_id}
                    hotel={h}
                    onSelect={() => {
                      // Same search, another hotel in focus: hand it off and open its own address.
                      stashSelectedHotel(tenant.agencyKey, { ...detail, hotel: h });
                      window.location.assign(tenant.href(hotelDetailsPath(params, h.hotel_id)));
                    }}
                  />
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* phones: the price and the booking button stay in reach while reading */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_24px_-12px_rgba(0,0,0,0.25)] backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="truncate text-lg font-bold leading-tight tabular-nums">{priceLine}</p>
            <p className="truncate text-xs text-muted">total for {plural(nights, "night")}</p>
          </div>
          <Button className="shrink-0 px-6" disabled={amount === null} onClick={() => setBooking(true)}>
            Book now
          </Button>
        </div>
      </div>

      {booking && amount !== null && (
        <BookingModal
          summary={`${hotel.name} · ${plural(nights, "night")} · ${params.city}`}
          // Deliberately the raw formatPrice, not the converted fmtPrice —
          // this is the actual Stripe checkout amount, which must always
          // show the real currency being charged.
          priceLabel={awaitingCustomerPrice ? "the updated price" : formatPrice(amount, amountCurrency)}
          testModeNote={
            hotel.hotel_id?.startsWith("MOCK")
              ? "This is sample/demo hotel data — no real room will be reserved."
              : undefined
          }
          onClose={() => setBooking(false)}
          onSubmit={(contact) =>
            publicApi.bookHotel({
              ...contact,
              hotel_name: hotel.name,
              city: params.city,
              check_in: params.check_in,
              check_out: params.check_out,
              adults: params.adults,
              hotel_id: hotel.hotel_id,
              // The supplier price, which the server re-checks against the
              // provider; the customer-facing total is built server-side.
              total_amount: supplierPrice || "0",
              currency: supplierCurrency,
            }).catch((err) => {
              if (err instanceof ApiError && err.status === 409 && err.data) {
                const newAmount = err.data.new_total_amount;
                const newCurrency = err.data.new_currency;
                if (typeof newAmount === "string" && typeof newCurrency === "string") {
                  const newCustomer = err.data.new_customer_amount;
                  const newCustomerCurrency = err.data.new_customer_currency;
                  const hasCustomer = typeof newCustomer === "string";
                  const customerCur = typeof newCustomerCurrency === "string" ? newCustomerCurrency : newCurrency;
                  setPriceChange({
                    supplier: newAmount,
                    currency: newCurrency,
                    customer: hasCustomer ? newCustomer : null,
                    customerCurrency: hasCustomer ? customerCur : null,
                  });
                  toast.error(
                    hasCustomer
                      ? `The hotel's price changed to ${formatPrice(newCustomer, customerCur)}. Please review it, then confirm to continue.`
                      : "The hotel's price changed. Please review the updated price, then confirm to continue."
                  );
                  throw err;
                }
              }
              toast.error(err instanceof ApiError && (err.status === 410 || err.status === 503) ? err.message : "Could not start checkout — please try again.");
              throw err;
            })
          }
        />
      )}
    </div>
  );
}
