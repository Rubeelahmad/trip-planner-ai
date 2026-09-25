"use client";

/**
 * Small building blocks shared by the super-admin core pages. Kept local to
 * this folder (the shared UI kit is owned elsewhere); see sharedChangesNeeded.
 */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Check, Copy, Eye, EyeOff, TriangleAlert, WandSparkles, type LucideIcon } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal } from "@/components/ui";
import { copyText, generatePassword, initials, isLightColor, validHex } from "./utils";

// --- Agency avatar ----------------------------------------------------------------

const AVATAR_SIZES = {
  sm: "h-8 w-8 rounded-lg text-[11px]",
  md: "h-10 w-10 rounded-xl text-xs",
  lg: "h-14 w-14 rounded-2xl text-base",
} as const;

/** Initials on the agency's own brand colour (or its logo when it has one). */
export function AgencyAvatar({
  name,
  color,
  logoUrl,
  size = "md",
  className,
}: {
  name: string;
  color?: string | null;
  logoUrl?: string | null;
  size?: keyof typeof AVATAR_SIZES;
  className?: string;
}) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const hex = validHex(color);
  const showLogo = !!logoUrl && failedLogo !== logoUrl;
  const base = clsx("flex shrink-0 items-center justify-center overflow-hidden font-bold", AVATAR_SIZES[size], className);

  if (showLogo) {
    return (
      <span className={clsx(base, "border border-border bg-surface")} aria-hidden>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logoUrl}
          alt=""
          className="h-full w-full object-contain p-1"
          onError={() => setFailedLogo(logoUrl)}
        />
      </span>
    );
  }

  const light = hex ? isLightColor(hex) : false;
  return (
    <span
      className={clsx(base, !hex && "bg-linear-to-br from-brand to-accent text-white")}
      style={
        hex
          ? {
              background: `linear-gradient(135deg, ${hex}, color-mix(in srgb, ${hex} 72%, #000))`,
              color: light ? "rgba(0,0,0,0.78)" : "#fff",
            }
          : undefined
      }
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

// --- Link styled as a button ----------------------------------------------------------

const LINK_VARIANTS = {
  primary: "bg-brand text-brand-foreground shadow-sm hover:bg-brand-hover",
  secondary: "border border-border bg-surface text-foreground hover:border-brand/40 hover:text-brand",
  ghost: "text-muted hover:bg-foreground/5 hover:text-foreground",
} as const;

const LINK_SIZES = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
  md: "h-9 gap-2 rounded-xl px-4 text-sm",
} as const;

export function LinkButton({
  href,
  children,
  icon: Icon,
  variant = "secondary",
  size = "md",
  external = false,
  className,
  onClick,
  "aria-label": ariaLabel,
}: {
  href: string;
  children: ReactNode;
  icon?: LucideIcon;
  variant?: keyof typeof LINK_VARIANTS;
  size?: keyof typeof LINK_SIZES;
  external?: boolean;
  className?: string;
  onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  "aria-label"?: string;
}) {
  const cls = clsx(
    "inline-flex shrink-0 items-center justify-center font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
    LINK_VARIANTS[variant],
    LINK_SIZES[size],
    className
  );
  const icon = Icon && <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} aria-hidden />;
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls} onClick={onClick} aria-label={ariaLabel}>
        {icon}
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={cls} onClick={onClick} aria-label={ariaLabel}>
      {icon}
      {children}
    </Link>
  );
}

// --- Confirm dialog -------------------------------------------------------------------

export interface ConfirmSpec {
  title: ReactNode;
  /** States the consequence of the action in plain words. */
  body: ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger" | "success";
  icon?: LucideIcon;
  /** Performs the mutation; throw to keep the dialog open with the error. */
  run: () => Promise<unknown>;
}

/**
 * A confirmation step for destructive or money/credit-affecting actions.
 * Render one per page and open it by passing a spec; `null` closes it.
 */
export function ConfirmDialog({ spec, onClose }: { spec: ConfirmSpec | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    if (busy) return;
    setError(null);
    onClose();
  }

  async function confirm() {
    if (!spec) return;
    setBusy(true);
    setError(null);
    try {
      await spec.run();
      setBusy(false);
      onClose();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Something went wrong.");
    }
  }

  const tone = spec?.tone ?? "primary";
  const Icon = spec?.icon ?? TriangleAlert;
  const iconTone = {
    primary: "bg-brand/10 text-brand",
    danger: "bg-danger/10 text-danger",
    success: "bg-success/12 text-success",
  }[tone];

  return (
    <Modal
      open={spec !== null}
      onClose={close}
      size="sm"
      title={spec?.title ?? ""}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant={tone} loading={busy} onClick={confirm} autoFocus>
            {spec?.confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <span className={clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", iconTone)}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 text-sm leading-relaxed text-foreground/80">{spec?.body}</div>
      </div>
      {error && (
        <div className="mt-4">
          <ErrorNotice message={error} />
        </div>
      )}
    </Modal>
  );
}

// --- Password field ----------------------------------------------------------------

export function CopyIconButton({ value, label = "Copy", className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      disabled={!value}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={async () => {
        if (await copyText(value)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }
      }}
      className={clsx(
        "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted transition hover:border-brand/40 hover:text-brand disabled:cursor-not-allowed disabled:opacity-50",
        copied && "text-success",
        className
      )}
    >
      {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
    </button>
  );
}

export function PasswordField({
  id,
  label,
  value,
  onChange,
  error,
  hint = "At least 8 characters. Use Generate for a strong one you can share.",
}: {
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label} htmlFor={id} error={error} hint={hint}>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Input
            id={id}
            type={visible ? "text" : "password"}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            error={error}
            autoComplete="new-password"
            spellCheck={false}
            className="pr-10 font-mono"
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? "Hide password" : "Show password"}
            aria-pressed={visible}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-muted transition hover:bg-foreground/5 hover:text-foreground"
          >
            {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>
        </div>
        <Button
          variant="secondary"
          icon={WandSparkles}
          className="h-10"
          aria-label="Generate a strong password"
          onClick={() => {
            onChange(generatePassword());
            setVisible(true);
          }}
        >
          <span className="hidden sm:inline">Generate</span>
        </Button>
        <CopyIconButton value={value} label="Copy password" />
      </div>
    </Field>
  );
}

/** A labelled read-only value with a copy button (sign-in details shown once). */
export function CopyRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</p>
      <div className="flex items-center gap-2">
        <code
          className={clsx(
            "min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-xl border border-border bg-background px-3 py-2.5 text-xs",
            mono ? "font-mono" : "font-sans"
          )}
        >
          {value}
        </code>
        <CopyIconButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}
