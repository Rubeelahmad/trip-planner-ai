"use client";

/**
 * Presentational building blocks shared by the traveller-facing search tabs
 * (Flights, Hotels, Packages): the brand-tinted hero band, the OTA-style
 * "label inside the box" search field, the sample-data note and the
 * "plan it with AI" call-to-action card.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import { ArrowRight, Info, Loader2, Search, Sparkles, type LucideIcon } from "lucide-react";
import HeroScene, { type HeroSceneName } from "@/components/portal/HeroScene";

// --- Hero -----------------------------------------------------------------------------

export function SearchHero({
  icon: Icon,
  eyebrow,
  title,
  subtitle,
  children,
  scene = "night",
  compact = false,
  highlights,
}: {
  icon: LucideIcon;
  eyebrow: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  scene?: HeroSceneName;
  /** A slimmer hero for when results are on screen: same scene, chip and
   * title, less height, no subtitle — so every tab keeps its hero. */
  compact?: boolean;
  /** Short selling points shown as chips under the subtitle (full hero only). */
  highlights?: { icon: LucideIcon; label: string }[];
}) {
  return (
    <section className="relative isolate z-10 border-b border-border bg-[#0f0824] text-white">
      <HeroScene scene={scene} shade="bottom" />
      <div
        className={clsx(
          "relative mx-auto max-w-6xl px-4 sm:px-6",
          compact ? "pb-6 pt-6 sm:pb-7 sm:pt-8" : "pb-12 pt-12 sm:pb-16 sm:pt-16"
        )}
      >
        <div className="max-w-2xl">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-xs font-semibold text-[#ffd9a0] backdrop-blur">
            <Icon className="h-3.5 w-3.5" />
            {eyebrow}
          </span>
          <h1
            className={clsx(
              "font-display font-normal tracking-tight text-balance",
              compact ? "mt-3 text-3xl sm:text-4xl" : "mt-4 text-4xl sm:text-5xl lg:text-[3.25rem] lg:leading-[1.05]"
            )}
          >
            {title}
          </h1>
          {subtitle && !compact && <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">{subtitle}</p>}
          {highlights && !compact && (
            <ul className="-mx-4 mt-5 flex gap-2 overflow-x-auto px-4 pb-1 text-xs font-semibold [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0 [&::-webkit-scrollbar]:hidden">
              {highlights.map((h) => (
                <li key={h.label} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/20 bg-white/10 px-3 py-1.5 backdrop-blur">
                  <h.icon className="h-3.5 w-3.5 text-[#ffd9a0]" aria-hidden />
                  {h.label}
                </li>
              ))}
            </ul>
          )}
        </div>
        {children && <div className={compact ? "mt-5" : "mt-8 sm:mt-10"}>{children}</div>}
      </div>
    </section>
  );
}

/** The raised white card that holds a search form inside the hero. */
export function SearchCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={clsx(
        "rounded-3xl border border-border bg-surface p-3 shadow-2xl shadow-black/30 sm:p-4",
        className
      )}
    >
      {children}
    </div>
  );
}

// --- Search field box -----------------------------------------------------------------

/** Classes for the bare <input>/<select> that sits inside a SearchField. */
export const BOX_CONTROL =
  "mt-1 block h-6 w-full min-w-0 bg-transparent text-[15px] font-semibold text-foreground outline-none placeholder:font-medium placeholder:text-muted/70 disabled:cursor-not-allowed scheme-light dark:scheme-dark";

