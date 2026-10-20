"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BadgeCheck, ChevronLeft, Clock, Lock, MessageSquareWarning, ShieldCheck } from "lucide-react";
import { ApiError, type BaggageService } from "@/lib/api";
import { publicApi, type FlightPassengerInfo } from "@/lib/b2bApi";
import { getStoredLeadInfo, isValidPhone, setStoredLeadInfo } from "@/lib/leadInfo";
import { Button, Card, EmptyState, ErrorNotice } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { readSelectedFare, readTravelerDraft, stashTravelerDraft } from "@/components/portal/search/detailStorage";
import { emptyPassenger, type PassengerForm } from "@/components/portal/search/passengerForm";
import { travelersPhrase, toAmount } from "@/components/portal/search/utils";
import { initPaddle, onPaddleBookingCompleted, openPaddleCheckout } from "@/lib/paddle";
import { showBookingConfirming } from "@/lib/paymentResult";
import { CheckoutSteps, ExtrasSection, ItineraryDetail, PolicyCard, TravelerDetailsForm, TripBanner } from "@/components/portal/search/bookingFlowShared";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export default function FlightCheckoutView() {
  const tenant = useTenant();
  const router = useRouter();
  const fmtPrice = useFormatPrice();
  const [detail] = useState(() => readSelectedFare(tenant.agencyKey));
  // Picks up whatever was already entered — on this same page on a
  // previous visit, or on the fare-options sidebar's "Edit travelers"
  // panel — rather than starting blank every time. Falls back to the
  // long-lived name/email/phone (getStoredLeadInfo) only when there's no
  // draft yet for this search.
  const [travelerDraft] = useState(() => readTravelerDraft(tenant.agencyKey));
  const [email, setEmail] = useState(() => travelerDraft?.email ?? getStoredLeadInfo().email);
  const [phone, setPhone] = useState(() => travelerDraft?.phone ?? getStoredLeadInfo().phone);
  const totalPassengers = detail ? detail.params.adults + detail.params.children + detail.params.infants : 1;
  const [passengers, setPassengers] = useState<PassengerForm[]>(() =>
    travelerDraft && travelerDraft.passengers.length === totalPassengers
      ? travelerDraft.passengers
      : Array.from({ length: totalPassengers }, emptyPassenger)
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [priceChange, setPriceChange] = useState<{ amount: string; currency: string; displayAmount: string; displayCurrency: string } | null>(null);
  // Submitted as total_amount/currency — always the raw PROVIDER price
  // (what book_flight's revalidation checks against Duffel), never the
  // marked-up figure.
  const [effectivePrice, setEffectivePrice] = useState(() => detail?.fare.price ?? "0");
  const [effectiveCurrency, setEffectiveCurrency] = useState(() => detail?.fare.currency ?? "USD");
  // Shown to the traveler — this agency's markup included, so it always
  // matches what checkout will actually charge (see /flights/fare-options'
  // customer_price). Falls back to the provider price only if that's
  // somehow absent (no agency context, or legacy cached data).
  const [displayPrice, setDisplayPrice] = useState(() => detail?.fare.customer_price ?? detail?.fare.price ?? "0");
  const [displayCurrency, setDisplayCurrency] = useState(() => detail?.fare.customer_currency ?? detail?.fare.currency ?? "USD");
  const [payWhen, setPayWhen] = useState<"now" | "hold">("now");
  const [holdResult, setHoldResult] = useState<{ booking_reference: string | null; hold_expires_at: string | null; order_request_id: number | null } | null>(null);
  const [gateway, setGateway] = useState<"paddle" | "stripe" | null>(null);
  const [selectedBaggage, setSelectedBaggage] = useState<Record<string, number>>({});
  const [extraServices, setExtraServices] = useState<BaggageService[]>([]);
  const [holdPayBusy, setHoldPayBusy] = useState(false);
  const [holdPayError, setHoldPayError] = useState<string | null>(null);
  const pendingPaddleReference = useRef<string | null>(null);

  // Every keystroke here is also the single source of truth the
  // fare-options sidebar reads from if the traveler goes back — not a
  // separate "save" step, so a refresh or an accidental back-navigation
  // never loses what was typed.
  useEffect(() => {
    if (!detail) return;
    stashTravelerDraft(tenant.agencyKey, {
      email, phone, passengers,
      adults: detail.params.adults, children: detail.params.children, infants: detail.params.infants,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, phone, passengers]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await publicApi.plans();
        if (cancelled) return;
        setGateway(res.payment_gateway.booking_gateway);
        if (res.payment_gateway.booking_gateway === "paddle" && res.payment_gateway.paddle_client_side_token) {
          await initPaddle(res.payment_gateway.paddle_client_side_token, res.payment_gateway.paddle_environment);
        }
      } catch {
        // Non-fatal — the gateway choice just won't be known ahead of
        // submit; the backend still enforces it either way.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return onPaddleBookingCompleted((leadId) => {
      // Paddle's inline overlay never leaves this page — once it reports
      // completion, carry on to the same confirmation screen a Stripe
      // redirect would have landed on. The confirmation page polls by
      // whichever gateway reference it's given (see
      // repo.get_public_booking_status), so a Paddle transaction id works
      // exactly like a Stripe session id here.
      const reference = pendingPaddleReference.current;
      if (!reference) return;
      void leadId; // the lead id isn't what the confirmation page keys on — the transaction id is
      showBookingConfirming(reference);
      void (async () => {
        // Awaited before navigating so the confirmation page's very
        // first status poll already has a good chance of seeing
        // "booked", rather than racing it.
        await publicApi.syncPaddleBooking(reference);
        router.push(tenant.href(`/flights/booking-confirmation?session_id=${encodeURIComponent(reference)}`));
      })();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!detail) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card>
          <EmptyState
            icon={MessageSquareWarning}
            title="No fare selected"
            description="Head back to search and pick a flight and fare first."
            action={
              <Link href={tenant.href("/flights")}>
                <Button icon={ChevronLeft}>Back to flight search</Button>
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  const { fare, params } = detail;
  const fareDisplayAmount = toAmount(displayPrice);

  // Bags are priced server-side by Duffel (per passenger, per segment) and
  // folded into the provider base BEFORE the agency markup is applied (see
  // routers/public.py book_flight), so the displayed extras use the same
  // customer/provider ratio this fare already carries. The gateway amount is
  // always recomputed server-side; this is only the on-screen total.
  const providerFare = toAmount(effectivePrice);
  const markupRatio = providerFare && fareDisplayAmount !== null ? fareDisplayAmount / providerFare : 1;
  const extrasProvider = extraServices.reduce((sum, svc) => {
    const qty = selectedBaggage[svc.id] ?? 0;
    const unit = toAmount(svc.price);
    return qty > 0 && unit !== null && svc.currency === effectiveCurrency ? sum + unit * qty : sum;
  }, 0);
  const extrasDisplay = Math.round(extrasProvider * markupRatio * 100) / 100;
  const displayAmount = fareDisplayAmount === null ? null : Math.round((fareDisplayAmount + extrasDisplay) * 100) / 100;

  const passengerLabels: Record<string, string> = {};
  fare.passenger_ids.forEach((id, i) => {
    const p = passengers[i];
    const name = p ? `${p.given_name} ${p.family_name}`.trim() : "";
    passengerLabels[id] = `Passenger ${i + 1}${name ? ` (${name})` : ""}`;
  });
  const segmentLabels: Record<string, string> = {};
  fare.itineraries.forEach((itin) =>
    itin.segments.forEach((seg) => {
      if (seg.id) segmentLabels[seg.id] = `${seg.from} → ${seg.to}`;
    })
  );
  const holdEligible = fare.requires_instant_payment === false;

  function setPassengerField(index: number, key: keyof PassengerForm, value: string) {
    setPassengers((prev) => prev.map((p, i) => (i === index ? { ...p, [key]: value } : p)));
  }

  function validate(): string[] {
    const errs: string[] = [];
    if (!EMAIL_RE.test(email.trim())) errs.push("Enter a valid email address.");
    if (!isValidPhone(phone.trim())) errs.push("Enter a valid phone number.");
    passengers.forEach((p, i) => {
      const n = i + 1;
      if (!p.given_name.trim()) errs.push(`Passenger ${n}: enter a given name.`);
      if (!p.family_name.trim()) errs.push(`Passenger ${n}: enter a family name.`);
      if (!p.born_on) errs.push(`Passenger ${n}: enter a date of birth.`);
      if (fare.passport_required && !p.passport_number.trim()) errs.push(`Passenger ${n}: this route requires a passport number.`);
    });
    return errs;
  }

  async function submitBooking(amount: string, currency: string, hold: boolean) {
    const contact = { email: email.trim().toLowerCase(), phone: phone.trim() };
    const payload: FlightPassengerInfo[] = passengers.map((p) => ({
      title: p.title,
      gender: p.gender,
      given_name: p.given_name.trim(),
      family_name: p.family_name.trim(),
      born_on: p.born_on,
      email: contact.email,
      phone_number: contact.phone,
      passport_number: p.passport_number.trim() || null,
      passport_expiry: p.passport_expiry || null,
      passport_country: p.passport_country || null,
    }));

    const selectedBaggagePayload = Object.entries(selectedBaggage)
      .filter(([, qty]) => qty > 0)
      .map(([service_id, quantity]) => ({ service_id, quantity }));

    const res = await publicApi.bookFlight({
      name: `${passengers[0].given_name} ${passengers[0].family_name}`.trim(),
      ...contact,
      origin: params.origin, destination: params.destination, departure_date: params.departure_date,
      return_date: params.return_date, adults: params.adults,
      total_amount: amount, currency, hold,
      offer_id: fare.offer_id, passenger_ids: fare.passenger_ids, passengers: payload,
      selected_baggage: selectedBaggagePayload.length > 0 ? selectedBaggagePayload : undefined,
    });
    setStoredLeadInfo({ name: payload[0].given_name + " " + payload[0].family_name, email: contact.email, phone: contact.phone });

    if ("held" in res) {
      setHoldResult({ booking_reference: res.booking_reference, hold_expires_at: res.hold_expires_at, order_request_id: res.order_request_id ?? null });
      return;
    }
    if (res.gateway === "paddle" && res.transaction_id) {
      pendingPaddleReference.current = res.transaction_id;
      openPaddleCheckout(res.transaction_id);
      return;
    }
    if (res.checkout_url) {
      window.location.href = res.checkout_url;
      return;
    }
    throw new Error("Could not start checkout — no payment link was returned.");
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const errs = validate();
    setErrors(errs);
    if (errs.length > 0) return;

    setBusy(true);
    setApiError(null);
    setPriceChange(null);
    try {
      await submitBooking(effectivePrice, effectiveCurrency, payWhen === "hold");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data) {
        const newAmount = err.data.new_total_amount;
        const newCurrency = err.data.new_currency;
        const newDisplayAmount = err.data.new_customer_amount;
        const newDisplayCurrency = err.data.new_customer_currency;
        if (typeof newAmount === "string" && typeof newCurrency === "string") {
          setPriceChange({
            amount: newAmount, currency: newCurrency,
            displayAmount: typeof newDisplayAmount === "string" ? newDisplayAmount : newAmount,
            displayCurrency: typeof newDisplayCurrency === "string" ? newDisplayCurrency : newCurrency,
          });
          setApiError(err.message);
          setBusy(false);
          return;
        }
      }
      setApiError(err instanceof ApiError ? err.message : "Could not start checkout — please try again.");
      setBusy(false);
      return;
    }
    setBusy(false);
  }

  async function payHoldNow() {
    if (!holdResult?.order_request_id || holdPayBusy) return;
    setHoldPayBusy(true);
    setHoldPayError(null);
    try {
      const res = await publicApi.payFlightHold(holdResult.order_request_id);
      if (res.gateway === "paddle" && res.transaction_id) {
        pendingPaddleReference.current = res.transaction_id;
        openPaddleCheckout(res.transaction_id);
        return;
      }
      if (res.checkout_url) {
        window.location.href = res.checkout_url;
        return;
      }
      throw new Error("Could not start checkout — no payment link was returned.");
    } catch (err) {
      setHoldPayError(err instanceof ApiError ? err.message : "Could not start checkout — please try again.");
      setHoldPayBusy(false);
    }
  }

  function acceptNewPrice() {
    if (!priceChange) return;
    setEffectivePrice(priceChange.amount);
    setEffectiveCurrency(priceChange.currency);
    setDisplayPrice(priceChange.displayAmount);
    setDisplayCurrency(priceChange.displayCurrency);
    setPriceChange(null);
    setApiError(null);
  }

  if (holdResult) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <Card>
          <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-warning/12 text-warning">
            <Clock className="h-7 w-7" />
          </span>
          <h1 className="text-lg font-bold">Your flight is on hold</h1>
          <p className="mt-2 text-sm text-muted">
            Space and price are reserved — nothing has been charged yet.
            {holdResult.hold_expires_at && (
              <> Pay before <strong>{new Date(holdResult.hold_expires_at).toLocaleString()}</strong> to keep it.</>
            )}
          </p>
          {holdResult.booking_reference && (
            <p className="mt-4">
              <span className="text-xs uppercase tracking-wide text-muted">Booking reference</span>
              <span className="mt-0.5 block font-mono text-2xl font-bold tracking-widest">{holdResult.booking_reference}</span>
            </p>
          )}
          {holdPayError && (
            <div className="mt-4">
              <ErrorNotice message={holdPayError} />
            </div>
          )}
          {holdResult.order_request_id && (
            <Button className="mt-6 w-full" loading={holdPayBusy} icon={Lock} onClick={payHoldNow}>
              {holdPayBusy ? "Starting checkout…" : "Pay now"}
            </Button>
          )}
          <Link href={tenant.href("/flights")} className="mt-3 inline-block">
            <Button variant="secondary" icon={ChevronLeft}>
              Back to flight search
            </Button>
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <Link
        href={tenant.href("/flights/fare-options")}
        className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to fare options
      </Link>

      <CheckoutSteps current={4} />

      <div className="mt-4">
        <TripBanner
          origin={params.origin}
          destination={params.destination}
          roundTrip={fare.itineraries.length > 1}
          departureDate={params.departure_date}
          returnDate={params.return_date}
          travelers={travelersPhrase(params.adults, params.children, params.infants)}
          cabin={fare.cabin_class_marketing_name || fare.cabin_class || "Economy"}
          extra={fare.fare_brand_name ? [{ icon: BadgeCheck, label: fare.fare_brand_name }] : []}
        />
      </div>

      <form onSubmit={handleSubmit} noValidate className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-3xl tracking-tight">Passenger &amp; contact details</h2>
            <p className="mt-1 text-sm text-muted">Names must match each traveller&apos;s travel document exactly.</p>
          </div>

          {(apiError || errors.length > 0) && (
            <div className="space-y-2">
              <ErrorNotice message={apiError || errors[0]} />
              {priceChange && (
                <div className="flex items-center justify-between rounded-xl border border-warning/30 bg-warning/5 p-3">
                  <p className="text-sm font-semibold">
                    New price: {fmtPrice(toAmount(priceChange.displayAmount) ?? 0, priceChange.displayCurrency)}
                  </p>
                  <Button type="button" size="sm" onClick={acceptNewPrice}>
                    Update &amp; continue
                  </Button>
                </div>
              )}
            </div>
          )}

          <Card>
            <h2 className="text-sm font-semibold">Order change policy</h2>
            <h2 className="sr-only">Order refund policy</h2>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <PolicyCard title="Changeable" allowed={fare.changeable} fee={fare.change_fee} currency={fare.fee_currency} fmtPrice={fmtPrice} />
              <PolicyCard title="Refundable" allowed={fare.refundable} fee={fare.refund_fee} currency={fare.fee_currency} fmtPrice={fmtPrice} />
            </div>
            <p className="mt-2 text-[11px] text-muted">
              Final change/refund terms are confirmed by the airline at the time you request one — this reflects the fare
              conditions as quoted, not a guarantee.
            </p>
          </Card>

          <Card>
            <h2 className="text-sm font-semibold">Paying now, or later?</h2>
            <p className="mt-1 text-[11px] text-muted">
              Pay now to confirm your ticket immediately, or hold the price and space and pay before the deadline — holding
              doesn&apos;t issue a ticket yet.
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setPayWhen("now")}
                className={`rounded-xl border p-3 text-left text-xs transition ${
                  payWhen === "now" ? "border-brand bg-brand/5" : "border-border bg-background"
                }`}
              >
                <p className="font-semibold">Pay now</p>
                <p className="mt-0.5 text-muted">Pay now and confirm your ticket.</p>
              </button>
              <button
                type="button"
                disabled={!holdEligible}
                onClick={() => holdEligible && setPayWhen("hold")}
                className={`rounded-xl border p-3 text-left text-xs transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  payWhen === "hold" ? "border-brand bg-brand/5" : "border-border bg-background"
                }`}
              >
                <p className="font-semibold">Hold order</p>
                <p className="mt-0.5 text-muted">
                  {holdEligible ? "Hold price and space, pay later." : "Not available for this fare."}
                </p>
              </button>
            </div>
          </Card>

          <ExtrasSection
            offerId={fare.offer_id}
            quantities={selectedBaggage}
            onChange={(serviceId, quantity) => setSelectedBaggage((prev) => ({ ...prev, [serviceId]: quantity }))}
            fmtPrice={fmtPrice}
            onServicesLoaded={setExtraServices}
            passengerLabels={passengerLabels}
            segmentLabels={segmentLabels}
          />

          <TravelerDetailsForm
            email={email}
            onEmailChange={setEmail}
            phone={phone}
            onPhoneChange={setPhone}
            passengers={passengers}
            onPassengerChange={setPassengerField}
            passportRequired={fare.passport_required}
            params={params}
          />
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="space-y-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-brand">
                {fare.cabin_class_marketing_name || fare.cabin_class} · {fare.fare_brand_name}
              </p>
              <p className="text-sm text-muted">
                {params.origin} → {params.destination} · {fare.itineraries.length > 1 ? "Round trip" : "One way"} ·{" "}
                {travelersPhrase(params.adults, params.children, params.infants)}
              </p>
            </div>

            <ItineraryDetail flight={fare} />

            <div className="border-t border-border pt-3 text-xs">
              {(() => {
                const base = toAmount(fare.base_price);
                const tax = toAmount(fare.tax_price);
                if (base === null || tax === null) return null;
                return (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-muted">
                      <span>Fare</span>
                      <span className="tabular-nums">{fmtPrice(base, displayCurrency)}</span>
                    </div>
                    <div className="flex items-center justify-between text-muted">
                      <span>Fare taxes</span>
                      <span className="tabular-nums">{fmtPrice(tax, displayCurrency)}</span>
                    </div>
                    {extrasProvider > 0 && (
                      <div className="flex items-center justify-between text-muted">
                        <span>Extra baggage</span>
                        <span className="tabular-nums">{fmtPrice(extrasDisplay, displayCurrency)}</span>
                      </div>
                    )}
                  </div>
                );
              })()}
              <div className="mt-1 flex items-center justify-between border-t border-border pt-2 text-sm font-semibold">
                <span>Total</span>
                <span className="text-2xl tabular-nums">{displayAmount === null ? "—" : fmtPrice(displayAmount, displayCurrency)}</span>
              </div>
            </div>

            <Button type="submit" className="w-full" loading={busy} icon={payWhen === "hold" ? Clock : Lock} disabled={!!priceChange}>
              {busy ? "Starting checkout…" : payWhen === "hold" ? "Hold this flight" : "Pay securely"}
            </Button>
            <p className="flex items-start gap-2 rounded-xl bg-foreground/4 p-3 text-[11px] leading-relaxed text-muted">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
              <span>
                {payWhen === "hold"
                  ? "Nothing is charged until you pay off this hold."
                  : `You'll be redirected to ${gateway === "paddle" ? "Paddle's" : "Stripe's"} secure checkout to pay.`}
                {fare.offer_id.startsWith("mock-") ? (
                  <span className="mt-1 block font-semibold text-warning">This is sample flight data — no real ticket will be issued.</span>
                ) : (
                  <span className="mt-1 block font-semibold text-warning">
                    Duffel test-mode booking (simulated &quot;Duffel Airways&quot;) — a real test PNR is issued, but no real ticket.
                  </span>
                )}
              </span>
            </p>
          </Card>
        </div>
      </form>
    </div>
  );
}
