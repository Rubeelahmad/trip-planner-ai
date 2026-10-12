"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, MessageSquareWarning, Plane, X } from "lucide-react";
import type { FlightOfferOption } from "@/lib/api";
import { publicApi } from "@/lib/b2bApi";
import { ApiError } from "@/lib/api";
import { Button, Card, EmptyState, ErrorNotice, Spinner } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { readSelectedFlight, stashSelectedFare } from "@/components/portal/search/detailStorage";
import { adultsPhrase, clockTime, toAmount } from "@/components/portal/search/utils";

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

function FareCard({ fare, onSelect }: { fare: FlightOfferOption; onSelect: () => void }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(fare.price);
  return (
    <Card className="flex flex-col">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-brand">
        {fare.cabin_class_marketing_name || fare.cabin_class || "Fare"}
      </p>
      <h3 className="mt-0.5 text-lg font-bold">{fare.fare_brand_name || "Standard"}</h3>
      <div className="mt-3 space-y-1.5">
        <ConditionRow label="Changeable" allowed={fare.changeable} fee={fare.change_fee} currency={fare.fee_currency} />
        <ConditionRow label="Refundable" allowed={fare.refundable} fee={fare.refund_fee} currency={fare.fee_currency} />
      </div>
      <div className="mt-auto pt-4">
        <p className="text-2xl font-bold tracking-tight tabular-nums">
          {amount === null ? "—" : fmtPrice(amount, fare.currency)}
        </p>
        <Button className="mt-3 w-full" onClick={onSelect}>
          Select
        </Button>
      </div>
    </Card>
  );
}

export default function FareOptionsView() {
  const tenant = useTenant();
  const router = useRouter();
  const [detail] = useState(() => readSelectedFlight(tenant.agencyKey));
  const [fares, setFares] = useState<FlightOfferOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await publicApi.flightFareOptions({
          origin: detail.params.origin, destination: detail.params.destination,
          departure_date: detail.params.departure_date, return_date: detail.params.return_date,
          adults: detail.params.adults, children: detail.params.children, infants: detail.params.infants,
          itinerary_key: detail.flight.itinerary_key,
        });
        if (!cancelled) setFares(res.fares.length > 0 ? res.fares : [detail.flight]);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Could not load fare options.");
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const first = detail.flight.itineraries[0]?.segments[0];

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link
        href={tenant.href("/flights/details")}
        className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to flight
      </Link>

      <div className="mt-4">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <Plane className="h-5 w-5 shrink-0 text-brand" />
          Choose your fare
        </h1>
        {first && (
          <p className="mt-1 text-sm text-muted">
            {detail.params.origin} → {detail.params.destination} · {clockTime(first.departure)} departure ·{" "}
            {adultsPhrase(detail.params.adults)}
          </p>
        )}
      </div>

      <div className="mt-6">
        {error ? (
          <ErrorNotice message={error} />
        ) : fares === null ? (
          <div className="flex justify-center py-16">
            <Spinner className="h-8 w-8" />
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {fares.map((fare) => (
              <FareCard
                key={fare.offer_id}
                fare={fare}
                onSelect={() => {
                  stashSelectedFare(tenant.agencyKey, { params: detail.params, fare });
                  router.push(tenant.href("/flights/checkout"));
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
