"use client";

import { minutesToClock } from "@/components/portal/search/utils";

const MAX_MINUTES = 23 * 60 + 59;

/** A "take-off"/"landing" time-of-day range filter — two overlapping
 * native range inputs (a standard lightweight dual-handle-slider
 * technique) rather than a slider library, since this is the only place
 * in the app that needs one. `value` is [startMinutes, endMinutes], both
 * within 0-1439. */
export default function TimeRangeSlider({
  label,
  value,
  onChange,
}: {
  label: string;
  value: [number, number];
  onChange: (next: [number, number]) => void;
}) {
  const [start, end] = value;
  const isDefault = start === 0 && end === MAX_MINUTES;

  return (
    <div>
      <div className="flex items-center justify-between text-xs font-semibold">
        <span>{label}</span>
        <span className="text-muted">{isDefault ? "at any time" : `${minutesToClock(start)} – ${minutesToClock(end)}`}</span>
      </div>
      <div className="relative mt-3 h-4">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-foreground/10" />
        <div
          className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-brand"
          style={{ left: `${(start / MAX_MINUTES) * 100}%`, right: `${100 - (end / MAX_MINUTES) * 100}%` }}
        />
        <input
          type="range"
          min={0}
          max={MAX_MINUTES}
          step={15}
          value={start}
          onChange={(e) => onChange([Math.min(Number(e.target.value), end), end])}
          className="range-thumb pointer-events-none absolute inset-x-0 top-1/2 h-4 w-full -translate-y-1/2 appearance-none bg-transparent"
          aria-label={`${label} earliest`}
        />
        <input
          type="range"
          min={0}
          max={MAX_MINUTES}
          step={15}
          value={end}
          onChange={(e) => onChange([start, Math.max(Number(e.target.value), start)])}
          className="range-thumb pointer-events-none absolute inset-x-0 top-1/2 h-4 w-full -translate-y-1/2 appearance-none bg-transparent"
          aria-label={`${label} latest`}
        />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted tabular-nums">
        <span>00:00</span>
        <span>08:00</span>
        <span>16:00</span>
        <span>23:59</span>
      </div>
    </div>
  );
}
