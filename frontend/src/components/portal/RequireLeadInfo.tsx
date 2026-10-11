"use client";

import { useEffect, useState } from "react";
import LeadCaptureModal, { AgencyBadge } from "@/components/chat/LeadCaptureModal";
import { Button } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { getStoredLeadInfo, hasCompleteLeadInfo, setStoredLeadInfo, type LeadInfo } from "@/lib/leadInfo";

/** How long the page gets to itself before the lead-capture popup first
 * interrupts — long enough that it reads as "we noticed you're still
 * looking" rather than a wall blocking the site on arrival. */
const POPUP_DELAY_MS = 15_000;

/** Set once a visitor dismisses the popup without filling it in, so the
 * gate carries over to the next gated page they land on instead of
 * resetting on every navigation (a fresh un-gated page each time meant
 * the "wall" was trivially avoided by just clicking elsewhere). Cleared
 * the moment they do complete their details. */
const DECLINED_KEY = "ptt_lead_info_declined";

function readDeclined(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DECLINED_KEY) === "1";
  } catch {
    return false;
  }
}

function persistDeclined(): void {
  try {
    window.localStorage.setItem(DECLINED_KEY, "1");
  } catch {
    // storage blocked — the gate just won't carry across navigation
  }
}

function clearDeclined(): void {
  try {
    window.localStorage.removeItem(DECLINED_KEY);
  } catch {
    // nothing to clean up if it was never written
  }
}

/**
 * Prompts a visitor for their name/email/phone — used around "Plan with
 * AI", Flights and Hotels quick search. The page renders immediately
 * with no gate; if the browser doesn't already have complete lead info
 * on file, a popup assembles itself on screen ~15s later (see
 * LeadCaptureModal's `assemble` variant) rather than appearing instantly
 * or blocking anything underneath.
 *
 * If that popup gets dismissed without being filled in, the page DOES
 * then gate behind a "Get started" banner — the soft, delayed ask is a
 * nicer first impression than an instant wall, but someone who waves it
 * away still has to provide their details to actually use the page.
 *
 * Checked once per browser (localStorage — see lib/leadInfo.ts), same
 * store the download/enquiry flows already read and write, so filling
 * this in once here also means those later prompts never ask again
 * either, and vice versa.
 */
export default function RequireLeadInfo({
  children,
  title,
  description,
}: {
  children: React.ReactNode;
  title?: string;
  description?: string;
}) {
  const { t } = useLanguage();
  const { agency } = useTenant();
  const [ready, setReady] = useState(false);
  const [gated, setGated] = useState(false);
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    // The localStorage read only exists in the browser, so it can only
    // happen post-mount — queued as a microtask (per this repo's
    // react-hooks/set-state-in-effect rule) rather than called
    // synchronously in the effect body.
    let timer: ReturnType<typeof setTimeout> | undefined;
    queueMicrotask(() => {
      const complete = hasCompleteLeadInfo(getStoredLeadInfo());
      setReady(complete);
      if (complete) return;
      if (readDeclined()) {
        setGated(true);
      } else {
        timer = setTimeout(() => setShowModal(true), POPUP_DELAY_MS);
      }
    });
    return () => clearTimeout(timer);
  }, []);

  function handleSubmit(info: LeadInfo) {
    setStoredLeadInfo(info);
    clearDeclined();
    setShowModal(false);
    setGated(false);
    setReady(true);
  }

  function handleCancel() {
    setShowModal(false);
    if (!ready) {
      persistDeclined();
      setGated(true);
    }
  }

  return (
    <>
      {gated ? (
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 px-4 text-center">
          <AgencyBadge logoUrl={agency?.logo_url} name={agency?.name} className="h-12 w-12 text-sm" />
          <p className="max-w-sm text-sm text-muted">{t("requireLeadInfo.prompt")}</p>
          <Button onClick={() => setShowModal(true)}>{t("requireLeadInfo.getStarted")}</Button>
        </div>
      ) : (
        children
      )}
      {showModal && (
        <LeadCaptureModal
          assemble
          logoUrl={agency?.logo_url}
          agencyName={agency?.name}
          initial={getStoredLeadInfo()}
          onCancel={handleCancel}
          onSubmit={handleSubmit}
          title={title ?? t("requireLeadInfo.title")}
          description={description ?? t("requireLeadInfo.description")}
          submitLabel={t("leadCapture.continue")}
        />
      )}
    </>
  );
}
