"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, MessageSquareWarning, Pencil, X } from "lucide-react";
import type { FlightOfferOption } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { ApiError } from "@/lib/api";
import { Button, Card, EmptyState, ErrorNotice, Modal, Spinner } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { useFormatPrice } from "@/lib/useFormatPrice";
import {
  readSelectedFlight,
  readTravelerDraft,
  stashSelectedFare,
  stashTravelerDraft,
} from "@/components/portal/search/detailStorage";
import { emptyPassenger, type PassengerForm } from "@/components/portal/search/passengerForm";
import { getStoredLeadInfo } from "@/lib/leadInfo";
import { travelersPhrase, toAmount } from "@/components/portal/search/utils";
import { CABIN_LABELS } from "@/components/portal/search/PassengersCabinPicker";
import { CheckoutSteps, ItineraryDetail, PolicyCard, SelectedFlightSummary, TravelerDetailsForm, TripBanner } from "@/components/portal/search/bookingFlowShared";
import { FlightSearchForm, type FlightForm } from "@/components/portal/search/FlightSearchForm";
import { SearchCard } from "@/components/portal/search/shared";

/** Collapses React Strict Mode's intentional double-effect-invocation
 * (development only) and quick back-and-forth navigation between
 * fare-options and checkout into ONE network call per (route/dates/
 * passengers/itinerary) combination, instead of a fresh fetch every
 * time — the symptom was two near-identical `fare-options?...` requests
 * visible in the Network tab for every page load. The backend's own
 * Redis cache (see flights.py's get_fare_options) is the long-lived,
 * cross-session source of truth; this is just a short-lived, same-tab
 * guard so the SAME render doesn't double-hit the network even before
 * that cache could possibly answer. Module-scoped (not component state)
 * so it survives the remount Strict Mode's double-invocation causes. */
const fareOptionsCache = new Map<string, { promise: Promise<FlightOfferOption[]>; ts: number }>();
const FARE_OPTIONS_CLIENT_CACHE_MS = 2 * 60 * 1000;

function fetchFareOptionsDeduped(key: string, fetcher: () => Promise<FlightOfferOption[]>): Promise<FlightOfferOption[]> {
  const cached = fareOptionsCache.get(key);
  if (cached && Date.now() - cached.ts < FARE_OPTIONS_CLIENT_CACHE_MS) {
    return cached.promise;
  }
  const promise = fetcher();
  fareOptionsCache.set(key, { promise, ts: Date.now() });
  promise.catch(() => fareOptionsCache.delete(key)); // never cache a failure
  return promise;
}

function ConditionRow({ label, allowed, fee, currency }: { label: string; allowed: boolean; fee: string | null; currency: string | null }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(fee);
  return (
    <p className="flex items-center gap-1.5 text-xs">
      {allowed ? <Check className="h-3.5 w-3.5 shrink-0 text-success" /> : <X className="h-3.5 w-3.5 shrink-0 text-muted" />}
      <span className={allowed ? "text-foreground" : "text-muted"}>
        {label}
        {allowed && amount !== null && amount > 0 && <span className="text-muted"> ({fmtPrice(amount, currency || "USD")} fee)</span>}
      </span>
    </p>
  );
}

function FareCard({ fare, cheapest, selected, onSelect }: { fare: FlightOfferOption; cheapest: boolean; selected: boolean; onSelect: () => void }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(fare.customer_price ?? fare.price);
  const currency = fare.customer_currency || fare.currency;
  return (
    <div className="cursor-pointer" onClick={onSelect}>
      <Card className={`flex flex-col transition ${selected ? "ring-2 ring-brand" : cheapest ? "ring-1 ring-brand/30" : ""}`}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-brand">
              {fare.cabin_class_marketing_name || fare.cabin_class || "Fare"}
            </p>
            <h3 className="mt-0.5 text-lg font-bold">{fare.fare_brand_name || "Standard"}</h3>
          </div>
          {cheapest && (
            <span className="shrink-0 rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand">
              Lowest price
            </span>
          )}
        </div>
        <div className="mt-3 space-y-1.5">
          <ConditionRow label="Changeable" allowed={fare.changeable} fee={fare.change_fee} currency={fare.fee_currency} />
          <ConditionRow label="Refundable" allowed={fare.refundable} fee={fare.refund_fee} currency={fare.fee_currency} />
        </div>
        <div className="mt-auto pt-4">
          <p className="text-[11px] text-muted">Total for all travelers</p>
          <p className="text-2xl font-bold tracking-tight tabular-nums">
            {amount === null ? "—" : fmtPrice(amount, currency)}
          </p>
          <Button className="mt-3 w-full" variant={selected ? "primary" : "secondary"} onClick={(e) => { e.stopPropagation(); onSelect(); }}>
            {selected ? "Selected" : "Select"}
          </Button>
        </div>
      </Card>
    </div>
  );
}

