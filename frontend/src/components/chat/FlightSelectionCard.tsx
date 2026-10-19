"use client";

import { AlertTriangle, CheckCircle2, Loader2, Plane } from "lucide-react";
import type { FlightSelectionInterrupt } from "@/lib/chatApi";
import type { FlightOfferOption } from "@/lib/api";
import { formatDuration, formatTime } from "@/components/ResultCards";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const LABEL_STYLE: Record<string, string> = {
  Cheapest: "bg-success/10 text-success border-success/30",
  Fastest: "bg-accent/10 text-accent border-accent/30",
};

/** Maps the fixed set of label strings the backend attaches to offers
 * (`offer.labels`) to translation keys, so the badge text can be
 * localized while the underlying data/style lookups stay keyed on the
 * original English strings. */
const LABEL_I18N_KEY: Record<string, string> = {
  Cheapest: "results.labelCheapest",
  Fastest: "results.labelFastest",
};

/** The bare grid of selectable flight-offer cards — shared between the
 * original select_flight interrupt (below) and the "change your pick"
 * re-selection UI on an already-confirmed flight. */
export function FlightOptionsGrid({
  options,
  onSelect,
  sending,
  selectedOptionId,
}: {
  options: FlightOfferOption[];
  onSelect: (option: FlightOfferOption) => void;
  sending: boolean;
  /** Visually marks the currently-picked option, if it's among these. */
  selectedOptionId?: string;
}) {
  const { t } = useLanguage();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {options.map((offer) => {
        const isCurrent = offer.option_id === selectedOptionId;
        return (
          <div
            key={offer.option_id}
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
                {offer.labels.map((label) => (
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
              <p className="text-xl font-bold">
                {offer.currency} {offer.price}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {offer.itineraries.length > 1 ? t("results.roundTrip") : t("results.oneWay")}
              </p>
              <div className="mt-3 space-y-1.5">
                {offer.itineraries.map((itin, j) => (
                  <div key={j} className="text-xs text-muted">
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
            <button
              onClick={() => onSelect(offer)}
              disabled={sending || isCurrent}
              className="mt-3 flex items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              {isCurrent ? t("results.selected") : t("results.selectFlight")}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export default function FlightSelectionCard({
  interrupt,
  onSelect,
  onSkip,
  sending,
}: {
  interrupt: FlightSelectionInterrupt;
  onSelect: (option: FlightOfferOption) => void;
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
          <Plane className="h-4 w-4" />
        </div>
        <p className="text-sm font-semibold">{interrupt.question}</p>
      </div>

      <FlightOptionsGrid options={interrupt.options} onSelect={onSelect} sending={sending} />

      <div className="flex justify-center border-t border-brand/10 pt-3">
        <button
          type="button"
          onClick={onSkip}
          disabled={sending}
          className="text-xs font-medium text-muted underline decoration-dotted underline-offset-2 transition hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("results.skipFlight")}
        </button>
      </div>
    </div>
  );
}
