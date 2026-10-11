"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Minus, Plus } from "lucide-react";
import clsx from "clsx";
import { BOX_CONTROL } from "@/components/portal/search/shared";
import { plural } from "@/components/portal/search/utils";

export interface PassengerMix {
  adults: number;
  children: number;
  infants: number;
  cabinClass: "economy" | "premium_economy" | "business" | "first";
}

const CABIN_LABELS: Record<PassengerMix["cabinClass"], string> = {
  economy: "Economy",
  premium_economy: "Premium Economy",
  business: "Business",
  first: "First",
};

const MAX_TRAVELERS = 9;

function summaryText(mix: PassengerMix): string {
  const total = mix.adults + mix.children + mix.infants;
  return `${plural(total, "traveler")} · ${CABIN_LABELS[mix.cabinClass]}`;
}

function Stepper({
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{label}</p>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={value <= min}
          onClick={() => onChange(value - 1)}
          aria-label={`Fewer ${label.toLowerCase()}`}
          className="flex h-7 w-7 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand hover:text-brand disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <span className="w-5 text-center text-sm font-bold tabular-nums" aria-live="polite">
          {value}
        </span>
        <button
          type="button"
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
          aria-label={`More ${label.toLowerCase()}`}
          className="flex h-7 w-7 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand hover:text-brand disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/** Replaces a plain native <select> for "adults" — a single control for the
 * full passenger mix (Duffel has no literal "child"/"infant" passenger
 * type, just an age band per traveler, see flights.py's
 * _build_passengers) plus cabin class. A native <select>'s own dropdown
 * list is rendered by the OS/browser, not by this app's CSS, so in a
 * dark-themed page it can come out low-contrast or illegible — this is a
 * fully custom popover instead, styled the same as the rest of the app. */
export default function PassengersCabinPicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: PassengerMix;
  onChange: (v: PassengerMix) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const total = value.adults + value.children + value.infants;

  function patch(next: Partial<PassengerMix>) {
    onChange({ ...value, ...next });
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        id={id}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={clsx(BOX_CONTROL, "flex w-full cursor-pointer items-center justify-between gap-1 text-left")}
      >
        <span className="truncate">{summaryText(value)}</span>
        <ChevronDown className={clsx("h-3.5 w-3.5 shrink-0 text-muted transition", open && "rotate-180")} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Travelers and cabin class"
          className="absolute right-0 top-full z-30 mt-1.5 w-80 max-w-[90vw] rounded-2xl border border-border bg-surface p-4 shadow-xl"
        >
          <div className="divide-y divide-border">
            <Stepper
              label="Adults"
              hint="Age 12+"
              value={value.adults}
              min={1}
              max={Math.min(MAX_TRAVELERS, MAX_TRAVELERS - value.children - value.infants + value.adults)}
              onChange={(adults) => patch({ adults, infants: Math.min(value.infants, adults) })}
            />
            <Stepper
              label="Children"
              hint="Age 2-11"
              value={value.children}
              min={0}
              max={Math.max(0, MAX_TRAVELERS - value.adults - value.infants)}
              onChange={(children) => patch({ children })}
            />
            <Stepper
              label="Infants"
              hint="Under 2, on lap"
              value={value.infants}
              min={0}
              max={Math.max(0, Math.min(value.adults, MAX_TRAVELERS - value.adults - value.children))}
              onChange={(infants) => patch({ infants })}
            />
          </div>

          <div className="mt-3 border-t border-border pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Cabin class</p>
            <div className="grid grid-cols-2 gap-1.5">
              {(Object.keys(CABIN_LABELS) as PassengerMix["cabinClass"][]).map((cls) => (
                <button
                  key={cls}
                  type="button"
                  onClick={() => patch({ cabinClass: cls })}
                  aria-pressed={value.cabinClass === cls}
                  className={clsx(
                    "rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition",
                    value.cabinClass === cls
                      ? "border-brand bg-brand text-brand-foreground"
                      : "border-border text-muted hover:border-brand/40 hover:text-foreground"
                  )}
                >
                  {CABIN_LABELS[cls]}
                </button>
              ))}
            </div>
          </div>

          {value.infants > value.adults && (
            <p className="mt-2 text-[11px] font-medium text-danger">Each infant must travel with an adult.</p>
          )}

          <button
            type="button"
            onClick={() => setOpen(false)}
            className="mt-3 w-full rounded-xl bg-brand py-2 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover"
          >
            Done · {plural(total, "traveler")}
          </button>
        </div>
      )}
    </div>
  );
}