function TravelerCountsEditor({ counts, onChange }: { counts: { adults: number; children: number; infants: number }; onChange: (next: { adults: number; children: number; infants: number }) => void }) {
  return (
    <div className="space-y-3">
      <div>
        <label className="block text-xs font-medium text-muted mb-1">Adults (12+ years)</label>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onChange({ ...counts, adults: Math.max(1, counts.adults - 1) })}
            className="px-2"
          >
            −
          </Button>
          <input
            type="number"
            min="1"
            max="9"
            value={counts.adults}
            onChange={(e) => onChange({ ...counts, adults: Math.max(1, Math.min(9, parseInt(e.target.value) || 1)) })}
            className="flex-1 rounded border border-border bg-surface px-2 py-2 text-center text-sm focus:outline-none focus:ring-2 focus:ring-brand/50"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onChange({ ...counts, adults: Math.min(9, counts.adults + 1) })}
            className="px-2"
          >
            +
          </Button>
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-muted mb-1">Children (2-11 years)</label>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onChange({ ...counts, children: Math.max(0, counts.children - 1) })}
            className="px-2"
          >
            −
          </Button>
          <input
            type="number"
            min="0"
            max="8"
            value={counts.children}
            onChange={(e) => onChange({ ...counts, children: Math.max(0, Math.min(8, parseInt(e.target.value) || 0)) })}
            className="flex-1 rounded border border-border bg-surface px-2 py-2 text-center text-sm focus:outline-none focus:ring-2 focus:ring-brand/50"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onChange({ ...counts, children: Math.min(8, counts.children + 1) })}
            className="px-2"
          >
            +
          </Button>
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-muted mb-1">Infants (under 2, on lap)</label>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onChange({ ...counts, infants: Math.max(0, counts.infants - 1) })}
            className="px-2"
          >
            −
          </Button>
          <input
            type="number"
            min="0"
            max={counts.adults}
            value={counts.infants}
            onChange={(e) => onChange({ ...counts, infants: Math.max(0, Math.min(counts.adults, parseInt(e.target.value) || 0)) })}
            className="flex-1 rounded border border-border bg-surface px-2 py-2 text-center text-sm focus:outline-none focus:ring-2 focus:ring-brand/50"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onChange({ ...counts, infants: Math.min(counts.adults, counts.infants + 1) })}
            disabled={counts.infants >= counts.adults}
            className="px-2"
          >
            +
          </Button>
        </div>
      </div>
    </div>
  );
}

interface TravelerCounts {
  adults: number;
  children: number;
  infants: number;
}

