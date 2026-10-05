"use client";

import {
  BadgeInfo,
  Building2,
  CheckCircle2,
  CloudSun,
  Pencil,
  Plane,
  Star,
  Wallet,
} from "lucide-react";
import type {
  BudgetResult,
  FlightOfferOption,
  FlightsResult,
  HotelOfferOption,
  HotelsResult,
  WeatherResult,
} from "@/lib/api";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

function Section({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
      <div className="mb-4 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/10 text-brand">
          {icon}
        </div>
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      {children}
    </div>
  );
}

function MockNotice({ note }: { note: string }) {
  return (
    <div className="mb-3 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-xs text-warning">
      <BadgeInfo className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{note}</span>
    </div>
  );
}

export function formatDuration(iso: string): string {
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  if (!match) return iso;
  const h = match[1] ? `${match[1]}h` : "";
  const m = match[2] ? `${match[2]}m` : "";
  return [h, m].filter(Boolean).join(" ") || iso;
}

export function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function FlightsSection({ result }: { result: FlightsResult }) {
  const { t } = useLanguage();
  const offers = result.offers ?? result.mock?.offers ?? [];

  return (
    <Section icon={<Plane className="h-4 w-4" />} title={t("results.flightOptions")}>
      {result.mock?.note && <MockNotice note={result.mock.note} />}
      {result.error && !result.mock && (
        <p className="text-sm text-danger">{result.error}</p>
      )}
      {offers.length === 0 && !result.error ? (
        <p className="text-sm text-muted">{t("results.noFlightOffers")}</p>
      ) : (
        <ul className="space-y-3">
          {offers.map((offer, i) => (
            <li
              key={i}
              className="rounded-xl border border-border p-3.5 transition hover:border-brand/50"
            >
              <div className="flex items-center justify-between">
                <span className="text-lg font-semibold">
                  {offer.currency} {offer.price}
                </span>
                <span className="rounded-full bg-background px-2.5 py-1 text-xs text-muted">
                  {offer.itineraries.length > 1 ? t("results.roundTrip") : t("results.oneWay")}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {offer.itineraries.map((itin, j) => (
                  <div key={j} className="text-sm">
                    {itin.segments.map((seg, k) => (
                      <div
                        key={k}
                        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted"
                      >
                        <span className="font-medium text-foreground">
                          {seg.from} → {seg.to}
                        </span>
                        <span>·</span>
                        <span>{formatTime(seg.departure)}</span>
                        <span>·</span>
                        <span>{formatDuration(itin.duration)}</span>
                        <span>·</span>
                        <span>
                          {seg.carrier}
                          {seg.flight_number}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function HotelsSection({ result }: { result: HotelsResult }) {
  const { t } = useLanguage();
  const hotels = result.hotels ?? result.mock?.hotels ?? [];

  return (
    <Section icon={<Building2 className="h-4 w-4" />} title={t("results.hotelOptions")}>
      {result.mock?.note && <MockNotice note={result.mock.note} />}
      {result.error && !result.mock && (
        <p className="text-sm text-danger">{result.error}</p>
      )}
      {hotels.length === 0 && !result.error ? (
        <p className="text-sm text-muted">{t("results.noHotelOffers")}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {hotels.map((hotel, i) => (
            <li
              key={i}
              className="rounded-xl border border-border p-3.5 transition hover:border-brand/50"
            >
              <p className="font-medium">{hotel.name}</p>
              {hotel.room_type && (
                <p className="mt-0.5 text-xs text-muted">{hotel.room_type}</p>
              )}
              {hotel.price && (
                <p className="mt-2 text-base font-semibold text-brand">
                  {hotel.currency} {hotel.price}
                  <span className="ml-1 text-xs font-normal text-muted">
                    {t("results.perStay")}
                  </span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const CONDITION_EMOJI: Record<string, string> = {
  "Clear sky": "☀️",
  "Mainly clear": "🌤️",
  "Partly cloudy": "⛅",
  Overcast: "☁️",
  Fog: "🌫️",
  "Slight rain": "🌦️",
  "Moderate rain": "🌧️",
  "Heavy rain": "🌧️",
  Thunderstorm: "⛈️",
};

export function WeatherSection({ result }: { result: WeatherResult }) {
  const { t } = useLanguage();

  if (result.error) {
    return (
      <Section icon={<CloudSun className="h-4 w-4" />} title={t("results.weatherForecast")}>
        <p className="text-sm text-danger">{result.error}</p>
      </Section>
    );
  }

  const days = result.days ?? [];

  return (
    <Section
      icon={<CloudSun className="h-4 w-4" />}
      title={result.preview ? t("results.nearestForecastPreview") : t("results.weatherForecast")}
    >
      {result.note && <MockNotice note={result.note} />}
      {days.length === 0 && !result.note ? (
        <p className="text-sm text-muted">{t("results.noForecastAvailable")}</p>
      ) : days.length === 0 ? null : (
        <div className="h-scroll-visible flex gap-3 overflow-x-auto pb-2.5">
          {days.map((day) => (
            <div
              key={day.date}
              className="min-w-[110px] shrink-0 rounded-xl border border-border p-3 text-center"
            >
              <p className="text-xs font-medium text-muted">
                {new Date(day.date).toLocaleDateString(undefined, {
                  weekday: "short",
                  day: "numeric",
                })}
              </p>
              <p className="my-1.5 text-2xl">
                {CONDITION_EMOJI[day.condition] ?? "🌡️"}
              </p>
              <p className="text-sm font-semibold">
                {Math.round(day.temp_max_c)}°
                <span className="text-muted"> / {Math.round(day.temp_min_c)}°</span>
              </p>
              <p className="mt-1 text-[11px] text-muted">{day.condition}</p>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

export function BudgetSection({ result }: { result: BudgetResult }) {
  const { t } = useLanguage();
  if (result.error) return null;
  return (
    <Section icon={<Wallet className="h-4 w-4" />} title={t("results.estimatedCost")}>
      <p className="text-sm text-muted">
        {t("results.cheapestFlightLabel")} ({result.amount} {result.from}) {t("results.convertsTo")}
      </p>
      <p className="mt-1 text-2xl font-bold text-brand">
        {result.converted?.toLocaleString()} {result.to}
      </p>
      <p className="mt-1 text-xs text-muted">
        {t("results.rateLabel")} 1 {result.from} = {result.rate} {result.to}
      </p>
    </Section>
  );
}

const LABEL_STYLE: Record<string, string> = {
  Cheapest: "bg-success/10 text-success border-success/30",
  Fastest: "bg-accent/10 text-accent border-accent/30",
  "Top rated": "bg-accent/10 text-accent border-accent/30",
};

/** Maps the fixed set of label strings the backend attaches to a
 * confirmed flight/hotel pick to translation keys — see
 * FlightSelectionCard.tsx for the same pattern. */
const LABEL_I18N_KEY: Record<string, string> = {
  Cheapest: "results.labelCheapest",
  Fastest: "results.labelFastest",
  "Top rated": "results.labelTopRated",
};

function PickBadges({ labels }: { labels: string[] }) {
  const { t } = useLanguage();
  if (labels.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {labels.map((label) => (
        <span
          key={label}
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
            LABEL_STYLE[label] ?? "border-border bg-background text-muted"
          }`}
        >
          {t(LABEL_I18N_KEY[label] ?? label)}
        </span>
      ))}
    </div>
  );
}

function ConfirmedMark({ onEdit }: { onEdit?: () => void }) {
  const { t } = useLanguage();
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {onEdit && (
        <button
          onClick={onEdit}
          aria-label={t("results.changeThisPick")}
          title={t("results.changeThisPick")}
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition hover:bg-brand/10 hover:text-brand"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      )}
      <CheckCircle2 className="h-5 w-5 text-success" />
    </div>
  );
}

/** Shown in the approval/itinerary review once the traveler has already
 * picked a specific flight — a single confirmed choice, not the shortlist
 * they picked it from. Pass `onEdit` to show a pencil button that reopens
 * the full list of originally-fetched offers for a re-pick. */
export function SelectedFlightCard({
  flight,
  onEdit,
}: {
  flight: FlightOfferOption;
  onEdit?: () => void;
}) {
  const { t } = useLanguage();
  return (
    <Section icon={<Plane className="h-4 w-4" />} title={t("results.yourFlight")}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <PickBadges labels={flight.labels} />
          <p className="mt-1.5 text-xl font-bold">
            {flight.currency} {flight.price}
          </p>
          <div className="mt-2 space-y-1.5">
            {flight.itineraries.map((itin, j) => (
              <div key={j} className="text-sm text-muted">
                <span className="font-medium text-foreground">{formatDuration(itin.duration)}</span>
                {itin.segments.map((seg, k) => (
                  <div key={k} className="mt-0.5">
                    {seg.from} → {seg.to} · {formatTime(seg.departure)} · {seg.carrier}
                    {seg.flight_number}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        <ConfirmedMark onEdit={onEdit} />
      </div>
    </Section>
  );
}

function HotelRating({ rating }: { rating?: string | null }) {
  const value = rating ? parseFloat(rating) : null;
  if (value === null || Number.isNaN(value)) return null;
  const rounded = Math.round(value);
  return (
    <div className="mt-1 flex items-center gap-1">
      <div className="flex">
        {Array.from({ length: 5 }, (_, i) => (
          <Star key={i} className={`h-3 w-3 ${i < rounded ? "fill-warning text-warning" : "text-border"}`} />
        ))}
      </div>
      <span className="text-xs text-muted">{value.toFixed(1)}</span>
    </div>
  );
}

/** Shown in the approval/itinerary review once the traveler has already
 * picked a specific hotel. Pass `onEdit` to show a pencil button that
 * reopens the full list of originally-fetched hotels for a re-pick. */
export function SelectedHotelCard({
  hotel,
  onEdit,
}: {
  hotel: HotelOfferOption;
  onEdit?: () => void;
}) {
  const { t } = useLanguage();
  return (
    <Section icon={<Building2 className="h-4 w-4" />} title={t("results.yourHotel")}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <PickBadges labels={hotel.labels} />
          <p className="mt-1.5 text-sm font-semibold">{hotel.name}</p>
          {hotel.room_type && <p className="mt-0.5 text-xs text-muted">{hotel.room_type}</p>}
          <HotelRating rating={hotel.rating} />
          {hotel.price && (
            <p className="mt-2 text-lg font-bold text-brand">
              {hotel.currency} {hotel.price}
              <span className="ml-1 text-xs font-normal text-muted">{t("results.perStay")}</span>
            </p>
          )}
        </div>
        <ConfirmedMark onEdit={onEdit} />
      </div>
    </Section>
  );
}
