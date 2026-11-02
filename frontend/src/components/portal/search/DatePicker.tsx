"use client";

import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { BOX_CONTROL } from "@/components/portal/search/shared";
import { fromYmd, toYmd, todayYmd } from "@/components/portal/search/utils";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// Fixed locale: this renders during SSR, and a locale picked from the
// browser would make the server and client text disagree on hydration.
const MONTH_TITLE = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });
const TRIGGER_FORMAT = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const SHORT_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const DAY_LABEL = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

const POPOVER_WIDTH = 304;

interface Props {
  id: string;
  value: string;
  onChange: (ymd: string) => void;
  /** Earliest selectable day (YYYY-MM-DD). Defaults to today, so a past date can never be picked. */
  min?: string;
  max?: string;
  /** Optional range shading (e.g. departure → return) behind the days. */
  rangeFrom?: string;
  rangeTo?: string;
  placeholder?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

export default function DatePicker({
  id, value, onChange, min, max, rangeFrom, rangeTo, placeholder = "Select date", ...a11y
}: Props) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ y: number; m: number }>(() => {
    const d = fromYmd(value) ?? new Date();
    return { y: d.getFullYear(), m: d.getMonth() };
  });
  const [alignRight, setAlignRight] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const today = todayYmd();
  const lowest = min && min > today ? min : today;
  const selected = fromYmd(value) ? value : "";

  function toggle() {
    if (!open) {
      const anchor = fromYmd(selected) ?? fromYmd(lowest) ?? new Date();
      setView({ y: anchor.getFullYear(), m: anchor.getMonth() });
      const rect = containerRef.current?.getBoundingClientRect();
      setAlignRight(!!rect && rect.left + POPOVER_WIDTH > window.innerWidth - 12);
    }
    setOpen((o) => !o);
  }

  function shiftMonth(delta: number) {
    setView((v) => {
      const d = new Date(v.y, v.m + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });
  }

  const first = new Date(view.y, view.m, 1);
  const lead = (first.getDay() + 6) % 7; // Monday-first
  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => toYmd(new Date(view.y, view.m, i + 1))),
  ];

  const lowestMonth = fromYmd(lowest);
  const canGoBack = !lowestMonth || view.y > lowestMonth.getFullYear() || (view.y === lowestMonth.getFullYear() && view.m > lowestMonth.getMonth());
  const highestMonth = max ? fromYmd(max) : null;
  const canGoForward = !highestMonth || view.y < highestMonth.getFullYear() || (view.y === highestMonth.getFullYear() && view.m < highestMonth.getMonth());

  const selectedDate = fromYmd(selected);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        id={id}
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        {...a11y}
        className={clsx(BOX_CONTROL, "flex w-full cursor-pointer items-center justify-between gap-2 text-left")}
      >
        <span className={clsx("truncate", !selectedDate && "font-medium text-muted/70")}>
          {selectedDate ? (
            <>
              {/* phones: no weekday, so two dates fit side by side without being cut off */}
              <span className="sm:hidden">{SHORT_FORMAT.format(selectedDate)}</span>
              <span className="hidden sm:inline">{TRIGGER_FORMAT.format(selectedDate)}</span>
            </>
          ) : placeholder}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Choose a date"
          style={{ width: POPOVER_WIDTH }}
          className={clsx(
            "absolute top-full z-40 mt-3 max-w-[calc(100vw-1.5rem)] rounded-3xl border border-border bg-surface p-4 shadow-2xl shadow-black/25",
            alignRight ? "right-0" : "left-0"
          )}
        >
          <div className="mb-3 flex items-center justify-between">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              disabled={!canGoBack}
              aria-label="Previous month"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand hover:text-brand disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-border disabled:hover:text-muted"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <p className="font-display text-lg leading-none" aria-live="polite">
              {MONTH_TITLE.format(first)}
            </p>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              disabled={!canGoForward}
              aria-label="Next month"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand hover:text-brand disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-7 text-center text-[10px] font-bold uppercase tracking-wider text-muted">
            {WEEKDAYS.map((d) => (
              <span key={d} className="py-1">{d}</span>
            ))}
          </div>

          <div className="mt-1 grid grid-cols-7 gap-y-1">
            {cells.map((ymd, i) => {
              if (!ymd) return <span key={`b${i}`} />;
              const disabled = ymd < lowest || (!!max && ymd > max);
              const isSelected = ymd === selected;
              const isToday = ymd === today;
              const inRange = !!rangeFrom && !!rangeTo && ymd > rangeFrom && ymd < rangeTo;
              const isRangeEdge = !!rangeFrom && !!rangeTo && (ymd === rangeFrom || ymd === rangeTo);
              const d = fromYmd(ymd)!;
              return (
                <button
                  key={ymd}
                  type="button"
                  disabled={disabled}
                  aria-label={DAY_LABEL.format(d)}
                  aria-pressed={isSelected}
                  aria-current={isToday ? "date" : undefined}
                  onClick={() => {
                    onChange(ymd);
                    setOpen(false);
                  }}
                  className={clsx(
                    "relative mx-auto flex h-10 w-10 items-center justify-center rounded-full text-sm font-semibold tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50",
                    isSelected
                      ? "bg-brand text-brand-foreground shadow-md shadow-brand/30"
                      : disabled
                        ? "cursor-not-allowed text-muted/35 line-through decoration-muted/25"
                        : clsx(
                            "text-foreground hover:bg-brand/10 hover:text-brand",
                            (inRange || isRangeEdge) && "bg-brand/10 text-brand"
                          ),
                    isToday && !isSelected && "ring-1 ring-brand/50"
                  )}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs">
            <span className="text-muted">Past dates are unavailable</span>
            <button
              type="button"
              onClick={() => {
                onChange(lowest);
                setOpen(false);
              }}
              className="font-semibold text-brand hover:underline"
            >
              {lowest === today ? "Today" : "Earliest"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
