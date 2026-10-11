"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ChevronLeft, Lock, MessageSquareWarning, ShieldCheck } from "lucide-react";
import { ApiError } from "@/lib/api";
import { publicApi, type FlightPassengerInfo } from "@/lib/b2bApi";
import { getStoredLeadInfo, isValidPhone, setStoredLeadInfo } from "@/lib/leadInfo";
import { Button, Card, EmptyState, ErrorNotice, Field, Input, Select } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { useTenant } from "@/components/portal/TenantProvider";
import { formatPrice } from "@/lib/format";
import { readSelectedFare } from "@/components/portal/search/detailStorage";
import { todayYmd, toAmount } from "@/components/portal/search/utils";

interface PassengerForm {
  title: string;
  gender: string;
  given_name: string;
  family_name: string;
  born_on: string;
  passport_number: string;
  passport_expiry: string;
  passport_country: string;
}

function emptyPassenger(): PassengerForm {
  return { title: "mr", gender: "m", given_name: "", family_name: "", born_on: "", passport_number: "", passport_expiry: "", passport_country: "" };
}

/** Which age band a passenger slot is, by position — the backend always
 * orders the Duffel passenger request as adults, then children, then
 * infants (see flights.py's _build_passengers), so the matching
 * passenger_ids/checkout slots come back in that same order. */
function passengerType(index: number, params: { adults: number; children: number }): "adult" | "child" | "infant" {
  if (index < params.adults) return "adult";
  if (index < params.adults + params.children) return "child";
  return "infant";
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export default function FlightCheckoutView() {
  const tenant = useTenant();
  const [detail] = useState(() => readSelectedFare(tenant.agencyKey));
  const [email, setEmail] = useState(() => getStoredLeadInfo().email);
  const [phone, setPhone] = useState(() => getStoredLeadInfo().phone);
  const totalPassengers = detail ? detail.params.adults + detail.params.children + detail.params.infants : 1;
  const [passengers, setPassengers] = useState<PassengerForm[]>(() => Array.from({ length: totalPassengers }, emptyPassenger));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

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
  const amount = toAmount(fare.price);
  const today = todayYmd();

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

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const errs = validate();
    setErrors(errs);
    if (errs.length > 0) return;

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

    setBusy(true);
    setApiError(null);
    try {
      const res = await publicApi.bookFlight({
        name: `${passengers[0].given_name} ${passengers[0].family_name}`.trim(),
        ...contact,
        origin: params.origin, destination: params.destination, departure_date: params.departure_date,
        return_date: params.return_date, adults: params.adults,
        total_amount: fare.price, currency: fare.currency,
        offer_id: fare.offer_id, passenger_ids: fare.passenger_ids, passengers: payload,
      });
      setStoredLeadInfo({ name: payload[0].given_name + " " + payload[0].family_name, email: contact.email, phone: contact.phone });
      window.location.href = res.checkout_url;
    } catch (err) {
      setApiError(err instanceof ApiError ? err.message : "Could not start checkout — please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link
        href={tenant.href("/flights/fare-options")}
        className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to fare options
      </Link>

      <form onSubmit={handleSubmit} noValidate className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <h1 className="text-2xl font-bold tracking-tight">Passenger &amp; contact details</h1>

          {(apiError || errors.length > 0) && <ErrorNotice message={apiError || errors[0]} />}

          <Card>
            <h2 className="text-sm font-semibold">Contact details</h2>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Field label="Email" htmlFor="checkout-email">
                <Input id="checkout-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Phone" htmlFor="checkout-phone">
                <PhoneInput id="checkout-phone" value={phone} onChange={setPhone} />
              </Field>
            </div>
          </Card>

          {passengers.map((p, i) => (
            <Card key={i}>
              <h2 className="text-sm font-semibold">
                Passenger {i + 1} <span className="font-normal text-muted">({passengerType(i, params)})</span>
              </h2>
              <div className="mt-3 grid gap-4 sm:grid-cols-4">
                <Field label="Title" htmlFor={`p${i}-title`}>
                  <Select id={`p${i}-title`} value={p.title} onChange={(e) => setPassengerField(i, "title", e.target.value)}>
                    <option value="mr">Mr</option>
                    <option value="mrs">Mrs</option>
                    <option value="ms">Ms</option>
                    <option value="dr">Dr</option>
                  </Select>
                </Field>
                <Field label="Gender" htmlFor={`p${i}-gender`}>
                  <Select id={`p${i}-gender`} value={p.gender} onChange={(e) => setPassengerField(i, "gender", e.target.value)}>
                    <option value="m">Male</option>
                    <option value="f">Female</option>
                  </Select>
                </Field>
                <Field label="Given name" htmlFor={`p${i}-given`} className="sm:col-span-2">
                  <Input id={`p${i}-given`} value={p.given_name} onChange={(e) => setPassengerField(i, "given_name", e.target.value)} />
                </Field>
                <Field label="Family name" htmlFor={`p${i}-family`} className="sm:col-span-2">
                  <Input id={`p${i}-family`} value={p.family_name} onChange={(e) => setPassengerField(i, "family_name", e.target.value)} />
                </Field>
                <Field label="Date of birth" htmlFor={`p${i}-dob`} className="sm:col-span-2">
                  <Input
                    id={`p${i}-dob`} type="date" max={today} value={p.born_on}
                    onChange={(e) => setPassengerField(i, "born_on", e.target.value)}
                    className="scheme-light dark:scheme-dark"
                  />
                </Field>
              </div>

              {fare.passport_required && (
                <div className="mt-4 border-t border-border pt-4">
                  <p className="mb-3 text-xs font-semibold text-warning">Passport required for this route</p>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="Passport number" htmlFor={`p${i}-passport`}>
                      <Input id={`p${i}-passport`} value={p.passport_number} onChange={(e) => setPassengerField(i, "passport_number", e.target.value)} />
                    </Field>
                    <Field label="Expiry date" htmlFor={`p${i}-passport-exp`}>
                      <Input
                        id={`p${i}-passport-exp`} type="date" min={today} value={p.passport_expiry}
                        onChange={(e) => setPassengerField(i, "passport_expiry", e.target.value)}
                        className="scheme-light dark:scheme-dark"
                      />
                    </Field>
                    <Field label="Issuing country (2-letter)" htmlFor={`p${i}-passport-country`}>
                      <Input
                        id={`p${i}-passport-country`} maxLength={2} placeholder="e.g. US" value={p.passport_country}
                        onChange={(e) => setPassengerField(i, "passport_country", e.target.value.toUpperCase())}
                      />
                    </Field>
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="space-y-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-brand">{fare.fare_brand_name}</p>
              <p className="text-sm text-muted">
                {params.origin} → {params.destination}
              </p>
              <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">
                {amount === null ? "—" : formatPrice(amount, fare.currency)}
              </p>
            </div>
            <Button type="submit" className="w-full" loading={busy} icon={Lock}>
              {busy ? "Starting checkout…" : "Pay securely"}
            </Button>
            <p className="flex items-start gap-2 rounded-xl bg-foreground/4 p-3 text-[11px] leading-relaxed text-muted">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
              <span>
                You&apos;ll be redirected to Stripe&apos;s secure checkout to pay.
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