export function SearchField({
  id,
  label,
  icon: Icon,
  error,
  hint,
  adornment,
  className,
  boxClassName,
  children,
}: {
  id: string;
  label: ReactNode;
  icon: LucideIcon;
  error?: string | null;
  /** Small muted text on the right of the label (e.g. "4 nights"). */
  hint?: ReactNode;
  /** Absolutely-positioned extras inside the box (e.g. the swap button). */
  adornment?: ReactNode;
  className?: string;
  boxClassName?: string;
  children: ReactNode;
}) {
  return (
    <div className={clsx("flex min-w-0 flex-col", className)}>
      <div
        className={clsx(
          "relative flex flex-1 flex-col justify-center rounded-2xl border bg-background px-3.5 pb-2 pt-2.5 transition focus-within:ring-2",
          error
            ? "border-danger focus-within:ring-danger/20"
            : "border-border hover:border-brand/40 focus-within:border-brand focus-within:ring-brand/20",
          boxClassName
        )}
      >
        <div className="flex items-center gap-2">
          <label
            htmlFor={id}
            className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold uppercase leading-4 tracking-wide text-muted"
          >
            <Icon className="h-3.5 w-3.5 shrink-0 text-brand" />
            <span className="truncate">{label}</span>
          </label>
          {hint && <span className="ml-auto shrink-0 text-[11px] font-medium text-muted">{hint}</span>}
        </div>
        {children}
        {adornment}
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-1 px-1 text-[11px] font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** a11y props for a control inside a SearchField. */
export function fieldA11y(id: string, error?: string | null) {
  return {
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-error` : undefined,
  } as const;
}

/** The big brand "Search" button that stretches to the height of its grid row. */
export function SearchSubmit({ busy, label = "Search" }: { busy: boolean; label?: string }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="inline-flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-6 text-[15px] font-semibold text-brand-foreground shadow-md shadow-brand/20 transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-wait disabled:opacity-75"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
      {busy ? "Searching…" : label}
    </button>
  );
}

/** Options 1…max for a traveller-count <select>. */
export function countOptions(max: number, noun: string) {
  return Array.from({ length: max }, (_, i) => i + 1).map((n) => (
    <option key={n} value={n}>
      {n} {n === 1 ? noun : `${noun}s`}
    </option>
  ));
}

// --- Notes & CTAs ------------------------------------------------------------------------

export function SampleNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-xs leading-relaxed text-muted">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" />
      <span>{children}</span>
    </p>
  );
}

/** Brand-coloured link styled as a primary button (for navigation CTAs). */
export function CtaLink({
  href,
  children,
  icon: Icon = Sparkles,
  className,
  variant = "primary",
}: {
  href: string;
  children: ReactNode;
  icon?: LucideIcon;
  className?: string;
  variant?: "primary" | "soft";
}) {
  return (
    <Link
      href={href}
      className={clsx(
        "inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        variant === "primary"
          ? "bg-brand text-brand-foreground shadow-sm hover:bg-brand-hover"
          : "bg-brand/10 text-brand hover:bg-brand hover:text-brand-foreground",
        className
      )}
    >
      <Icon className="h-4 w-4" />
      {children}
    </Link>
  );
}

export function PlanWithAiCard({
  href,
  title,
  description,
  cta,
}: {
  href: string;
  title: ReactNode;
  description: ReactNode;
  cta: ReactNode;
}) {
  return (
    <section className="relative overflow-hidden rounded-3xl border border-brand/20 bg-linear-to-br from-brand/10 via-surface to-accent/10 p-6 sm:p-8">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-brand/10 blur-2xl"
      />
      <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-brand text-brand-foreground shadow-md shadow-brand/25">
            <Sparkles className="h-6 w-6" />
          </span>
          <div className="min-w-0">
            <h2 className="text-lg font-bold tracking-tight">{title}</h2>
            <p className="mt-1 max-w-xl text-sm leading-relaxed text-muted">{description}</p>
          </div>
        </div>
        <Link
          href={href}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-brand px-5 text-sm font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          {cta}
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </section>
  );
}

/** Heading row above a result list: title + summary on the left, controls on the right. */
/** A row of toggle chips (e.g. "Nonstop", "4+ stars") plus an optional
 * "Max price" number field — filters applied client-side on the current
 * search's already-fetched results, same as the existing price/rating
 * sort tabs, so this never triggers another API call. Used by both
 * Flights and Hotels results. */
export function FilterBar({
  chips,
  active,
  onToggle,
  maxPrice,
  onMaxPrice,
  onClear,
}: {
  chips: { key: string; label: string }[];
  active: Set<string>;
  onToggle: (key: string) => void;
  maxPrice: string;
  onMaxPrice: (value: string) => void;
  onClear: () => void;
}) {
  const hasFilters = active.size > 0 || maxPrice.trim() !== "";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-2.5">
      {chips.map((chip) => {
        const isActive = active.has(chip.key);
        return (
          <button
            key={chip.key}
            type="button"
            aria-pressed={isActive}
            onClick={() => onToggle(chip.key)}
            className={clsx(
              "rounded-full border px-3 py-1.5 text-xs font-semibold transition",
              isActive
                ? "border-brand bg-brand text-brand-foreground"
                : "border-border bg-background text-muted hover:border-brand/40 hover:text-foreground"
            )}
          >
            {chip.label}
          </button>
        );
      })}
      <label className="flex w-full items-center gap-2 border-t border-border pt-2.5 text-xs text-muted sm:ms-auto sm:w-auto sm:border-0 sm:pt-0">
        <span className="shrink-0">Max price</span>
        <input
          type="number"
          min={0}
          inputMode="numeric"
          value={maxPrice}
          onChange={(e) => onMaxPrice(e.target.value)}
          placeholder="Any"
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground focus:border-brand focus:outline-none sm:w-24 sm:flex-none sm:py-1"
        />
      </label>
      {hasFilters && (
        <button type="button" onClick={onClear} className="text-xs font-semibold text-brand hover:underline">
          Clear
        </button>
      )}
    </div>
  );
}

export function ResultsHeader({
  title,
  summary,
  controls,
}: {
  title: ReactNode;
  summary?: ReactNode;
  controls?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h2 className="text-xl font-bold leading-snug tracking-tight sm:truncate">{title}</h2>
        {summary && <p className="mt-1 text-sm text-muted">{summary}</p>}
      </div>
      {controls && <div className="shrink-0">{controls}</div>}
    </div>
  );
}
