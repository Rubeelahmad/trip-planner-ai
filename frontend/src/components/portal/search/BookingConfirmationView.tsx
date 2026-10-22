"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import clsx from "clsx";
import { CheckCircle2, ChevronLeft, Clock, Copy, LifeBuoy, XCircle } from "lucide-react";
import { publicApi, type BookingStatus } from "@/lib/b2bApi";
import { Button, Card, Spinner } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { formatPrice } from "@/lib/format";

const POLL_INTERVAL_MS = 2500;
const MAX_POLLS = 16; // ~40s; the server also checks the payment provider on every poll, so it rarely takes this long

type Outcome = "confirmed" | "hotel" | "issue" | "pending";

function outcomeOf(status: BookingStatus): Outcome {
  if (status.status === "failed") return "issue";
  if (status.status === "booked") return status.kind === "hotel" ? "hotel" : "confirmed";
  return "pending";
}

const TONE: Record<Outcome, { icon: typeof Clock; ring: string; bar: string }> = {
  confirmed: { icon: CheckCircle2, ring: "bg-emerald-500/10 text-emerald-500 ring-emerald-500/20", bar: "from-emerald-500 to-teal-400" },
  hotel: { icon: CheckCircle2, ring: "bg-emerald-500/10 text-emerald-500 ring-emerald-500/20", bar: "from-emerald-500 to-teal-400" },
  issue: { icon: XCircle, ring: "bg-amber-500/10 text-amber-500 ring-amber-500/20", bar: "from-amber-400 to-orange-400" },
  pending: { icon: Clock, ring: "bg-amber-500/10 text-amber-500 ring-amber-500/20", bar: "from-amber-400 to-orange-400" },
};

function CopyRef({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard unavailable */
        }
      }}
      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand transition hover:bg-brand/10"
    >
      <Copy className="h-3.5 w-3.5" aria-hidden />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** Shared by /flights/booking-confirmation and /hotels/booking-confirmation. Polls bookings/status (the server also
 * asks the payment provider directly, so a slow webhook never leaves this waiting) and says plainly what happened:
 * ticketed, paid with a hotel for an agent to confirm, paid but needing a person (the fare moved), or still confirming. */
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

  if (!status) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <Spinner className="mx-auto h-8 w-8" />
        <p className="mt-4 text-sm text-muted">Confirming your payment…</p>
      </div>
    );
  }

  const outcome = outcomeOf(status);
  const tone = TONE[outcome];
  const Icon = tone.icon;
  const first = status.name.split(/\s+/)[0];
  const contactEmail = tenant.agency?.contact_email;
  const copy: Record<Outcome, { title: string; body: string; next?: string[] }> = {
    confirmed: {
      title: "Booking confirmed!",
      body: `Thanks, ${first}! Your payment was received and your flight is booked. A confirmation has been sent to your email.`,
    },
    hotel: {
      title: "Payment received",
      body: `Thank you, ${first}. We've received your payment.`,
      next: [
        "One of our travel agents will contact you shortly to confirm your hotel.",
        "If a separate payment is needed (for example for another booking), we'll send you a secure payment link on WhatsApp or email.",
        "You don't need to pay again for this booking.",
      ],
    },
    issue: {
      title: "Payment received, but we need to finish your booking",
      body: `Thank you, ${first}. Your payment went through, but we couldn't issue your ticket automatically because the airline's fare changed while you were paying.`,
      next: [
        "Our team has been notified and will contact you shortly on WhatsApp or email.",
        "We'll rebook your flight at the current fare, or refund you in full if you prefer.",
        "You don't need to pay again, and nothing more will be charged without your approval.",
      ],
    },
    pending: {
      title: "Payment received, confirming…",
      body: "This usually takes a few seconds. You can leave this page; we'll confirm by email and WhatsApp either way.",
    },
  };
  const c = copy[outcome];

  return (
    <div className="mx-auto max-w-lg px-4 py-16">
      <Card padded={false} className="overflow-hidden">
        <div aria-hidden className={clsx("h-1.5 w-full bg-linear-to-r", tone.bar)} />
        <div className="p-7 text-center">
          <span className={clsx("mx-auto flex h-16 w-16 items-center justify-center rounded-full ring-8", tone.ring)}>
            <Icon className="h-8 w-8" aria-hidden />
          </span>
          <h1 className="font-display mt-5 text-2xl font-semibold tracking-tight">{c.title}</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">{c.body}</p>

          {c.next && (
            <div className="mt-5 rounded-2xl border border-border p-4 text-start">
              <p className="text-sm font-semibold">What happens next</p>
              <ul className="mt-2 list-disc space-y-1.5 ps-5 text-[13px] leading-relaxed text-muted">
                {c.next.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}

          <dl className="mt-6 divide-y divide-border rounded-2xl border border-border bg-foreground/[0.025] text-start text-sm">
            {status.amount_cents != null && status.currency && (
              <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                <dt className="text-muted">Amount paid</dt>
                <dd className="font-semibold tabular-nums">{formatPrice(status.amount_cents / 100, status.currency)}</dd>
              </div>
            )}
            {status.booking_reference && (
              <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                <dt className="text-muted">Booking reference</dt>
                <dd className="font-mono text-base font-bold tracking-widest">{status.booking_reference}</dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-3 px-4 py-2">
              <dt className="shrink-0 text-muted">Payment reference</dt>
              <dd className="flex min-w-0 items-center gap-1">
                <span className="truncate font-mono text-xs font-semibold" title={sessionId}>
                  {sessionId}
                </span>
                <CopyRef value={sessionId} />
              </dd>
            </div>
          </dl>
          {outcome === "issue" && <p className="mt-3 text-xs text-muted">Quote the payment reference if you contact us.</p>}

          <div className="mt-6 flex flex-col gap-2">
            {outcome !== "confirmed" && contactEmail && (
              <a
                href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Booking ${sessionId}`)}`}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border text-sm font-semibold transition hover:border-brand/40 hover:text-brand"
              >
                <LifeBuoy className="h-4 w-4" aria-hidden /> Contact us
              </a>
            )}
            {outcome !== "pending" && (
              <Link href={tenant.href(`/refund?txn=${encodeURIComponent(sessionId)}`)} className="text-center text-sm font-semibold text-muted hover:text-foreground">
                Need a refund?
              </Link>
            )}
            <Link href={tenant.href(backHref)}>
              <Button variant="secondary" icon={ChevronLeft} className="w-full">
                {backLabel}
              </Button>
            </Link>
          </div>
        </div>
      </Card>
    </div>
  );
}
