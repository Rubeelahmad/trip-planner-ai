"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import LeadCaptureModal from "@/components/chat/LeadCaptureModal";
import { Button, Spinner } from "@/components/ui";
import { getStoredLeadInfo, hasCompleteLeadInfo, setStoredLeadInfo, type LeadInfo } from "@/lib/leadInfo";

/**
 * Gates a page behind having the traveller's name/email/phone on file —
 * used for "Plan with AI", Flights and Hotels quick search, which
 * otherwise let someone run searches anonymously (the existing
 * lead-capture prompt only fired later, at PDF download / enquiry).
 *
 * Checked once per browser (localStorage — see lib/leadInfo.ts), same
 * store the download/enquiry flows already read and write, so filling
 * this in once here also means those later prompts never ask again
 * either, and vice versa.
 */
export default function RequireLeadInfo({
  children,
  title = "Let's get started",
  description = "Tell us who you are so we can personalise your planning and keep you posted on your trip.",
}: {
  children: React.ReactNode;
  title?: string;
  description?: string;
}) {
  // Undetermined until the client-only localStorage check runs (avoids a
  // hydration mismatch — server and first client paint both show the
  // loading state; the real answer only exists in the browser). One state
  // value, set once, rather than several setState calls inside the effect.
  const [state, setState] = useState<{ checked: boolean; ready: boolean }>({ checked: false, ready: false });
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    // The localStorage read only exists in the browser, so it can only
    // happen post-mount — queued as a microtask (a "callback", per this
    // repo's react-hooks/set-state-in-effect rule) rather than called
    // synchronously in the effect body, same pattern DashboardShell uses
    // for its own post-mount auth check.
    queueMicrotask(() => {
      const complete = hasCompleteLeadInfo(getStoredLeadInfo());
      setState({ checked: true, ready: complete });
      if (!complete) setShowModal(true);
    });
  }, []);

  function handleSubmit(info: LeadInfo) {
    setStoredLeadInfo(info);
    setShowModal(false);
    setState({ checked: true, ready: true });
  }

  if (!state.checked) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (!state.ready) {
    return (
      <>
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 px-4 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-brand/10 text-brand">
            <Sparkles className="h-5 w-5" />
          </span>
          <p className="max-w-sm text-sm text-muted">
            Tell us a little about yourself to start planning — it only takes a moment, and you won&apos;t be asked
            again.
          </p>
          <Button onClick={() => setShowModal(true)}>Get started</Button>
        </div>
        {showModal && (
          <LeadCaptureModal
            initial={getStoredLeadInfo()}
            onCancel={() => setShowModal(false)}
            onSubmit={handleSubmit}
            title={title}
            description={description}
            submitLabel="Continue"
          />
        )}
      </>
    );
  }

  return <>{children}</>;
}
