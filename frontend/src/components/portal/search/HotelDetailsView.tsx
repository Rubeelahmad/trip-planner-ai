"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  BedDouble,
  Check,
  ChevronLeft,
  MapPin,
  MessageSquareWarning,
  Star,
  Users,
} from "lucide-react";
import { ApiError, type HotelOfferOption } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { Button, Card, EmptyState } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTenant } from "@/components/portal/TenantProvider";
import { formatPrice } from "@/lib/format";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { StarRating } from "@/components/portal/search/HotelCard";
import HotelMapLazy, { type MapPin as HotelMapPin } from "@/components/portal/search/HotelMapLazy";
import BookingModal from "@/components/portal/search/BookingModal";
import { readSelectedHotel } from "@/components/portal/search/detailStorage";
import { humanize, plural, toAmount, tripDate } from "@/components/portal/search/utils";

function distanceKm(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return R * 2 * Math.asin(Math.sqrt(h));
}

function SimilarHotelRow({ hotel, onSelect }: { hotel: HotelOfferOption; onSelect: () => void }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(hotel.price);
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-3 rounded-xl border border-border bg-surface p-3 text-left transition hover:border-brand/40 hover:shadow-sm"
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
      <span className="shrink-0 text-right text-sm font-bold tabular-nums">
        {amount === null ? "—" : fmtPrice(amount, hotel.currency || "USD")}
      </span>
    </button>
  );
}

export default function HotelDetailsView() {
  const tenant = useTenant();
  const fmtPrice = useFormatPrice();
  const [detail] = useState(() => readSelectedHotel(tenant.agencyKey));
  const [booking, setBooking] = useState(false);
  // Set when the server says the hotel's price moved (409): the new supplier
  // price is what the next attempt is checked against, and the customer's
  // total is shown only if the server sent one. Never retried automatically.
  const [priceChange, setPriceChange] = useState<{ supplier: string; currency: string; customer: string | null; customerCurrency: string | null } | null>(null);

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
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card>
          <EmptyState
            icon={MessageSquareWarning}
            title="No hotel selected"
            description="This page only works right after picking a hotel from the search results — head back and choose one."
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

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <Link
        href={tenant.href("/hotels")}
        className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to results
      </Link>

      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{hotel.name}</h1>
                <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
                  <MapPin className="h-4 w-4 shrink-0" />
                  {hotel.address || params.city}
                </p>
              </div>
              <StarRating rating={hotel.rating} />
            </div>
            {hotel.review_score != null && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-3 py-1 text-xs font-semibold text-brand">
                <Star className="h-3.5 w-3.5 fill-current" />
                {hotel.review_score.toFixed(1)} / 10
                {hotel.review_count != null && <span className="font-normal text-brand/80">· {plural(hotel.review_count, "review")}</span>}
              </p>
            )}
          </div>

          <HotelMapLazy pins={mapPins} selectedId={hotel.option_id} className="h-72 w-full sm:h-96" />

          {hotel.amenities && hotel.amenities.length > 0 && (
            <Card>
              <h2 className="text-sm font-semibold">What this place offers</h2>
              <ul className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {hotel.amenities.map((a) => (
                  <li key={a} className="flex items-center gap-2 text-sm text-foreground/85">
                    <Check className="h-3.5 w-3.5 shrink-0 text-success" />
                    {a}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <h2 className="text-sm font-semibold">Room</h2>
            <p className="mt-1.5 text-sm text-muted">{humanize(hotel.room_type) || "Room type on request"}</p>
          </Card>
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="space-y-4">
            <div>
              <p className="text-3xl font-bold tracking-tight tabular-nums">
                {amount === null ? "Price on request" : fmtPrice(amount, amountCurrency)}
              </p>
              <p className="text-xs text-muted">
                total for {plural(nights, "night")}
                {perNight !== null && nights > 1 && <> · ≈ {fmtPrice(Math.round(perNight), amountCurrency)}/night</>}
              </p>
              {awaitingCustomerPrice && (
                <p className="mt-1 text-xs font-medium text-warning">Price updated. The final total is confirmed at checkout.</p>
              )}
            </div>
            <div className="space-y-1.5 border-t border-border pt-3 text-sm">
              <p className="flex items-center justify-between">
                <span className="text-muted">Check-in</span>
                <span className="font-semibold">{tripDate(params.check_in)}</span>
              </p>
              <p className="flex items-center justify-between">
                <span className="text-muted">Check-out</span>
                <span className="font-semibold">{tripDate(params.check_out)}</span>
              </p>
              <p className="flex items-center justify-between">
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
                      // Re-stash with the newly-picked hotel as the focus,
                      // same results list — a lightweight "switch" without
                      // a fresh search.
                      if (!detail) return;
                      window.sessionStorage.setItem(
                        `ptt_hotel_selected:${tenant.agencyKey ?? "direct"}`,
                        JSON.stringify({ ...detail, hotel: h })
                      );
                      window.location.reload();
                    }}
                  />
                ))}
              </div>
            </div>
          )}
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
