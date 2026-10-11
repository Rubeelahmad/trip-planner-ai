"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, ChevronLeft, Clock, XCircle } from "lucide-react";
import { publicApi, type BookingStatus } from "@/lib/b2bApi";
import { Button, Card, Spinner } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { formatPrice } from "@/lib/format";

const POLL_INTERVAL_MS = 2500;
const MAX_POLLS = 16; // ~40s — the webhook normally beats this by a lot

/** Shared by both /flights/booking-confirmation and /hotels/booking-
 * confirmation — what's being confirmed is identical (a Stripe Checkout
 * Session that just redirected back here), only the "back to search"
 * link differs. Polls bookings/status since the Stripe webhook that
 * actually marks the booking "booked" (routers/stripe_webhook.py) can
 * take a few seconds to arrive, sometimes after the traveler's own
 * browser redirect does. */
export default function BookingConfirmationView({ backHref, backLabel }: { backHref: string; backLabel: string }) {
  const tenant = useTenant();
  const searchParams = useSearchParams();
  const sessionId = searchParams.get("session_id");
  const [status, setStatus] = useState<BookingStatus | null>(null);
  const [notFound, setNotFound] = useState(false);
  const pollsRef = useRef(0);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      try {
        const res = await publicApi.bookingStatus(sessionId as string);
        if (cancelled) return;
        setStatus(res);
        if (res.status === "pending" && pollsRef.current < MAX_POLLS) {
          pollsRef.current += 1;
          timer = setTimeout(poll, POLL_INTERVAL_MS);
        }
      } catch {
        if (!cancelled) setNotFound(true);
      }
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sessionId]);

  if (!sessionId || notFound) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-danger/12 text-danger">
          <XCircle className="h-7 w-7" />
        </span>
        <h1 className="text-lg font-bold">We couldn&apos;t find that booking</h1>
        <p className="mt-2 text-sm text-muted">The checkout link may have expired or already been used.</p>
        <Link href={tenant.href(backHref)} className="mt-6 inline-block">
          <Button variant="secondary" icon={ChevronLeft}>
            {backLabel}
          </Button>
        </Link>
      </div>
    );
  }

  const booked = status?.status === "booked";
  const failed = status?.status === "failed";

  return (
    <div className="mx-auto max-w-lg px-4 py-20 text-center">
      {!status ? (
        <>
          <Spinner className="mx-auto h-8 w-8" />
          <p className="mt-4 text-sm text-muted">Confirming your payment…</p>
        </>
      ) : (
        <Card>
          <span
            className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full ${
              booked ? "bg-success/12 text-success" : failed ? "bg-danger/12 text-danger" : "bg-warning/12 text-warning"
            }`}
          >
            {booked ? <CheckCircle2 className="h-7 w-7" /> : failed ? <XCircle className="h-7 w-7" /> : <Clock className="h-7 w-7" />}
          </span>
          <h1 className="text-lg font-bold">
            {booked ? "Booking confirmed!" : failed ? "Payment received — booking issue" : "Payment received — confirming…"}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {booked
              ? `Thanks, ${status.name.split(/\s+/)[0]}! A confirmation has been sent to your email.`
              : failed
                ? "Your payment went through, but we couldn't complete the booking automatically (the fare may have just expired). Our team has been notified and will sort this out — you won't be charged twice."
                : "This can take a few seconds. Feel free to leave this page — we'll email your confirmation either way."}
          </p>
          {status.booking_reference && (
            <p className="mt-4">
              <span className="text-xs uppercase tracking-wide text-muted">Booking reference</span>
              <span className="mt-0.5 block font-mono text-2xl font-bold tracking-widest">{status.booking_reference}</span>
            </p>
          )}
          {status.amount_cents != null && status.currency && (
            <p className="mt-4 text-2xl font-bold tabular-nums">{formatPrice(status.amount_cents / 100, status.currency)}</p>
          )}
          <Link href={tenant.href(backHref)} className="mt-6 inline-block">
            <Button variant="secondary" icon={ChevronLeft}>
              {backLabel}
            </Button>
          </Link>
        </Card>
      )}
    </div>
  );
}
