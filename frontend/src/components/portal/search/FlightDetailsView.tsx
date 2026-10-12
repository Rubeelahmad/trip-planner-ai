"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, MessageSquareWarning, Plane, PlaneLanding, PlaneTakeoff, Users } from "lucide-react";
import type { FlightItinerary, FlightOfferOption } from "@/lib/api";
import { Badge, Button, Card, EmptyState } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { offerMinutes } from "@/components/portal/search/FlightCard";
import { readSelectedFlight } from "@/components/portal/search/detailStorage";
import { adultsPhrase, clockTime, countryFlag, dayShift, formatMinutes, isoDurationMinutes, plural, shortDay, toAmount } from "@/components/portal/search/utils";

function SegmentDetail({ segment }: { segment: FlightItinerary["segments"][number] }) {
  const [logoFailed, setLogoFailed] = useState(false);
  const showLogo = segment.carrier_logo_url && !logoFailed;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border bg-background p-3.5">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand ring-1 ring-brand/15">
        {showLogo ? (
          // eslint-disable-next-line @next/next/no-img-element -- external, unpredictable CDN domain; next/image would need every airline's host allow-listed
          <img
            src={segment.carrier_logo_url ?? undefined}
            alt={segment.carrier_name || segment.carrier}
            className="h-6 w-6 object-contain"
            onError={() => setLogoFailed(true)}
          />
        ) : (
          <Plane className="h-4 w-4" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">
          {segment.carrier_name || segment.carrier} {segment.flight_number}
          {segment.aircraft && <span className="font-normal text-muted"> · {segment.aircraft}</span>}
        </p>
        <div className="mt-1.5 flex items-center gap-3 text-xs text-muted">
          <span>
            <span className="font-semibold text-foreground">{clockTime(segment.departure)}</span>{" "}
            {countryFlag(segment.from_country) && <span aria-hidden>{countryFlag(segment.from_country)} </span>}
            {segment.from} ({shortDay(segment.departure)})
          </span>
          <span aria-hidden>→</span>
          <span>
            <span className="font-semibold text-foreground">{clockTime(segment.arrival)}</span>{" "}
            {countryFlag(segment.to_country) && <span aria-hidden>{countryFlag(segment.to_country)} </span>}
            {segment.to} ({shortDay(segment.arrival)})
          </span>
        </div>
      </div>
    </div>
  );
}

function SimilarFlightRow({ offer, onSelect }: { offer: FlightOfferOption; onSelect: () => void }) {
  const fmtPrice = useFormatPrice();
  const amount = toAmount(offer.price);
  const first = offer.itineraries[0]?.segments[0];
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-3 rounded-xl border border-border bg-surface p-3 text-left transition hover:border-brand/40 hover:shadow-sm"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
        <Plane className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{first ? `${first.carrier_name || first.carrier} ${first.flight_number}` : "Flight"}</span>
        <span className="mt-0.5 block text-xs text-muted tabular-nums">
          {formatMinutes(offerMinutes(offer))} · {Math.max(0, (offer.itineraries[0]?.segments.length ?? 1) - 1) === 0 ? "Nonstop" : "1+ stop"}
        </span>
      </span>
      <span className="shrink-0 text-right text-sm font-bold tabular-nums">
        {amount === null ? "—" : fmtPrice(amount, offer.currency)}
      </span>
    </button>
  );
}

export default function FlightDetailsView() {
  const tenant = useTenant();
  const router = useRouter();
  const fmtPrice = useFormatPrice();
  const [detail] = useState(() => readSelectedFlight(tenant.agencyKey));

  const similar = useMemo(() => {
    if (!detail) return [];
    const { flight, allFlights } = detail;
    const minutes = offerMinutes(flight);
    return allFlights
      .filter((f) => f.option_id !== flight.option_id)
      .sort((a, b) => Math.abs(offerMinutes(a) - minutes) - Math.abs(offerMinutes(b) - minutes))
      .slice(0, 4);
  }, [detail]);

  if (!detail) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card>
          <EmptyState
            icon={MessageSquareWarning}
            title="No flight selected"
            description="This page only works right after picking a flight from the search results — head back and choose one."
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

  const { flight, params } = detail;
  const amount = toAmount(flight.price);
  const roundTrip = flight.itineraries.length > 1;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <Link
        href={tenant.href("/flights")}
        className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to results
      </Link>

      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
              <PlaneTakeoff className="h-5 w-5 shrink-0 text-brand" />
              {params.origin}
              <span className="text-muted">→</span>
              {params.destination}
              <PlaneLanding className="h-5 w-5 shrink-0 text-brand" />
            </h1>
            <p className="mt-1 text-sm text-muted">
              {flight.labels.length > 0 && (
                <span className="mr-2 inline-flex gap-1.5">
                  {flight.labels.map((l) => (
                    <Badge key={l} tone={l === "Cheapest" ? "success" : "info"} dot>
                      {l}
                    </Badge>
                  ))}
                </span>
              )}
              {adultsPhrase(params.adults)}
              {roundTrip ? " · round trip" : " · one way"}
            </p>
          </div>

          {flight.itineraries.map((itin, i) => {
            const first = itin.segments[0];
            const last = itin.segments[itin.segments.length - 1];
            const shift = first && last ? dayShift(first.departure, last.arrival) : 0;
            return (
              <Card key={i}>
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold">{roundTrip ? (i === 0 ? "Outbound" : "Return") : "Outbound"}</h2>
                  <p className="text-xs font-medium text-muted tabular-nums">
                    {formatMinutes(isoDurationMinutes(itin.duration))}
                    {shift > 0 && ` · +${plural(shift, "day")}`}
                  </p>
                </div>
                <div className="space-y-2">
                  {itin.segments.map((seg, j) => (
                    <SegmentDetail key={j} segment={seg} />
                  ))}
                </div>
              </Card>
            );
          })}
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="space-y-4">
            <div>
              <p className="text-3xl font-bold tracking-tight tabular-nums">
                {amount === null ? "Price on request" : fmtPrice(amount, flight.currency)}
              </p>
              <p className="text-xs text-muted">total · {adultsPhrase(params.adults)}</p>
            </div>
            <div className="space-y-1.5 border-t border-border pt-3 text-sm">
              <p className="flex items-center justify-between">
                <span className="text-muted">Departure</span>
                <span className="font-semibold">{shortDay(flight.itineraries[0]?.segments[0]?.departure || "")}</span>
              </p>
              {roundTrip && (
                <p className="flex items-center justify-between">
                  <span className="text-muted">Return</span>
                  <span className="font-semibold">{shortDay(flight.itineraries[1]?.segments[0]?.departure || "")}</span>
                </p>
              )}
              <p className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-muted">
                  <Users className="h-3.5 w-3.5" /> Passengers
                </span>
                <span className="font-semibold">{params.adults}</span>
              </p>
            </div>
            <Button className="w-full" disabled={amount === null} onClick={() => router.push(tenant.href("/flights/fare-options"))}>
              Book now
            </Button>
          </Card>

          {similar.length > 0 && (
            <div>
              <h2 className="mb-2 px-1 text-sm font-semibold">Similar flights</h2>
              <div className="space-y-2">
                {similar.map((f) => (
                  <SimilarFlightRow
                    key={f.option_id}
                    offer={f}
                    onSelect={() => {
                      if (!detail) return;
                      window.sessionStorage.setItem(
                        `ptt_flight_selected:${tenant.agencyKey ?? "direct"}`,
                        JSON.stringify({ ...detail, flight: f })
                      );
                      window.location.reload();
                    }}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

    </div>
  );
}
