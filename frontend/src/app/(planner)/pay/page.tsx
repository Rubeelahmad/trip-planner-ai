"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import clsx from "clsx";
import { CheckCircle2, Clock, CreditCard, Link2Off, LifeBuoy, RefreshCw, ShieldCheck, TriangleAlert, XCircle } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { Button, Card, Spinner } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { paymentsApi, type PayResolve } from "@/lib/b2bApi";
import { formatPrice } from "@/lib/format";

type Phase = PayResolve | { state: "loading" } | { state: "confirming" };

const POLL_MS = 4000;

/** The page a payment link opens. It never decides anything itself: the server says whether this payment can be made
 * (ready), is being collected (processing), is done (paid), or is closed (expired / cancelled / failed / invalid). Only
 * "ready" opens a checkout, so refreshing, reopening the link or pressing back after paying can never charge again.
 * The payment provider is the server's business: a provider with a hosted page is opened by redirect, and the test (sandbox)
 * provider shows a clearly labelled test panel. There is no provider-specific code in the browser. */
function PayView() {
  const params = useSearchParams();
  const tenant = useTenant();
  const token = params.get("t");
  const txn = params.get("txn") ?? params.get("_ptxn");
  const agency = params.get("agency");
  const [phase, setPhase] = useState<Phase>({ state: "loading" });
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const opened = useRef(false);

  const resolve = useCallback(async (): Promise<PayResolve | null> => {
    try {
      return await paymentsApi.resolvePay({ t: token, txn, agency });
    } catch {
      return null;
    }
  }, [token, txn, agency]);

  /** Where the browser goes once the payment is done: the page that polls the booking (the placeholder is the provider reference). */
  const finishUrl = useCallback((res: PayResolve) => (res.success_url ?? "").replace("{CHECKOUT_SESSION_ID}", encodeURIComponent(res.reference ?? "")), []);

  /** Opens the provider's hosted checkout. Without one (the sandbox) the test panel below is the checkout. */
  const openCheckout = useCallback((res: PayResolve) => {
    setCheckoutError(null);
    if (res.checkout_url) {
      window.location.assign(res.checkout_url);
      return;
    }
    if (!res.sandbox) setCheckoutError("We couldn't open the payment page. Please try again or ask your travel agent for a new link.");
  }, []);

  const sandboxPay = useCallback(async (outcome: "success" | "fail") => {
    if (!token) return;
    setBusy(true);
    setCheckoutError(null);
    try {
      const res = await paymentsApi.sandboxPay(token, outcome);
      setPhase(res);
      if (res.state === "paid") {
        const next = finishUrl(res) || null;
        if (next) window.location.assign(next);
      } else if (outcome === "fail") {
        setCheckoutError("The test payment was declined. Nothing was charged; you can try again.");
      }
    } catch (e) {
      setCheckoutError(e instanceof Error ? e.message : "The test payment could not be completed.");
    } finally {
      setBusy(false);
    }
  }, [token, finishUrl]);

  // First look, and a poll while a payment is being collected or confirmed.
  useEffect(() => {
    if (!token && !txn) {
      queueMicrotask(() => setPhase({ state: "invalid", can_pay: false }));
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async (first: boolean) => {
      const res = await resolve();
      if (cancelled) return;
      if (res === null) {
        setPhase((p) => (p.state === "loading" || first ? { state: "unavailable", can_pay: false } : p));
      } else {
        setPhase(res);
        if (res.state === "ready" && first && !opened.current) {
          opened.current = true;
          openCheckout(res);
        }
      }
      const next = res?.state;
      if (next === "processing" || (next === "unavailable" && !first)) timer = setTimeout(() => void tick(false), POLL_MS);
    };
    void tick(true);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [resolve, openCheckout, token, txn]);

  const contact = tenant.agency?.contact_email;
  const pay = phase.state === "loading" || phase.state === "confirming" ? null : phase;
  const amount = pay?.amount_cents != null && pay.currency ? formatPrice(pay.amount_cents / 100, pay.currency) : null;
  const confirmationHref = tenant.href(`/flights/booking-confirmation?session_id=${encodeURIComponent(pay?.reference ?? "")}`);
  const refundHref = tenant.href(`/refund?txn=${encodeURIComponent(pay?.reference ?? "")}`);

  const shell = (tone: "ok" | "wait" | "bad" | "info", Icon: typeof Clock, title: string, body: string, extra?: React.ReactNode) => (
    <Card className="w-full overflow-hidden p-0">
      <div aria-hidden className={clsx("h-1.5 w-full bg-linear-to-r", tone === "ok" ? "from-emerald-500 to-teal-400" : tone === "bad" ? "from-rose-500 to-red-400" : tone === "wait" ? "from-amber-400 to-orange-400" : "from-brand to-accent")} />
      <div className="p-8 text-center">
        <span
          className={clsx(
            "mx-auto flex h-16 w-16 items-center justify-center rounded-full ring-8",
            tone === "ok" ? "bg-emerald-500/10 text-emerald-500 ring-emerald-500/20" : tone === "bad" ? "bg-rose-500/10 text-rose-500 ring-rose-500/20" : tone === "wait" ? "bg-amber-500/10 text-amber-500 ring-amber-500/20" : "bg-brand/10 text-brand ring-brand/15"
          )}
        >
          <Icon className="h-8 w-8" aria-hidden />
        </span>
        <h1 className="font-display mt-5 text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">{body}</p>
        {amount && <p className="mt-4 text-3xl font-bold tabular-nums">{amount}</p>}
        {extra}
        {pay?.agency_name && <p className="mt-5 text-xs text-muted">Payment to {pay.agency_name}</p>}
      </div>
    </Card>
  );

  const help = contact ? (
    <a href={`mailto:${contact}`} className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
      <LifeBuoy className="h-4 w-4" aria-hidden /> Contact {tenant.agency?.name ?? "your travel agent"}
    </a>
  ) : (
    <p className="mt-5 text-sm text-muted">Please ask your travel agent for a new link.</p>
  );

  let body: React.ReactNode;
  if (phase.state === "loading") {
    body = (
      <Card className="w-full p-8 text-center">
        <Spinner className="mx-auto h-7 w-7" />
        <p className="mt-4 text-sm text-muted">Checking your payment link…</p>
      </Card>
    );
  } else if (phase.state === "confirming") {
    body = shell("wait", Clock, "Confirming your payment", "This only takes a moment. Please keep this page open and don't pay again.", <Spinner className="mx-auto mt-5 h-6 w-6" />);
  } else if (phase.state === "ready") {
    body = shell(
      "info",
      CreditCard,
      phase.previous_attempt_failed ? "Your last payment didn't go through" : phase.sandbox ? "Test payment" : "Complete your payment",
      phase.previous_attempt_failed
        ? "Nothing was charged for that attempt. You can try again with the same or another card."
        : phase.sandbox
          ? "This is a sandbox checkout used for testing. No real money moves and no card is needed."
          : "You'll be taken to our secure payment page. If you were not redirected, open it again below.",
      phase.sandbox ? (
        <>
          <p className="mx-auto mt-4 max-w-xs rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs font-medium text-warning">
            Sandbox payment: for development and testing only.
          </p>
          <div className="mt-5 flex flex-col gap-2">
            <Button onClick={() => void sandboxPay("success")} disabled={busy} icon={CreditCard}>
              Complete test payment
            </Button>
            <Button variant="secondary" onClick={() => void sandboxPay("fail")} disabled={busy}>
              Simulate a failed payment
            </Button>
          </div>
          {checkoutError && <p className="mt-3 text-sm text-danger">{checkoutError}</p>}
        </>
      ) : (
        <>
          <Button className="mt-5" onClick={() => openCheckout(phase)} icon={CreditCard}>
            Open secure checkout
          </Button>
          {checkoutError && <p className="mt-3 text-sm text-danger">{checkoutError}</p>}
          <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Payments are processed securely. Nothing is charged until you confirm.
          </p>
        </>
      )
    );
  } else if (phase.state === "processing") {
    body = shell("wait", Clock, "Your payment is being verified", "We're waiting for your bank to confirm. Please don't pay again: this page updates by itself and your booking is safe.", <Spinner className="mx-auto mt-5 h-6 w-6" />);
  } else if (phase.state === "paid") {
    const outcome = phase.booking_outcome;
    const issue = outcome === "issue";
    body = shell(
      issue ? "wait" : "ok",
      issue ? TriangleAlert : CheckCircle2,
      issue ? "Payment received, we're finishing your booking" : outcome === "hotel" || outcome === "pending" ? "Payment received" : "Payment received, booking confirmed",
      issue
        ? "Your payment went through, but we couldn't issue your ticket automatically. An agent will contact you to rebook or refund you in full. You don't need to pay again."
        : outcome === "hotel"
          ? "An agent will contact you shortly to confirm your booking. If another payment is needed, we'll send you a secure link."
          : outcome === "pending"
            ? "We're confirming your booking now. This usually takes a few seconds."
            : "Thank you. Your booking is confirmed and your details have been sent to you.",
      <>
        {phase.reference && <p className="mt-4 font-mono text-xs text-muted">Payment reference: {phase.reference}</p>}
        {phase.booking_reference && <p className="mt-2 font-mono text-lg font-bold tracking-widest">{phase.booking_reference}</p>}
        <div className="mt-6 flex flex-col gap-2">
          <Link href={confirmationHref}>
            <Button className="w-full">View booking details</Button>
          </Link>
          <Link href={refundHref} className="text-sm font-semibold text-muted hover:text-foreground">
            Need a refund?
          </Link>
        </div>
        <p className="mt-4 text-xs text-muted">This link can&apos;t be used to pay again.</p>
      </>
    );
  } else if (phase.state === "expired") {
    body = shell("bad", Link2Off, "This payment link has expired", "For your security, payment links only work for a limited time. Nothing was charged.", help);
  } else if (phase.state === "cancelled") {
    body = shell("bad", Link2Off, "This payment link is no longer active", "It was replaced by a newer link or cancelled. Please use the latest link you were sent, or ask for a new one. Nothing was charged.", help);
  } else if (phase.state === "failed") {
    body = shell("bad", XCircle, "This payment could not be completed", "The payment was not successful and nothing was charged. Please ask for a new payment link to try again.", help);
  } else if (phase.state === "unavailable") {
    body = shell("wait", RefreshCw, "We couldn't check your payment just now", "This is on our side. Please wait a moment: we'll try again automatically. If you already paid, you won't be charged twice.", <Spinner className="mx-auto mt-5 h-6 w-6" />);
  } else {
    body = shell("bad", Link2Off, "This payment link isn't valid", "The link may be incomplete or wrong. Please ask your travel agent for a new one.", help);
  }

  return <div className="mx-auto flex w-full max-w-md flex-1 items-center px-4 py-16">{body}</div>;
}

export default function PayPage() {
  return (
    <PortalShell>
      <Suspense fallback={null}>
        <PayView />
      </Suspense>
    </PortalShell>
  );
}
