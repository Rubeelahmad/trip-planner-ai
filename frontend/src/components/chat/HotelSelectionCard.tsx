"use client";

import { AlertTriangle, Building2, CheckCircle2, Loader2, Star } from "lucide-react";
import type { HotelSelectionInterrupt } from "@/lib/chatApi";
import type { HotelOfferOption } from "@/lib/api";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const LABEL_STYLE: Record<string, string> = {
  Cheapest: "bg-success/10 text-success border-success/30",
  "Top rated": "bg-accent/10 text-accent border-accent/30",
};

/** Maps the fixed set of label strings the backend attaches to offers
 * (`hotel.labels`) to translation keys — see FlightSelectionCard.tsx for
 * the same pattern. */
const LABEL_I18N_KEY: Record<string, string> = {
  Cheapest: "results.labelCheapest",
  "Top rated": "results.labelTopRated",
};

function Rating({ rating }: { rating?: string | null }) {
  const value = rating ? parseFloat(rating) : null;
  if (value === null || Number.isNaN(value)) return null;
  const rounded = Math.round(value);
  return (
    <div className="mt-1 flex items-center gap-1">
      <div className="flex">
        {Array.from({ length: 5 }, (_, i) => (
          <Star
            key={i}
            className={`h-3 w-3 ${i < rounded ? "fill-warning text-warning" : "text-border"}`}
          />
        ))}
      </div>
      <span className="text-xs text-muted">{value.toFixed(1)}</span>
    </div>
  );
}

/** The bare grid of selectable hotel cards — shared between the original
 * select_hotel interrupt (below) and the "change your pick" re-selection
 * UI on an already-confirmed hotel. */
export function HotelOptionsGrid({
  options,
  onSelect,
  sending,
  selectedOptionId,
}: {
  options: HotelOfferOption[];
  onSelect: (option: HotelOfferOption) => void;
  sending: boolean;
  selectedOptionId?: string;
}) {
  const { t } = useLanguage();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {options.map((hotel) => {
        const isCurrent = hotel.option_id === selectedOptionId;
        return (
          <div
            key={hotel.option_id}
            className={`flex flex-col justify-between rounded-xl border p-3.5 shadow-sm transition ${
              isCurrent ? "border-brand bg-brand/5" : "border-border bg-surface hover:border-brand/50"
            }`}
          >
            <div>
              <div className="mb-2 flex flex-wrap gap-1">
                {isCurrent && (
                  <span className="rounded-full border border-brand/30 bg-brand/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand">
                    {t("results.currentPick")}
                  </span>
                )}
                {hotel.labels.map((label) => (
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
              <p className="text-sm font-semibold">{hotel.name}</p>
              {hotel.room_type && <p className="mt-0.5 text-xs text-muted">{hotel.room_type}</p>}
              <Rating rating={hotel.rating} />
              {hotel.price && (
                <p className="mt-2 text-lg font-bold text-brand">
                  {hotel.currency} {hotel.price}
                  <span className="ml-1 text-xs font-normal text-muted">{t("results.perStay")}</span>
                </p>
              )}
            </div>
            <button
              onClick={() => onSelect(hotel)}
              disabled={sending || isCurrent}
              className="mt-3 flex items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              {isCurrent ? t("results.selected") : t("results.selectHotel")}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export default function HotelSelectionCard({
  interrupt,
  onSelect,
  onSkip,
  sending,
}: {
  interrupt: HotelSelectionInterrupt;
  onSelect: (option: HotelOfferOption) => void;
  onSkip: () => void;
  sending: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className="ml-11 space-y-3 rounded-2xl border border-brand/30 bg-brand/5 p-4">
      {interrupt.error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5 text-xs text-danger">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{interrupt.error}</span>
        </div>
      )}
      <div className="flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/10 text-brand">
          <Building2 className="h-4 w-4" />
        </div>
        <p className="text-sm font-semibold">{interrupt.question}</p>
      </div>

      <HotelOptionsGrid options={interrupt.options} onSelect={onSelect} sending={sending} />

      <div className="flex justify-center border-t border-brand/10 pt-3">
        <button
          type="button"
          onClick={onSkip}
          disabled={sending}
          className="text-xs font-medium text-muted underline decoration-dotted underline-offset-2 transition hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("results.skipHotel")}
        </button>
      </div>
    </div>
  );
}
