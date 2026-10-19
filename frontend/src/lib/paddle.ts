"use client";

/** Thin wrapper around Paddle.js v2 (loaded from Paddle's CDN, not
 * bundled — same "load the SDK lazily, only when actually needed" pattern
 * as jsPDF in lib/pdf.ts) for the agency billing page's checkout overlay.
 * Paddle Checkout is fundamentally different from Stripe Checkout here:
 * Stripe redirects the whole page to a hosted URL and back; Paddle opens
 * an inline modal on the current page and reports completion via an
 * in-page JS event instead of a return-URL redirect — see
 * app/platform/paddle_gateway.py's docstring for the full comparison. */

interface PaddleCheckoutCompletedEvent {
  name: string;
  data?: { custom_data?: { invoice_id?: string; booking_lead_id?: string } };
}

interface PaddleGlobal {
  Environment: { set: (env: "sandbox" | "production") => void };
  Initialize: (opts: { token: string; eventCallback: (event: PaddleCheckoutCompletedEvent) => void }) => void;
  Checkout: { open: (opts: { transactionId: string }) => void };
}

declare global {
  interface Window {
    Paddle?: PaddleGlobal;
  }
}

const PADDLE_SCRIPT_SRC = "https://cdn.paddle.com/paddle/v2/paddle.js";

let loadPromise: Promise<void> | null = null;
let completedHandlers: Array<(invoiceId: number) => void> = [];
let bookingCompletedHandlers: Array<(leadId: number) => void> = [];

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
        if (event.name !== "checkout.completed") return;
        const invoiceId = Number(event.data?.custom_data?.invoice_id);
        if (Number.isFinite(invoiceId)) completedHandlers.forEach((h) => h(invoiceId));
        const leadId = Number(event.data?.custom_data?.booking_lead_id);
        if (Number.isFinite(leadId)) bookingCompletedHandlers.forEach((h) => h(leadId));
      },
    });
  });
  return loadPromise;
}

/** Registers a callback for when the checkout overlay reports
 * checkout.completed for a given invoice — returns an unsubscribe
 * function, same pattern as a DOM event listener cleanup. */
export function onPaddleCheckoutCompleted(handler: (invoiceId: number) => void): () => void {
  completedHandlers.push(handler);
  return () => {
    completedHandlers = completedHandlers.filter((h) => h !== handler);
  };
}

/** Registers a callback for when the checkout overlay reports
 * checkout.completed for a traveler flight/hotel "Book Now" transaction
 * (custom_data.booking_lead_id, not an agency invoice) — returns an
 * unsubscribe function, same pattern as onPaddleCheckoutCompleted above. */
export function onPaddleBookingCompleted(handler: (leadId: number) => void): () => void {
  bookingCompletedHandlers.push(handler);
  return () => {
    bookingCompletedHandlers = bookingCompletedHandlers.filter((h) => h !== handler);
  };
}

export function openPaddleCheckout(transactionId: string): void {
  if (!window.Paddle) {
    throw new Error("Paddle.js isn't loaded yet — call initPaddle() first.");
  }
  window.Paddle.Checkout.open({ transactionId });
}
