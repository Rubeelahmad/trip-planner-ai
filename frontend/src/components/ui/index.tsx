"use client";

/**
 * Shared UI kit for the dashboards and portal pages. Everything is themed
 * through the CSS custom properties in globals.css (so light/dark mode and
 * an agency's brand colour apply automatically).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { type HeroSceneName } from "@/components/portal/HeroScene";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Inbox, Loader2, X, type LucideIcon } from "lucide-react";

// --- Button ----------------------------------------------------------------------

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "success" | "glass";
type ButtonSize = "sm" | "md" | "lg";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-brand text-brand-foreground shadow-md shadow-brand/25 hover:bg-brand-hover hover:shadow-lg hover:shadow-brand/30 active:translate-y-px",
  secondary: "border border-border bg-surface text-foreground shadow-sm hover:border-brand/40 hover:text-brand active:translate-y-px",
  ghost: "text-muted hover:bg-foreground/5 hover:text-foreground",
  danger: "border border-danger/30 bg-danger/10 text-danger hover:bg-danger hover:text-white",
  success: "bg-success text-white shadow-sm hover:opacity-90",
  // For use on a dark scenic section (fixed colours, same in both themes).
  glass: "border-2 border-white/60 bg-white/12 text-white backdrop-blur hover:bg-white hover:text-[#1a1424]",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
  md: "h-9 gap-2 rounded-xl px-4 text-sm",
  lg: "h-11 gap-2 rounded-xl px-5 text-sm",
};

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  icon: Icon,
  className,
  children,
  disabled,
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: LucideIcon;
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={clsx(
        "inline-flex shrink-0 items-center justify-center font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-55",
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className
      )}
      {...props}
    >
      {loading ? (
        <Loader2 className={clsx("animate-spin", size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4")} />
      ) : (
        Icon && <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} />
      )}
      {children}
    </button>
  );
}

// --- Form fields -------------------------------------------------------------------

const FIELD_BASE =
  "w-full rounded-xl border bg-background px-3.5 text-sm text-foreground outline-none transition placeholder:text-muted/60 hover:border-foreground/25 focus:ring-4 disabled:opacity-60";

function fieldTone(error?: string | null) {
  return error
    ? "border-danger focus:border-danger focus:ring-danger/15"
    : "border-border focus:border-brand focus:ring-brand/15";
}

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
  className,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      {label && (
        <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-semibold text-foreground/85">
          {label}
        </label>
      )}
      {children}
      {error ? (
        <p className="mt-1 text-[11px] font-medium text-danger">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-[11px] text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export function Input({
  error,
  className,
  icon: Icon,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { error?: string | null; icon?: LucideIcon }) {
  if (Icon) {
    return (
      <div className="relative">
        <Icon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input className={clsx(FIELD_BASE, "h-11 pl-10", fieldTone(error), className)} {...props} />
      </div>
    );
  }
  return <input className={clsx(FIELD_BASE, "h-11", fieldTone(error), className)} {...props} />;
}

export function Textarea({
  error,
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { error?: string | null }) {
  return <textarea className={clsx(FIELD_BASE, "min-h-[96px] py-3", fieldTone(error), className)} {...props} />;
}

export function Select({
  error,
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { error?: string | null }) {
  return (
    <select className={clsx(FIELD_BASE, "h-11 cursor-pointer pr-8", fieldTone(error), className)} {...props}>
      {children}
    </select>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={clsx("inline-flex items-center gap-2.5 text-sm", disabled ? "opacity-60" : "cursor-pointer")}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          "relative h-5 w-9 rounded-full transition",
          checked ? "bg-brand" : "bg-foreground/20"
        )}
      >
        <span
          className={clsx(
            "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all",
            checked ? "left-[18px]" : "left-0.5"
          )}
        />
      </button>
      {label}
    </label>
  );
}

// --- Surfaces ---------------------------------------------------------------------

export function Card({
  children,
  className,
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <div
      className={clsx(
        "rounded-3xl border border-border bg-surface shadow-[0_1px_2px_rgba(26,20,36,0.04),0_14px_32px_-18px_rgba(26,20,36,0.14)]",
        padded && "p-5",
        className
      )}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  description,
  action,
  icon: Icon,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div className={clsx("mb-4 flex items-start justify-between gap-3", className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        {Icon && (
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <Icon className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  /** Accepted for older callers; the dashboard header is a slim bar now, with no scene. */
  scene?: HeroSceneName;
}) {
  return (
    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="text-[11px] font-semibold uppercase tracking-wider text-brand">{eyebrow}</p>}
        <h1 className="font-display text-2xl font-normal tracking-tight sm:text-[28px]">{title}</h1>
        {description && <p className="mt-0.5 max-w-3xl text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

// --- Badge -------------------------------------------------------------------------

export type BadgeTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "bg-foreground/6 text-foreground/75",
  brand: "bg-brand/10 text-brand",
  success: "bg-success/12 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-danger/12 text-danger",
  info: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
};

export function Badge({
  tone = "neutral",
  children,
  dot = false,
  className,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold",
        BADGE_TONES[tone],
        className
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

// --- Tabs (segmented filter) -----------------------------------------------------------

export function Tabs<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; count?: number }[];
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={clsx(
        "inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-border bg-surface p-1 shadow-sm",
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            role="tab"
            aria-selected={active}
            type="button"
            onClick={() => onChange(opt.value)}
            className={clsx(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition",
              active ? "bg-brand text-brand-foreground shadow-sm" : "text-muted hover:text-foreground"
            )}
          >
            {opt.label}
            {opt.count !== undefined && (
              <span
                className={clsx(
                  "rounded-full px-1.5 text-[10px]",
                  active ? "bg-white/25" : "bg-foreground/7"
                )}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// --- Feedback --------------------------------------------------------------------

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx("h-5 w-5 animate-spin text-muted", className)} />;
}

export function LoadingBlock({ label = "Loading…", className }: { label?: string; className?: string }) {
  return (
    <div className={clsx("flex items-center justify-center gap-2 py-16 text-sm text-muted", className)}>
      <Spinner className="h-4 w-4" />
      {label}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx("animate-pulse rounded-lg bg-foreground/6", className)} />;
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-3.5 text-sm text-danger">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="flex-1">{message}</span>
      {onRetry && (
        <button onClick={onRetry} className="text-xs font-semibold underline underline-offset-2">
          Retry
        </button>
      )}
    </div>
  );
}

export function Notice({
  tone = "info",
  icon: Icon,
  title,
  children,
  action,
}: {
  tone?: "info" | "warning" | "success" | "danger" | "brand";
  icon?: LucideIcon;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const tones = {
    info: "border-sky-500/25 bg-sky-500/6 text-sky-700 dark:text-sky-300",
    warning: "border-warning/30 bg-warning/8 text-warning",
    success: "border-success/30 bg-success/7 text-success",
    danger: "border-danger/30 bg-danger/5 text-danger",
    brand: "border-brand/25 bg-brand/6 text-brand",
  };
  return (
    <div className={clsx("flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center", tones[tone])}>
      <div className="flex flex-1 items-start gap-3">
        {Icon && <Icon className="mt-0.5 h-5 w-5 shrink-0" />}
        <div className="text-sm">
          {title && <p className="font-semibold">{title}</p>}
          {children && <div className="mt-0.5 text-foreground/75">{children}</div>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx("flex flex-col items-center justify-center px-6 py-14 text-center", className)}>
      <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <Icon className="h-6 w-6" />
      </span>
      <p className="text-sm font-semibold">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// --- Stat card -------------------------------------------------------------------

export function StatCard({
  label,
  value,
  icon: Icon,
  delta,
  hint,
  tone = "brand",
}: {
  label: ReactNode;
  value: ReactNode;
  icon?: LucideIcon;
  /** Percent change vs the previous period; null = no baseline. */
  delta?: number | null;
  hint?: ReactNode;
  tone?: "brand" | "success" | "warning" | "info" | "accent";
}) {
  const toneClass = {
    brand: "bg-brand/10 text-brand",
    success: "bg-success/12 text-success",
    warning: "bg-warning/15 text-warning",
    info: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
    accent: "bg-accent/15 text-accent",
  }[tone];
  return (
    <Card className="relative overflow-hidden">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold text-muted">{label}</p>
        {Icon && (
          <span className={clsx("flex h-8 w-8 items-center justify-center rounded-xl", toneClass)}>
            <Icon className="h-4 w-4" />
          </span>
        )}
      </div>
      <p className="font-display mt-2 text-3xl tracking-tight tabular-nums">{value}</p>
      <div className="mt-1.5 flex min-h-[18px] items-center gap-2 text-[11px]">
        {delta !== undefined && delta !== null && (
          <span
            className={clsx(
              "inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-semibold",
              delta >= 0 ? "bg-success/12 text-success" : "bg-danger/10 text-danger"
            )}
          >
            {delta >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
            {Math.abs(delta) >= 100 ? Math.round(Math.abs(delta)) : Math.abs(delta).toFixed(1)}%
          </span>
        )}
        {delta === null && <span className="rounded-md bg-foreground/6 px-1.5 py-0.5 font-semibold text-muted">New</span>}
        {hint && <span className="truncate text-muted">{hint}</span>}
      </div>
    </Card>
  );
}

// --- Table ----------------------------------------------------------------------

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx("scrollbar-brand overflow-x-auto", className)}>
      {/* `min-w-[640px]` only from `sm` up — below that, a table with few/
       * narrow columns was being padded out to a 640px floor it didn't
       * need, leaving dead whitespace to the right AND forcing more
       * horizontal scroll than the actual content required on a phone.
       * Without the floor, `whitespace-nowrap` cells already give the
       * table its own correct natural min-content width per table (a wide
       * table still scrolls; a narrow one just fits, no scroll needed). */}
      <table className="w-full border-collapse text-left text-sm sm:min-w-160">{children}</table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead>
      <tr className="border-b border-border bg-foreground/3 text-[11px] font-semibold uppercase tracking-wider text-muted">
        {children}
      </tr>
    </thead>
  );
}

export function TH({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={clsx("whitespace-nowrap px-4 py-3 font-semibold", className)}>{children}</th>;
}

export function TR({
  children,
  onClick,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <tr
      onClick={onClick}
      className={clsx(
        "border-b border-border/70 last:border-0",
        onClick && "cursor-pointer transition hover:bg-brand/3.5",
        className
      )}
    >
      {children}
    </tr>
  );
}

export function TD({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={clsx("px-4 py-3 align-middle", className)}>{children}</td>;
}

// --- Overlays -----------------------------------------------------------------------

// Scroll lock shared by every open overlay. It is counted: the page's own overflow value is saved when the FIRST overlay opens and
// restored only when the LAST one closes. Saving "the current value" per overlay broke when one overlay was nested in another (or
// both unmounted together): the inner one could restore "hidden" after the outer had restored the page, leaving the body locked,
// which also detaches the sticky sidebar from the viewport.
let scrollLocks = 0;
let scrollLockPrev = "";

export function lockBodyScroll(): () => void {
  if (scrollLocks === 0) {
    scrollLockPrev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  scrollLocks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    scrollLocks -= 1;
    if (scrollLocks <= 0) {
      scrollLocks = 0;
      document.body.style.overflow = scrollLockPrev;
    }
  };
}

function useEscape(onClose: () => void, active: boolean) {
  const ref = useRef(onClose);
  useEffect(() => {
    ref.current = onClose;
  });
  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") ref.current();
    };
    window.addEventListener("keydown", handler);
    const unlock = lockBodyScroll();
    return () => {
      window.removeEventListener("keydown", handler);
      unlock();
    };
  }, [active]);
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  icon: Icon,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** Optional glyph shown in a brand-tinted tile beside the title. */
  icon?: LucideIcon;
}) {
  const titleId = useId();
  useEscape(onClose, open);
  // Rendered into document.body via a portal (below) rather than in place,
  // so `fixed inset-0` always covers the real viewport — in place, any
  // ancestor with a non-"none" transform/filter/perspective (e.g. the
  // Reveal animation wrapper's `translate-y-*` classes, present even at
  // rest) turns into the fixed-position containing block instead, which
  // made this modal render clipped to that ancestor's box on some pages
  // instead of centered over the whole screen. document.body only exists
  // once mounted on the client, hence the `mounted` gate.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- document.body only exists once mounted; this is the one-time client/server gate, not state synced from an external system
    setMounted(true);
  }, []);
  if (!open || !mounted) return null;
  return createPortal(
    <div
      className="modal-backdrop fixed inset-0 z-50 flex items-end justify-center bg-[#0e0a1a]/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className={clsx(
          "modal-card relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-2xl shadow-black/30 sm:rounded-3xl",
          { sm: "sm:max-w-sm", md: "sm:max-w-lg", lg: "sm:max-w-2xl" }[size]
        )}
      >
        <div aria-hidden className="h-1 w-full shrink-0 bg-gradient-to-r from-brand via-[#ff7a45] to-[#f5b84a]" />
        <div className="flex items-start gap-3.5 px-6 pb-3 pt-5">
          {Icon && (
            <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand/10 text-brand ring-1 ring-brand/15">
              <Icon className="h-5 w-5" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="font-display text-xl font-semibold leading-snug tracking-tight">
              {title}
            </h2>
            {description && <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p>}
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted transition hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="scrollbar-brand flex-1 overflow-y-auto px-6 pb-5 pt-2">{children}</div>
        {footer && (
          <div className="flex flex-col-reverse gap-2 border-t border-border bg-foreground/[0.025] px-6 py-4 sm:flex-row sm:items-center sm:justify-end [&>button]:max-sm:w-full">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const titleId = useId();
  useEscape(onClose, open);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
      onMouseDown={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <aside
        onMouseDown={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col border-l border-border bg-surface shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="truncate text-base font-semibold">
              {title}
            </h2>
            {subtitle && <div className="mt-0.5 text-xs text-muted">{subtitle}</div>}
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1 text-muted transition hover:bg-foreground/5 hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-border px-5 py-3.5">{footer}</div>}
      </aside>
    </div>
  );
}

// --- Tooltip ----------------------------------------------------------------------

/** A branded replacement for the browser's native `title=` tooltip (plain
 * grey OS chrome, unstyled, inconsistent across browsers) — used anywhere
 * a control is icon-only and needs a label on hover/focus, most notably
 * the collapsed dashboard sidebar. Rendered through a portal and
 * positioned from the trigger's live bounding rect (not plain CSS
 * absolute positioning) specifically so it's never clipped by an
 * `overflow` ancestor — e.g. the sidebar nav's own `overflow-y-auto`,
 * which a plain absolutely-positioned child would get cut off by. */
export function Tooltip({
  label,
  side = "end",
  children,
}: {
  label: string;
  /** "end" (after the trigger, flips with RTL) for a side rail of icons;
   * "top" for anything else. */
  side?: "end" | "top";
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  // Resolved "top" can flip to "bottom" at show-time (see below) — e.g. a
  // button sitting right under a sticky header has no room above it, so a
  // fixed "top" tooltip would render partly off the top of the viewport.
  const [resolvedSide, setResolvedSide] = useState<"end" | "top" | "bottom">(side);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // Portals can't render during SSR (no document.body yet) — same
    // mount-gate pattern as ThemeToggle/Reveal elsewhere in this app.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  function show() {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    if (side === "top") {
      // Not enough room above (e.g. a sticky header pinned to the very
      // top of the viewport) — flip below instead of clipping off-screen.
      const flip = rect.top < 48;
      setResolvedSide(flip ? "bottom" : "top");
      setPos(flip ? { top: rect.bottom + 8, left: rect.left + rect.width / 2 } : { top: rect.top - 8, left: rect.left + rect.width / 2 });
    } else {
      setResolvedSide("end");
      setPos({ top: rect.top + rect.height / 2, left: rtl ? rect.left - 8 : rect.right + 8 });
    }
  }
  function hide() {
    setPos(null);
  }

  return (
    <span ref={ref} className="inline-flex" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {mounted &&
        pos &&
        createPortal(
          <span
            role="tooltip"
            style={{ top: pos.top, left: pos.left }}
            className={clsx(
              "tooltip-pop pointer-events-none fixed z-1000 whitespace-nowrap rounded-lg border border-brand/20 bg-foreground px-2.5 py-1.5 text-xs font-medium text-background shadow-lg",
              resolvedSide === "top" && "-translate-x-1/2 -translate-y-full",
              resolvedSide === "bottom" && "-translate-x-1/2",
              resolvedSide === "end" && "-translate-y-1/2"
            )}
          >
            {label}
          </span>,
          document.body
        )}
    </span>
  );
}

// --- Misc -------------------------------------------------------------------------

export function Avatar({ name, src, className }: { name: string; src?: string | null; className?: string }) {
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a user-uploaded photo, not a known/optimizable local asset
      <img
        src={src}
        alt=""
        aria-hidden
        className={clsx("h-8 w-8 shrink-0 rounded-full object-cover", className)}
      />
    );
  }
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join("") || "?";
  // Stable hue per name so the same person always gets the same colour.
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return (
    <span
      className={clsx(
        "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white",
        className
      )}
      style={{ background: `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${(hue + 40) % 360} 70% 45%))` }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

export function CopyField({ value, label }: { value: string; label?: string }) {
  return (
    <div className="flex items-stretch overflow-hidden rounded-xl border border-border bg-background">
      <code className="flex-1 overflow-x-auto whitespace-nowrap px-3 py-2.5 font-mono text-xs">{value}</code>
      <CopyButton value={value} label={label} />
    </div>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  return (
    <button
      type="button"
      onClick={async (e) => {
        const btn = e.currentTarget;
        try {
          await navigator.clipboard.writeText(value);
          btn.dataset.copied = "true";
          setTimeout(() => {
            delete btn.dataset.copied;
          }, 1500);
        } catch {
          // clipboard blocked — user can still select the text manually
        }
      }}
      className="group shrink-0 border-l border-border bg-surface px-3 text-xs font-semibold text-muted transition hover:text-brand data-[copied=true]:text-success"
    >
      <span className="group-data-[copied=true]:hidden">{label}</span>
      <span className="hidden group-data-[copied=true]:inline">Copied ✓</span>
    </button>
  );
}

export function KeyValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="shrink-0 text-muted">{label}</span>
      <span className="min-w-0 text-right font-medium">{children}</span>
    </div>
  );
}