export default function FareOptionsView() {
  const tenant = useTenant();
  const router = useRouter();
  const fmtPrice = useFormatPrice();
  const [detail] = useState(() => readSelectedFlight(tenant.agencyKey));
  const [fares, setFares] = useState<FlightOfferOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedFareId, setSelectedFareId] = useState<string | null>(null);
  const roundTrip = (detail?.flight.itineraries.length ?? 1) > 1;

  const [travelerDraft] = useState(() => readTravelerDraft(tenant.agencyKey));

  const [counts, setCounts] = useState<TravelerCounts>(() => {
    const valid = (c: Partial<TravelerCounts> | null | undefined): c is TravelerCounts =>
      !!c && Number.isInteger(c.adults) && (c.adults as number) >= 1 && Number.isInteger(c.children) && Number.isInteger(c.infants);
    if (valid(travelerDraft)) return { adults: travelerDraft.adults, children: travelerDraft.children, infants: travelerDraft.infants };
    if (valid(detail?.params)) return { adults: detail.params.adults, children: detail.params.children, infants: detail.params.infants };
    return { adults: 1, children: 0, infants: 0 };
  });
  const totalPassengers = counts.adults + counts.children + counts.infants;

  const [email, setEmail] = useState(() => travelerDraft?.email ?? getStoredLeadInfo().email);
  const [phone, setPhone] = useState(() => travelerDraft?.phone ?? getStoredLeadInfo().phone);
  const [passengers, setPassengers] = useState<PassengerForm[]>(() =>
    travelerDraft && travelerDraft.passengers.length === totalPassengers
      ? travelerDraft.passengers
      : Array.from({ length: totalPassengers }, emptyPassenger)
  );
  const [editingTravelers, setEditingTravelers] = useState(false);
  const [showSearchForm, setShowSearchForm] = useState(false);

  const [searchForm, setSearchForm] = useState<FlightForm>(() => ({
    origin: detail?.params.origin || "",
    destination: detail?.params.destination || "",
    departure: detail?.params.departure_date || "",
    ret: detail?.params.return_date || "",
    oneWay: !detail?.params.return_date,
    adults: counts.adults || 1,
    children: counts.children || 0,
    infants: counts.infants || 0,
    cabinClass: (["economy", "premium_economy", "business", "first"].includes(detail?.params.cabin_class ?? "")
      ? detail?.params.cabin_class
      : "economy") as FlightForm["cabinClass"],
    maxStops: detail?.params.max_stops === 0 || detail?.params.max_stops === 2 ? detail.params.max_stops : 1,
  }));

  function updateCounts(raw: TravelerCounts) {
    // Every infant must travel on an adult's lap, so lowering adults pulls
    // infants down with it.
    const next = { ...raw, infants: Math.min(raw.infants, raw.adults) };
    setCounts(next);
    const nextTotal = next.adults + next.children + next.infants;
    setPassengers((prev) => {
      if (prev.length === nextTotal) return prev;
      if (prev.length < nextTotal) return [...prev, ...Array.from({ length: nextTotal - prev.length }, emptyPassenger)];
      return prev.slice(0, nextTotal);
    });
  }

  useEffect(() => {
    stashTravelerDraft(tenant.agencyKey, { email, phone, passengers, adults: counts.adults, children: counts.children, infants: counts.infants });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, phone, passengers, counts.adults, counts.children, counts.infants]);

  function setPassengerField(index: number, key: keyof PassengerForm, value: string) {
    setPassengers((prev) => prev.map((p, i) => (i === index ? { ...p, [key]: value } : p)));
  }

  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setFares(null);
      setError(null);
      setSelectedFareId(null);
    });
    const key = [
      "fare-options", detail.params.origin, detail.params.destination, detail.params.departure_date,
      detail.params.return_date, counts.adults, counts.children, counts.infants,
      detail.flight.itinerary_key,
    ].join("|");
    fetchFareOptionsDeduped(key, async () => {
      const res = await publicApi.flightFareOptions({
        origin: detail.params.origin, destination: detail.params.destination,
        departure_date: detail.params.departure_date, return_date: detail.params.return_date,
        adults: counts.adults, children: counts.children, infants: counts.infants,
        itinerary_key: detail.flight.itinerary_key,
      });
      return res.fares.length > 0 ? res.fares : [detail.flight];
    })
      .then((result) => {
        if (cancelled) return;
        setFares(result);
        setSelectedFareId(result[0]?.offer_id ?? null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Could not load fare options.");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts.adults, counts.children, counts.infants]);

  if (!detail) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card>
          <EmptyState
            icon={MessageSquareWarning}
            title="No flight selected"
            description="Head back to search and pick a flight first."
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

  const effectiveParams = { ...detail.params, adults: counts.adults, children: counts.children, infants: counts.infants };
  const lowestAmount = (() => {
    if (!fares) return null;
    const amounts = fares.map((f) => toAmount(f.customer_price ?? f.price)).filter((a): a is number => a !== null);
    return amounts.length > 0 ? Math.min(...amounts) : null;
  })();
  const selectedFare = fares?.find((f) => f.offer_id === selectedFareId) ?? null;
  const selectedAmount = selectedFare ? toAmount(selectedFare.customer_price ?? selectedFare.price) : null;
  const selectedCurrency = selectedFare ? selectedFare.customer_currency || selectedFare.currency : "USD";
  const travelerCountLabel = travelersPhrase(counts.adults, counts.children, counts.infants);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="flex items-center justify-between">
        <Link
          href={tenant.href("/flights")}
          className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to results
        </Link>
        <button
          type="button"
          onClick={() => {
            // Re-seed the form from the LIVE traveler counts (they may have
            // been edited in the travelers modal since this page mounted).
            if (!showSearchForm) {
              setSearchForm((f) => ({ ...f, adults: counts.adults, children: counts.children, infants: counts.infants }));
            }
            setShowSearchForm(!showSearchForm);
          }}
          className="text-sm font-medium text-brand hover:underline"
        >
          {showSearchForm ? "Hide search" : "Edit search"}
        </button>
      </div>

      <CheckoutSteps current={3} />

      {showSearchForm && (
        <SearchCard className="mt-4">
          <FlightSearchForm
            form={searchForm}
            onFormChange={setSearchForm}
            onSubmit={(params) => {
              const query = new URLSearchParams({
                origin: params.origin,
                destination: params.destination,
                departure_date: params.departure_date,
                adults: String(params.adults),
                children: String(params.children),
                infants: String(params.infants),
                cabin_class: params.cabin_class,
                max_stops: String(params.max_stops ?? 1),
              });
              if (params.return_date) query.set("return_date", params.return_date);
              else query.set("one_way", "1");
              router.push(tenant.href(`/flights?${query.toString()}`));
            }}
            compact
            showCancel
            onCancel={() => setShowSearchForm(false)}
          />
        </SearchCard>
      )}

      <div className="mt-4">
        <TripBanner
          origin={detail.params.origin}
          destination={detail.params.destination}
          roundTrip={roundTrip}
          departureDate={detail.params.departure_date}
          returnDate={detail.params.return_date}
          travelers={travelerCountLabel}
          cabin={CABIN_LABELS[detail.params.cabin_class as keyof typeof CABIN_LABELS] ?? "Economy"}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <ItineraryDetail flight={detail.flight} />

          <div>
            <h2 className="mb-3 text-lg font-bold tracking-tight">Choose your fare</h2>
            {error ? (
              <ErrorNotice message={error} />
            ) : fares === null ? (
              <div className="flex justify-center py-16">
                <Spinner className="h-8 w-8" />
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {fares.map((fare) => {
                  const amount = toAmount(fare.customer_price ?? fare.price);
                  return (
                    <FareCard
                      key={fare.offer_id}
                      fare={fare}
                      cheapest={lowestAmount !== null && amount === lowestAmount}
                      selected={fare.offer_id === selectedFareId}
                      onSelect={() => setSelectedFareId(fare.offer_id)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="space-y-4">
            <div>
              <p className="text-sm text-muted">
                {detail.params.origin} → {detail.params.destination} · {roundTrip ? "Round trip" : "One way"}
              </p>
              {selectedFare ? (
                <>
                  <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-brand">
                    {selectedFare.cabin_class_marketing_name || selectedFare.cabin_class || "Fare"}
                  </p>
                  <p className="text-base font-bold">{selectedFare.fare_brand_name || "Standard"}</p>
                </>
              ) : (
                <p className="mt-1 text-xs text-muted">Pick a fare to see its details here.</p>
              )}
            </div>

            <SelectedFlightSummary fare={detail.flight} />

            {selectedFare && (
              <div className="flex flex-col gap-2 sm:flex-row">
                <PolicyCard title="Changeable" allowed={selectedFare.changeable} fee={selectedFare.change_fee} currency={selectedFare.fee_currency} fmtPrice={fmtPrice} />
                <PolicyCard title="Refundable" allowed={selectedFare.refundable} fee={selectedFare.refund_fee} currency={selectedFare.fee_currency} fmtPrice={fmtPrice} />
              </div>
            )}

            <div className="border-t border-border pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted">Total for all travelers</span>
                <span className="text-xl font-bold tabular-nums">
                  {selectedAmount === null ? "—" : fmtPrice(selectedAmount, selectedCurrency)}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background p-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold">Travelers</p>
                <button
                  type="button"
                  onClick={() => setEditingTravelers(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                >
                  <Pencil className="h-3 w-3" aria-hidden />
                  Edit
                </button>
              </div>
              <p className="mt-1 text-xs text-muted">
                {travelerCountLabel || "1 adult"}
                {(passengers[0]?.given_name || passengers[0]?.family_name) && (
                  <> · {`${passengers[0].given_name} ${passengers[0].family_name}`.trim()}</>
                )}
                {email && <> · {email}</>}
              </p>
            </div>

            <Button
              className="w-full"
              disabled={!selectedFare}
              onClick={() => {
                if (!selectedFare) return;
                stashSelectedFare(tenant.agencyKey, { params: effectiveParams, fare: selectedFare });
                router.push(tenant.href("/flights/checkout"));
              }}
            >
              Continue to checkout
            </Button>
          </Card>
        </div>
      </div>

      <Modal
        open={editingTravelers}
        onClose={() => setEditingTravelers(false)}
        title="Traveler details"
        description="Saved automatically as you type."
        size="lg"
        footer={<Button onClick={() => setEditingTravelers(false)}>Done</Button>}
      >
        <div className="space-y-4">
          <TravelerCountsEditor counts={counts} onChange={updateCounts} />
          <TravelerDetailsForm
            email={email}
            onEmailChange={setEmail}
            phone={phone}
            onPhoneChange={setPhone}
            passengers={passengers}
            onPassengerChange={setPassengerField}
            passportRequired={selectedFare?.passport_required ?? detail.flight.passport_required}
            params={effectiveParams}
          />
        </div>
      </Modal>
    </div>
  );
}
