"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, CreditCard, ShieldCheck, TriangleAlert } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { Button, Card, Spinner } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { publicApi } from "@/lib/b2bApi";
import { initPaddle, onPaddleBookingCompleted, openPaddleCheckout } from "@/lib/paddle";
import { showBookingConfirming } from "@/lib/paymentResult";

/** The page a WhatsApp payment link opens: it loads the Paddle checkout
 * overlay for an existing transaction (`?txn=`), then sends the traveller on
 * to the normal booking confirmation once payment completes. */
function PayView() {
  const params = useSearchParams();
  const router = useRouter();
  const tenant = useTenant();
  const txn = params.get("txn") ?? params.get("_ptxn") ?? "";
  const [state, setState] = useState<"loading" | "ready" | "paid" | "error">("loading");
  const [message, setMessage] = useState("");
  const opened = useRef(false);

  useEffect(() => {
    if (!txn) {
      queueMicrotask(() => {
        setState("error");
        setMessage("This payment link is incomplete. Please ask your travel agent for a new one.");
      });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await publicApi.plans();
        const gw = res.payment_gateway;
        if (gw.booking_gateway !== "paddle" || !gw.paddle_client_side_token) throw new Error("Online payment isn't available right now.");
        await initPaddle(gw.paddle_client_side_token, gw.paddle_environment);
        if (cancelled) return;
        setState("ready");
        if (!opened.current) {
          opened.current = true;
          openPaddleCheckout(txn);
        }
      } catch (e) {
        if (!cancelled) {
          setState("error");
          setMessage(e instanceof Error ? e.message : "We couldn't open the payment page.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [txn]);

  useEffect(() => {
    return onPaddleBookingCompleted(() => {
      setState("paid");
      showBookingConfirming(txn);
      void (async () => {
        try {
          await publicApi.syncPaddleBooking(txn);
        } finally {
          router.push(tenant.href(`/flights/booking-confirmation?session_id=${encodeURIComponent(txn)}`));
        }
      })();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txn]);

  return (
    <div className="mx-auto flex w-full max-w-md flex-1 items-center px-4 py-16">
      <Card className="w-full p-8 text-center">
        {state === "loading" && (
          <>
            <Spinner className="mx-auto h-7 w-7" />
            <p className="mt-4 text-sm text-muted">Opening secure checkout…</p>
          </>
        )}
        {state === "ready" && (
          <>
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand/10 text-brand">
              <CreditCard className="h-7 w-7" />
            </span>
            <h1 className="font-display mt-4 text-2xl">Complete your payment</h1>
            <p className="mt-2 text-sm text-muted">The secure checkout window should be open. If you closed it, you can open it again.</p>
            <Button className="mt-5" onClick={() => openPaddleCheckout(txn)}>
              Open secure checkout
            </Button>
            <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Payments are processed securely. Nothing is charged until you confirm.
            </p>
          </>
        )}
        {state === "paid" && (
          <>
            <CheckCircle2 className="mx-auto h-12 w-12 text-success" />
            <h1 className="font-display mt-4 text-2xl">Payment received</h1>
            <p className="mt-2 text-sm text-muted">Confirming your booking…</p>
          </>
        )}
        {state === "error" && (
          <>
            <TriangleAlert className="mx-auto h-10 w-10 text-danger" />
            <h1 className="font-display mt-4 text-xl">We couldn&apos;t open the payment page</h1>
            <p className="mt-2 text-sm text-muted">{message}</p>
          </>
        )}
      </Card>
    </div>
  );
}

export default function PayPage() {
  return (
    <PortalShell>
      <Suspense fallback={<Spinner className="mx-auto mt-20 h-8 w-8" />}>
        <PayView />
      </Suspense>
    </PortalShell>
  );
}
