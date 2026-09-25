"use client";

/**
 * Small building blocks shared by the agency management pages (packages,
 * billing, settings, team). Everything here composes the shared UI kit —
 * nothing re-implements it.
 */
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Check, Copy, ExternalLink, ImageOff, Lock, type LucideIcon } from "lucide-react";
import { Button, ErrorNotice, Modal, Notice } from "@/components/ui";

// --- validation helpers (mirror app/platform/schemas.py) -------------------------------

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidEmail(value: string): boolean {
  const v = value.trim().toLowerCase();
  return EMAIL_RE.test(v) && v.length <= 254;
}

/** Same normalisation as the backend's `_optional_url`: trims, adds
 * https:// when no scheme is given, and treats an empty value as "cleared". */
export function normalizeUrl(raw: string): { value: string | null; error: string | null } {
  const v = raw.trim();
  if (!v) return { value: null, error: null };
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  if (withScheme.length > 500 || /\s/.test(withScheme)) return { value: null, error: "Enter a valid URL." };
  try {
    const url = new URL(withScheme);
    if (!url.hostname || (!url.hostname.includes(".") && url.hostname !== "localhost")) {
      return { value: null, error: "Enter a valid URL." };
    }
  } catch {
    return { value: null, error: "Enter a valid URL." };
  }
  return { value: withScheme, error: null };
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

/** Escapes a value for use inside a double-quoted HTML attribute. */
export function htmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// --- role gating ---------------------------------------------------------------

/** Page-level explanation for agency agents, who can view but not change. */
export function ViewOnlyNotice({ children }: { children: ReactNode }) {
  return (
    <div className="mb-6">
      <Notice tone="info" icon={Lock} title="View-only access">
        {children}
      </Notice>
    </div>
  );
}

/** Inline hint shown in place of (or next to) an admin-only action. */
export function AdminOnlyHint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={clsx("inline-flex items-center gap-1.5 text-xs text-muted", className)}>
      <Lock className="h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

// --- confirm modal ------------------------------------------------------------------

export function ConfirmModal({
  open,
  onClose,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  confirmVariant = "primary",
  confirmIcon,
  busy = false,
  error,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: "primary" | "danger" | "success";
  confirmIcon?: LucideIcon;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={confirmVariant} icon={confirmIcon} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm leading-relaxed text-foreground/80">
        {children}
        {error && <ErrorNotice message={error} />}
      </div>
    </Modal>
  );
}

// --- images ---------------------------------------------------------------------

/** An <img> for an arbitrary user-provided URL that swaps to `fallback`
 * when the URL is empty or fails to load. The failure is remembered per
 * src, so changing the URL retries automatically. */
export function ImageWithFallback({
  src,
  alt = "",
  className,
  fallback,
}: {
  src: string | null | undefined;
  alt?: string;
  className?: string;
  fallback: ReactNode;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-provided image URL
    <img
      src={src}
      alt={alt}
      className={className}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
    />
  );
}

/** A thumbnail + status line for an image URL being typed into a form. */
export function UrlImagePreview({
  src,
  className,
  imgClassName,
  emptyLabel = "No image",
}: {
  src: string | null;
  className?: string;
  imgClassName?: string;
  emptyLabel?: string;
}) {
  const [result, setResult] = useState<{ src: string; ok: boolean } | null>(null);
  const status: "empty" | "loading" | "ok" | "error" = !src
    ? "empty"
    : result?.src !== src
      ? "loading"
      : result.ok
        ? "ok"
        : "error";

  return (
    <div className={clsx("flex items-center gap-3", className)}>
      <div
        className={clsx(
          "relative flex shrink-0 items-center justify-center overflow-hidden border border-border bg-background",
          imgClassName ?? "h-14 w-20 rounded-xl"
        )}
      >
        {src && status !== "error" && (
          // eslint-disable-next-line @next/next/no-img-element -- live preview of an arbitrary URL
          <img
            src={src}
            alt=""
            referrerPolicy="no-referrer"
            className={clsx("h-full w-full object-cover", status === "loading" && "opacity-0")}
            onLoad={() => setResult({ src, ok: true })}
            onError={() => setResult({ src, ok: false })}
          />
        )}
        {(status === "empty" || status === "error") && <ImageOff className="h-4 w-4 text-muted" aria-hidden />}
      </div>
      <p
        className={clsx("text-[11px] leading-snug", status === "error" ? "text-danger" : "text-muted")}
        aria-live="polite"
      >
        {status === "empty" && emptyLabel}
        {status === "loading" && "Loading preview…"}
        {status === "ok" && "Preview looks good."}
        {status === "error" &&
          "We couldn't load this image. Check that the link is public and points straight to an image file."}
      </p>
    </div>
  );
}

// --- links & copying --------------------------------------------------------------

/** An anchor styled like a secondary Button, opening in a new tab. */
export function ExternalLinkButton({
  href,
  children,
  className,
  iconOnly = false,
  label,
}: {
  href: string;
  children?: ReactNode;
  className?: string;
  iconOnly?: boolean;
  label?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
      className={clsx(
        "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface text-xs font-semibold text-foreground transition hover:border-brand/40 hover:text-brand",
        iconOnly ? "w-9" : "px-3",
        className
      )}
    >
      <ExternalLink className="h-3.5 w-3.5" />
      {!iconOnly && children}
    </a>
  );
}

/** A standalone copy button (the kit's CopyButton is designed to sit inside a CopyField). */
export function CopyTextButton({ value, label = "Copy", className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={copied ? Check : Copy}
      className={clsx(copied && "text-success", className)}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          // Clipboard blocked — the details stay visible to copy by hand.
        }
      }}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

// --- layout -----------------------------------------------------------------------

/** Numbered "how to install" steps. */
export function NumberedSteps({ steps, className }: { steps: ReactNode[]; className?: string }) {
  return (
    <ol className={clsx("grid gap-3 sm:grid-cols-3", className)}>
      {steps.map((step, i) => (
        <li key={i} className="flex gap-3 rounded-xl border border-border bg-background p-3.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[11px] font-bold text-brand tabular-nums">
            {i + 1}
          </span>
          <div className="min-w-0 text-xs leading-relaxed text-foreground/80">{step}</div>
        </li>
      ))}
    </ol>
  );
}

export function SectionHeading({
  title,
  description,
  action,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  id?: string;
}) {
  return (
    <div id={id} className="mb-4 flex scroll-mt-24 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-0.5 max-w-2xl text-xs text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
