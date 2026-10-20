"use client";

/** Thin wrapper around Paddle.js v2 (loaded from Paddle's CDN, not
 * bundled — same "load the SDK lazily, only when actually needed" pattern
 * as jsPDF in lib/pdf.ts) for the agency billing page's checkout overlay.
 * Paddle Checkout is fundamentally different from Stripe Checkout here:
 * Stripe redirects the whole page to a hosted URL and back; Paddle opens
 * an inline modal on the current page and reports completion via an
 * in-page JS event instead of a return-URL redirect — see
 * app/platform/paddle_gateway.py's docstring for the full comparison.
 *
 * Paddle's own success / error screens are replaced by ours (see
 * components/payment/PaymentResultHost.tsx): on checkout.completed and on a failure the overlay is closed and the
 * event is handed to the handlers below, which show the result modal. */

interface PaddleCheckoutEvent {
  name: string;
  data?: {
    transaction_id?: string;
    currency_code?: string;
    totals?: { total?: number | string };
    customer?: { email?: string };
    custom_data?: { invoice_id?: string; booking_lead_id?: string };
  };
  error?: { type?: string; code?: string; detail?: string };
}

interface PaddleGlobal {
  Environment: { set: (env: "sandbox" | "production") => void };
  Initialize: (opts: { token: string; eventCallback: (event: PaddleCheckoutEvent) => void }) => void;
  Checkout: { open: (opts: { transactionId: string }) => void; close?: () => void };
}

declare global {
  interface Window {
    Paddle?: PaddleGlobal;
  }
}

export interface PaddleCompletedInfo {
  transactionId: string | null;
  /** Minor units as Paddle reports them (cents), when present. */
  total: number | null;
  currency: string | null;
  email: string | null;
}

export interface PaddleFailure {
  transactionId: string | null;
  code: string | null;
  detail: string | null;
  invoiceId: number | null;
  bookingLeadId: number | null;
}

const PADDLE_SCRIPT_SRC = "https://cdn.paddle.com/paddle/v2/paddle.js";
const FAILURE_EVENTS = new Set(["checkout.error", "checkout.failed", "checkout.payment.failed"]);

let loadPromise: Promise<void> | null = null;
let completedHandlers: Array<(invoiceId: number, info: PaddleCompletedInfo) => void> = [];
let bookingCompletedHandlers: Array<(leadId: number, info: PaddleCompletedInfo) => void> = [];
let failureHandlers: Array<(failure: PaddleFailure) => void> = [];
let lastTransactionId: string | null = null;

function loadScript(): Promise<void> {
  if (window.Paddle) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PADDLE_SCRIPT_SRC;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Paddle.js"));
    document.head.appendChild(script);
  });
}

function closeOverlay() {
  try {
    window.Paddle?.Checkout.close?.();
  } catch {
    // already closed
  }
}

/** Idempotent — safe to call on every render of the billing page; only the
 * first call actually loads the script and initializes. */
export async function initPaddle(clientSideToken: string, environment: "sandbox" | "production"): Promise<void> {
  if (loadPromise) return loadPromise;
  loadPromise = loadScript().then(() => {
    const paddle = window.Paddle;
    if (!paddle) throw new Error("Paddle.js loaded but window.Paddle is missing");
    if (environment === "sandbox") paddle.Environment.set("sandbox");
    paddle.Initialize({
      token: clientSideToken,
      eventCallback: (event) => {
        if (event.name === "checkout.completed") {
          const total = Number(event.data?.totals?.total);
          const info: PaddleCompletedInfo = {
            transactionId: event.data?.transaction_id ?? lastTransactionId,
            total: Number.isFinite(total) ? total : null,
            currency: event.data?.currency_code ?? null,
            email: event.data?.customer?.email ?? null,
          };
          // Our own result modal replaces Paddle's success screen.
          closeOverlay();
          const invoiceId = Number(event.data?.custom_data?.invoice_id);
          if (Number.isFinite(invoiceId)) completedHandlers.forEach((h) => h(invoiceId, info));
          const leadId = Number(event.data?.custom_data?.booking_lead_id);
          if (Number.isFinite(leadId)) bookingCompletedHandlers.forEach((h) => h(leadId, info));
          return;
        }
        if (FAILURE_EVENTS.has(event.name)) {
          const invoiceId = Number(event.data?.custom_data?.invoice_id);
          const leadId = Number(event.data?.custom_data?.booking_lead_id);
          closeOverlay();
          failureHandlers.forEach((h) =>
            h({
              transactionId: event.data?.transaction_id ?? lastTransactionId,
              code: event.error?.code ?? null,
              detail: event.error?.detail ?? null,
              invoiceId: Number.isFinite(invoiceId) ? invoiceId : null,
              bookingLeadId: Number.isFinite(leadId) ? leadId : null,
            })
          );
        }
      },
    });
  });
  return loadPromise;
}

/** Registers a callback for when the checkout overlay reports
 * checkout.completed for a given invoice — returns an unsubscribe
 * function, same pattern as a DOM event listener cleanup. */
export function onPaddleCheckoutCompleted(handler: (invoiceId: number, info: PaddleCompletedInfo) => void): () => void {
  completedHandlers.push(handler);
  return () => {
    completedHandlers = completedHandlers.filter((h) => h !== handler);
  };
}

/** Registers a callback for when the checkout overlay reports
 * checkout.completed for a traveler flight/hotel "Book Now" transaction
 * (custom_data.booking_lead_id, not an agency invoice) — returns an
 * unsubscribe function, same pattern as onPaddleCheckoutCompleted above. */
export function onPaddleBookingCompleted(handler: (leadId: number, info: PaddleCompletedInfo) => void): () => void {
  bookingCompletedHandlers.push(handler);
  return () => {
    bookingCompletedHandlers = bookingCompletedHandlers.filter((h) => h !== handler);
  };
}

/** Registers a callback for a checkout that failed (card declined, an error in the overlay…). The overlay is already
 * closed by then. */
export function onPaddleCheckoutFailed(handler: (failure: PaddleFailure) => void): () => void {
  failureHandlers.push(handler);
  return () => {
    failureHandlers = failureHandlers.filter((h) => h !== handler);
  };
}

export function openPaddleCheckout(transactionId: string): void {
  if (!window.Paddle) {
    throw new Error("Paddle.js isn't loaded yet — call initPaddle() first.");
  }
  lastTransactionId = transactionId;
  window.Paddle.Checkout.open({ transactionId });
}

/** The transaction most recently opened in this tab (used to offer "Try again"). */
export function lastPaddleTransactionId(): string | null {
  return lastTransactionId;
}
