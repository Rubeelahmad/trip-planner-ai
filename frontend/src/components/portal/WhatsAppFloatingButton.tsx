"use client";

/** A floating "chat on WhatsApp" widget, bottom-right on every
 * traveler-facing page (see PortalShell) — shown only once an agency has
 * actually connected a WhatsApp number (tenant.agency.whatsapp_number;
 * null on the platform's own marketplace site and for any agency that
 * hasn't connected one yet, see PublicBranding/TenantProvider).
 *
 * Two-step, Intercom/Crisp-style widget rather than a bare wa.me link:
 * the bubble opens a small branded card (agency logo, reply-time line,
 * a couple of quick-start prompts) and only THEN hands off to WhatsApp —
 * via the same whatsappHref helper the rest of the portal already uses
 * for "message the agency" links, with a prefilled message the traveler
 * can edit or send as-is. Styled in the agency's own brand color
 * (var(--brand)) rather than a fixed WhatsApp green, so it matches
 * whatever theming the agency picked for the rest of their site.
 *
 * Opens on hover (desktop) as well as on click/tap (touch, keyboard) —
 * a short close delay on mouse-leave means moving the pointer from the
 * bubble up into the card doesn't flicker it shut.
 *
 * A one-time attention bubble pops up a few seconds after page load (not
 * an infinite pulse — that reads as naggy on longer sessions) and a
 * dismiss persists per agency in localStorage for a cooldown period, so
 * closing the widget keeps it closed for the rest of that visit without
 * hiding it forever — it reappears on its own after DISMISS_COOLDOWN_MS. */
import { useEffect, useRef, useState } from "react";
import { useTenant } from "@/components/portal/TenantProvider";
import { whatsappHref } from "@/components/portal/search/utils";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const DISMISS_PREFIX = "ptt_whatsapp_widget_dismissed";
const ATTENTION_DELAY_MS = 4000;
const ATTENTION_AUTO_HIDE_MS = 8000;
// Small grace period before a mouse-leave actually closes the card, so
// crossing the gap between the bubble and the card above it doesn't
// flicker it shut mid-hover.
const HOVER_CLOSE_DELAY_MS = 250;
// How long a dismiss sticks before the widget reappears on its own — a
// permanent hide felt like a dead end once closed; an hour is enough to
// not re-nag the same browsing session while still coming back later.
const DISMISS_COOLDOWN_MS = 60 * 60 * 1000;

function dismissKey(agencyKey: string | null): string {
  return `${DISMISS_PREFIX}:${agencyKey ?? "direct"}`;
}

function readDismissed(agencyKey: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    const dismissedAt = Number(window.localStorage.getItem(dismissKey(agencyKey)));
    return Number.isFinite(dismissedAt) && dismissedAt > 0 && Date.now() - dismissedAt < DISMISS_COOLDOWN_MS;
  } catch {
    return false;
  }
}

function persistDismissed(agencyKey: string | null) {
  try {
    window.localStorage.setItem(dismissKey(agencyKey), String(Date.now()));
  } catch {
    // storage blocked — the widget just reappears next visit, not fatal
  }
}

function WhatsAppGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="currentColor" aria-hidden>
      <path d="M16.004 3C9.377 3 4 8.373 4 15c0 2.236.615 4.33 1.687 6.127L4 29l8.073-1.653A11.94 11.94 0 0 0 16.004 27C22.63 27 28 21.627 28 15S22.63 3 16.004 3Zm0 21.818a9.78 9.78 0 0 1-4.99-1.37l-.358-.213-4.79.981.99-4.67-.233-.37A9.78 9.78 0 0 1 5.182 15c0-5.967 4.855-10.818 10.822-10.818 5.967 0 10.818 4.851 10.818 10.818 0 5.967-4.851 10.818-10.818 10.818Zm5.93-8.1c-.325-.163-1.922-.95-2.22-1.058-.298-.108-.515-.163-.732.163-.217.325-.841 1.058-1.031 1.276-.19.217-.38.244-.705.081-.325-.163-1.372-.506-2.613-1.612-.966-.861-1.618-1.925-1.808-2.25-.19-.325-.02-.5.143-.662.147-.146.325-.38.488-.57.163-.19.217-.326.325-.543.108-.217.054-.407-.027-.57-.081-.163-.732-1.763-1.003-2.415-.264-.634-.532-.548-.732-.558l-.624-.011c-.217 0-.57.081-.868.407-.298.325-1.136 1.111-1.136 2.71 0 1.6 1.163 3.146 1.326 3.363.163.217 2.288 3.494 5.543 4.9.775.335 1.38.535 1.851.685.778.248 1.486.213 2.046.129.624-.093 1.922-.786 2.193-1.546.27-.76.27-1.412.19-1.546-.081-.136-.298-.217-.624-.38Z" />
    </svg>
  );
}

