"use client";

/** A tiny store for "what happened with that payment" so any checkout flow (an agency buying credits, a traveller
 * paying for a flight or hotel) can show the same professional result modal. The modal itself is
 * components/payment/PaymentResultHost.tsx, mounted once in the dashboard shell and the traveller layout. */

export interface ReceiptData {
  receiptNo: string;
  date: string;
  billedTo: string;
  description: string;
  amount: string;
  credits?: number;
  reference?: string;
  status: "Paid";
}

export interface PaymentAction {
  label: string;
  kind?: "primary" | "secondary";
  href?: string;
  onClick?: () => void;
  /** Close the modal after running onClick / before following the link. Default true. */
  closes?: boolean;
}

export interface PaymentResult {
  status: "success" | "pending" | "failed";
  title: string;
  message: string;
  /** Translation keys that win over title / message when set (for callers that have no translator in scope). */
  titleKey?: string;
  messageKey?: string;
  /** Label / value rows (invoice number, amount, plan…). */
  details?: { label: string; value: string }[];
  /** A copyable reference (invoice number, Paddle transaction id, booking reference). */
  reference?: string;
  /** Bullet suggestions, used by failures. */
  tips?: string[];
  receipt?: ReceiptData;
  actions?: PaymentAction[];
  /** A small footnote under the details (for example "A receipt has been emailed to you"). */
  note?: string;
  /** False while something is still being confirmed, so the modal can't be dismissed mid-way. Default true. */
  dismissible?: boolean;
}

type Listener = () => void;
let current: PaymentResult | null = null;
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((l) => l());
}

export function showPaymentResult(result: PaymentResult): void {
  current = result;
  emit();
}

/** The traveller's "payment received, confirming your booking" card, shown until the page moves on to the confirmation. */
export function showBookingConfirming(reference?: string): void {
  showPaymentResult({
    status: "pending",
    dismissible: false,
    title: "Payment received",
    message: "Thank you. We're confirming your booking now.",
    titleKey: "payResult.bookingTitle",
    messageKey: "payResult.bookingMessage",
    reference,
  });
}

export function closePaymentResult(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function subscribePaymentResult(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPaymentResult(): PaymentResult | null {
  return current;
}
