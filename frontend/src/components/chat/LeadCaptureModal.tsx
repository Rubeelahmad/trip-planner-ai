"use client";

import { useState, type CSSProperties } from "react";
import { ArrowRight, Lock, Mail, User, X } from "lucide-react";
import { isValidEmail, isValidPhone, type LeadInfo } from "@/lib/leadInfo";
import PhoneInput from "@/components/ui/PhoneInput";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Inline custom properties read by the `.lead-piece` keyframe (globals.css)
 * — where a piece flies in from and how long it waits its turn, so each
 * one of the modal's parts visibly converges into place instead of the
 * whole card just popping in at once. Delays are spaced ~160ms apart —
 * slow enough that each piece reads as its own arrival, not a blur. */
function pieceStyle(x: number, y: number, delayMs: number): CSSProperties {
  return { "--piece-x": `${x}px`, "--piece-y": `${y}px`, "--piece-delay": `${delayMs}ms` } as CSSProperties;
}

/** The agency's own logo in the modal header — falls back to its initials
 * on a brand-tinted badge when it hasn't uploaded one, same convention
 * Header.tsx's AgencyMark uses, so the lead-capture ask reads as "this
 * company wants to know you" rather than a generic app icon. */
export function AgencyBadge({
  logoUrl,
  name,
  className,
  style,
}: {
  logoUrl?: string | null;
  name?: string | null;
  className?: string;
  style?: CSSProperties;
}) {
  if (logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
    return <img src={logoUrl} alt="" style={style} className={`rounded-full border border-border bg-surface object-contain ${className}`} />;
  }
  const initials = (name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
  return (
    <span style={style} className={`flex items-center justify-center rounded-full bg-brand/10 font-bold text-brand ${className}`}>
      {initials || "✓"}
    </span>
  );
}

export default function LeadCaptureModal({
  initial,
  onCancel,
  onSubmit,
  title,
  description,
  submitLabel,
  assemble = false,
  logoUrl,
  agencyName,
}: {
  initial: LeadInfo;
  onCancel: () => void;
  onSubmit: (info: LeadInfo) => void;
  title?: string;
  description?: string;
  submitLabel?: string;
  /** Instead of a plain pop-in, fade the backdrop and have each piece of
   * the card (icon, heading, description, each field, the buttons) fly
   * in from a different direction and settle into place — used for the
   * delayed RequireLeadInfo popup, where the entrance itself is part of
   * what's supposed to catch the eye. */
  assemble?: boolean;
  /** Shown as the header badge instead of a generic icon — see
   * AgencyBadge above. Omit to fall back to a plain checkmark badge. */
  logoUrl?: string | null;
  agencyName?: string | null;
}) {
  const { t } = useLanguage();
  const [name, setName] = useState(initial.name);
  const [email, setEmail] = useState(initial.email);
  const [phone, setPhone] = useState(initial.phone);
  const [touched, setTouched] = useState(false);

  const nameError = touched && !name.trim() ? t("leadCapture.nameRequired") : null;
  const emailError = touched
    ? !email.trim()
      ? t("leadCapture.emailRequired")
      : !isValidEmail(email)
      ? t("leadCapture.emailInvalid")
      : null
    : null;
  const phoneError = touched
    ? !phone.trim()
      ? t("leadCapture.phoneRequired")
      : !isValidPhone(phone)
      ? t("leadCapture.phoneInvalid")
      : null
    : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!name.trim() || !isValidEmail(email) || !isValidPhone(phone)) return;
    onSubmit({ name: name.trim(), email: email.trim(), phone: phone.trim() });
  }

  const fieldClass = (err: string | null) =>
    `h-11 w-full rounded-xl border bg-background pl-10 pr-3.5 text-sm outline-none transition placeholder:text-muted/60 hover:border-foreground/25 focus:ring-4 ${
      err
        ? "border-danger focus:border-danger focus:ring-danger/15"
        : "border-border focus:border-brand focus:ring-brand/15"
    }`;
  const labelClass = "mb-1.5 block text-[13px] font-semibold text-foreground/85";
  const iconClass = "pointer-events-none absolute left-3.5 top-[2.5rem] h-4 w-4 text-muted";

  return (
    <div
      className={`fixed inset-0 z-50 flex items-end justify-center bg-[#0e0a1a]/60 p-0 backdrop-blur-sm sm:items-center sm:p-4 ${assemble ? "lead-modal-backdrop" : "modal-backdrop"}`}
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="lead-capture-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        // `max-h-[92dvh] overflow-y-auto` — the on-screen keyboard can push
        // a tall card past a short mobile viewport; scrolling keeps the
        // submit button reachable.
        className={`scrollbar-brand relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-border bg-surface shadow-2xl shadow-black/30 sm:rounded-3xl ${assemble ? "lead-modal-card" : "modal-card"}`}
      >
        <div aria-hidden className="h-1 w-full bg-gradient-to-r from-brand via-[#ff7a45] to-[#f5b84a]" />
        <button
          onClick={onCancel}
          aria-label={t("common.close")}
          style={assemble ? pieceStyle(60, 0, 220) : undefined}
          className={`absolute right-3 top-4 z-10 flex h-9 w-9 items-center justify-center rounded-full text-muted transition hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${assemble ? "lead-piece" : ""}`}
        >
          <X className="h-4 w-4" />
        </button>
        <div className="px-6 pb-6 pt-6 sm:px-7">
          <div className="mb-4 flex justify-center">
            <span className="relative">
              <span aria-hidden className="absolute -inset-2 rounded-full bg-brand/10 blur-md" />
              <AgencyBadge
                logoUrl={logoUrl}
                name={agencyName}
                className="lead-piece relative h-16 w-16 text-lg shadow-md ring-4 ring-brand/10"
                style={assemble ? pieceStyle(0, -44, 60) : undefined}
              />
            </span>
          </div>
          <h3
            id="lead-capture-title"
            style={assemble ? pieceStyle(-60, 0, 220) : undefined}
            className={`text-center font-display text-2xl font-semibold tracking-tight ${assemble ? "lead-piece" : ""}`}
          >
            {title ?? t("leadCapture.title")}
          </h3>
          <p
            style={assemble ? pieceStyle(70, 0, 340) : undefined}
            className={`mx-auto mb-6 mt-2 max-w-xs text-center text-sm leading-relaxed text-muted ${assemble ? "lead-piece" : ""}`}
          >
            {description ?? t("leadCapture.description")}
          </p>
          <form onSubmit={submit} noValidate className="space-y-4">
            <div style={assemble ? pieceStyle(-70, 0, 460) : undefined} className={`relative ${assemble ? "lead-piece" : ""}`}>
              <label htmlFor="lead-name" className={labelClass}>
                {t("leadCapture.name")}
              </label>
              <User className={iconClass} aria-hidden />
              <input
                id="lead-name"
                autoFocus
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex Morgan"
                aria-invalid={Boolean(nameError)}
                className={fieldClass(nameError)}
              />
              {nameError && <p className="mt-1.5 text-xs font-medium text-danger">{nameError}</p>}
            </div>
            <div style={assemble ? pieceStyle(70, 0, 580) : undefined} className={`relative ${assemble ? "lead-piece" : ""}`}>
              <label htmlFor="lead-email" className={labelClass}>
                {t("leadCapture.email")}
              </label>
              <Mail className={iconClass} aria-hidden />
              <input
                id="lead-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@example.com"
                aria-invalid={Boolean(emailError)}
                className={fieldClass(emailError)}
              />
              {emailError && <p className="mt-1.5 text-xs font-medium text-danger">{emailError}</p>}
            </div>
            <div style={assemble ? pieceStyle(0, 56, 700) : undefined} className={assemble ? "lead-piece" : undefined}>
              <label htmlFor="lead-phone" className={labelClass}>
                {t("leadCapture.phone")}
              </label>
              <PhoneInput id="lead-phone" value={phone} onChange={setPhone} error={Boolean(phoneError)} />
              {phoneError && <p className="mt-1.5 text-xs font-medium text-danger">{phoneError}</p>}
            </div>
            <div
              style={assemble ? pieceStyle(0, 60, 820) : undefined}
              className={`flex flex-col gap-2.5 pt-2 ${assemble ? "lead-piece" : ""}`}
            >
              <button
                type="submit"
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-brand-foreground shadow-lg shadow-brand/25 transition hover:bg-brand-hover hover:shadow-xl hover:shadow-brand/30 active:translate-y-px focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/30"
              >
                {submitLabel ?? t("leadCapture.submit")}
                <ArrowRight className="h-4 w-4 rtl:rotate-180" />
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="h-10 w-full rounded-xl text-sm font-medium text-muted transition hover:bg-foreground/5 hover:text-foreground"
              >
                {t("leadCapture.cancel")}
              </button>
            </div>
            <p className="flex items-center justify-center gap-1.5 text-center text-[11px] text-muted">
              <Lock className="h-3 w-3" aria-hidden />
              {t("leadCapture.privacy")}
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}