export default function WhatsAppFloatingButton() {
  const { t } = useLanguage();
  const { agency, agencyKey, available } = useTenant();
  const number = agency?.whatsapp_number;

  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState(false);
  const [showAttention, setShowAttention] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    // The localStorage read only exists in the browser, so it can only
    // happen post-mount — queued as a microtask (per this repo's
    // react-hooks/set-state-in-effect rule), same pattern RequireLeadInfo
    // uses for its own post-mount localStorage check.
    queueMicrotask(() => setDismissed(readDismissed(agencyKey)));
  }, [agencyKey]);

  useEffect(() => {
    if (dismissed || !number) return;
    const timer = setTimeout(() => setShowAttention(true), ATTENTION_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dismissed, number]);

  useEffect(() => {
    if (!showAttention) return;
    const timer = setTimeout(() => setShowAttention(false), ATTENTION_AUTO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [showAttention]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useEffect(() => () => clearTimeout(closeTimerRef.current), []);

  if (!available || !number || dismissed) return null;

  const greetingHref = whatsappHref(number, t("portal.whatsappPrefill").replace("{agency}", agency?.name ?? ""));
  const planHref = whatsappHref(number, t("portal.whatsappQuickPromptPlan"));
  const bookingHref = whatsappHref(number, t("portal.whatsappQuickPromptBooking"));
  if (!greetingHref) return null;

  function handleDismiss(e: React.MouseEvent) {
    e.stopPropagation();
    persistDismissed(agencyKey);
    setDismissed(true);
    setOpen(false);
  }

  function toggleOpen() {
    setShowAttention(false);
    setOpen((v) => !v);
  }

  function handleMouseEnter() {
    clearTimeout(closeTimerRef.current);
    setShowAttention(false);
    setOpen(true);
  }

  function handleMouseLeave() {
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS);
  }

  return (
    <div
      ref={rootRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3 sm:bottom-6 sm:right-6"
    >
      {open && (
        <div className="whatsapp-pop-in w-72 max-w-[calc(100vw-2.5rem)] overflow-hidden rounded-2xl border border-border bg-surface shadow-xl shadow-black/10">
          <div className="flex items-start gap-3 bg-brand px-4 py-3.5 text-brand-foreground">
            {agency?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
              <img
                src={agency.logo_url}
                alt=""
                className="h-10 w-10 shrink-0 rounded-full border-2 border-brand-foreground/40 bg-surface object-contain"
              />
            ) : (
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-foreground/15">
                <WhatsAppGlyph className="h-6 w-6" />
              </span>
            )}
            <div className="min-w-0 pt-0.5">
              <p className="truncate text-sm font-semibold leading-tight">{agency?.name}</p>
              <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-brand-foreground/85">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-foreground" aria-hidden />
                {t("portal.whatsappWidgetReplyTime")}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label={t("common.dismiss")}
              className="ms-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-brand-foreground/80 transition hover:bg-brand-foreground/15 hover:text-brand-foreground"
            >
              ×
            </button>
          </div>
          <div className="space-y-2.5 px-4 py-3.5">
            <p className="text-sm text-foreground">{t("portal.whatsappWidgetGreeting")}</p>
            <div className="flex flex-col gap-1.5">
              {planHref && (
                <a
                  href={planHref}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl border border-border px-3 py-2 text-left text-xs font-medium text-foreground transition hover:border-brand/50 hover:bg-brand/5"
                >
                  {t("portal.whatsappQuickPromptPlan")}
                </a>
              )}
              {bookingHref && (
                <a
                  href={bookingHref}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl border border-border px-3 py-2 text-left text-xs font-medium text-foreground transition hover:border-brand/50 hover:bg-brand/5"
                >
                  {t("portal.whatsappQuickPromptBooking")}
                </a>
              )}
            </div>
            <a
              href={greetingHref}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover"
            >
              <WhatsAppGlyph className="h-4 w-4" />
              {t("portal.whatsappContinueButton")}
            </a>
          </div>
        </div>
      )}

      {!open && showAttention && (
        <div className="whatsapp-pop-in relative max-w-55 rounded-2xl rounded-br-sm border border-border bg-surface px-3.5 py-2.5 text-xs font-medium text-foreground shadow-lg shadow-black/10">
          {t("portal.whatsappAttentionBubble")}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowAttention(false);
            }}
            aria-label={t("common.dismiss")}
            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-foreground/10 text-[10px] font-bold text-muted transition hover:bg-foreground/20 hover:text-foreground"
          >
            ×
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={toggleOpen}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("portal.whatsappButtonLabel")}
        title={t("portal.whatsappButtonLabel")}
        className={`whatsapp-pop-in relative flex h-14 w-14 items-center justify-center rounded-full bg-brand text-brand-foreground shadow-lg shadow-black/20 transition hover:scale-105 hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:ring-offset-2 ${showAttention ? "whatsapp-pulse" : ""}`}
      >
        <WhatsAppGlyph className="h-7 w-7" />
      </button>
    </div>
  );
}
