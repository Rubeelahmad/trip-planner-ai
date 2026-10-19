"use client";

import { useState, type CSSProperties } from "react";
import { X } from "lucide-react";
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

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 ${assemble ? "lead-modal-backdrop" : ""}`}
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="lead-capture-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        // `max-h-[90dvh] overflow-y-auto` — without it, this card (3 text
        // fields + description + optional badge, all in one block with no
        // scroll escape hatch) could overflow a short mobile viewport, or
        // get pushed past it entirely once the on-screen keyboard opens
        // while filling a field, with the submit button left unreachable.
        className={`max-h-[90dvh] w-full max-w-sm overflow-y-auto rounded-3xl border border-border bg-surface p-6 shadow-2xl ${assemble ? "lead-modal-card" : ""}`}
      >
        {assemble && (
          <div className="mb-4 flex justify-center">
            <AgencyBadge
              logoUrl={logoUrl}
              name={agencyName}
              className="lead-piece h-16 w-16 text-lg shadow-sm"
              style={pieceStyle(0, -44, 60)}
            />
          </div>
        )}
        <div className="mb-1.5 flex items-center justify-between">
          <h3
            id="lead-capture-title"
            style={assemble ? pieceStyle(-60, 0, 220) : undefined}
            className={`text-lg font-semibold tracking-tight ${assemble ? "lead-piece" : ""}`}
          >
            {title ?? t("leadCapture.title")}
          </h3>
          <button
            onClick={onCancel}
            aria-label={t("common.close")}
            style={assemble ? pieceStyle(60, 0, 220) : undefined}
            className={`rounded-full p-1.5 text-muted transition hover:bg-foreground/5 hover:text-foreground ${assemble ? "lead-piece" : ""}`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p
          style={assemble ? pieceStyle(70, 0, 340) : undefined}
          className={`mb-5 text-sm leading-relaxed text-muted ${assemble ? "lead-piece" : ""}`}
        >
          {description ?? t("leadCapture.description")}
        </p>
        <form onSubmit={submit} noValidate className="space-y-3.5">
          <div style={assemble ? pieceStyle(-70, 0, 460) : undefined} className={assemble ? "lead-piece" : undefined}>
            <label htmlFor="lead-name" className="mb-1 block text-xs font-medium text-muted">
              {t("leadCapture.name")}
            </label>
            <input
              id="lead-name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alex Morgan"
              className={`w-full rounded-xl border bg-background px-3.5 py-2.5 text-sm outline-none transition focus:ring-2 ${
                nameError
                  ? "border-danger focus:border-danger focus:ring-danger/20"
                  : "border-border focus:border-brand focus:ring-brand/20"
              }`}
            />
            {nameError && <p className="mt-1 text-[11px] text-danger">{nameError}</p>}
          </div>
          <div style={assemble ? pieceStyle(70, 0, 580) : undefined} className={assemble ? "lead-piece" : undefined}>
            <label htmlFor="lead-email" className="mb-1 block text-xs font-medium text-muted">
              {t("leadCapture.email")}
            </label>
            <input
              id="lead-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alex@example.com"
              className={`w-full rounded-xl border bg-background px-3.5 py-2.5 text-sm outline-none transition focus:ring-2 ${
                emailError
                  ? "border-danger focus:border-danger focus:ring-danger/20"
                  : "border-border focus:border-brand focus:ring-brand/20"
              }`}
            />
            {emailError && <p className="mt-1 text-[11px] text-danger">{emailError}</p>}
          </div>
          <div style={assemble ? pieceStyle(0, 56, 700) : undefined} className={assemble ? "lead-piece" : undefined}>
            <label htmlFor="lead-phone" className="mb-1 block text-xs font-medium text-muted">
              {t("leadCapture.phone")}
            </label>
            <PhoneInput id="lead-phone" value={phone} onChange={setPhone} error={Boolean(phoneError)} />
            {phoneError && <p className="mt-1 text-[11px] text-danger">{phoneError}</p>}
          </div>
          <div
            style={assemble ? pieceStyle(0, 60, 820) : undefined}
            className={`flex gap-2 pt-2 ${assemble ? "lead-piece" : ""}`}
          >
            <button
              type="submit"
              className="flex-1 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover"
            >
              {submitLabel ?? t("leadCapture.submit")}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl border border-border px-4 py-2.5 text-sm text-muted transition hover:text-foreground"
            >
              {t("leadCapture.cancel")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
