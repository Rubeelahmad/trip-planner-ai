"use client";

/** The public, unauthenticated page a traveler lands on from a trip
 * plan's share link (copied from the agency dashboard's editor, or sent
 * by email/WhatsApp — see routers/public.py's public_trip_plan and
 * routers/agency.py's send_trip_plan_email/whatsapp). No tenant context,
 * no dashboard chrome — just this one plan and the agency's own
 * branding, resolved entirely from the opaque share token in the URL.
 * Mirrors /p/[token] (the custom-proposal share page) structurally. */
import { useParams } from "next/navigation";
import { Download, Globe, Hotel as HotelIcon, Mail, MapPin, Phone, Plane } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { ItineraryMarkdown } from "@/components/agency/insights/ItineraryMarkdown";
import { publicApi, type PublicTripPlan } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate, formatPrice } from "@/lib/format";

function AgencyMark({ plan }: { plan: PublicTripPlan }) {
  return (
    <div className="flex items-center gap-2.5">
      {plan.agency_logo_url ? (
        // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
        <img src={plan.agency_logo_url} alt="" className="h-9 w-9 shrink-0 rounded-xl border border-border bg-surface object-contain" />
      ) : (
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
          style={{ background: plan.agency_brand_color || "#d6136c" }}
        >
          {plan.agency_name
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0]?.toUpperCase())
            .join("")}
        </span>
      )}
      <p className="text-sm font-semibold">{plan.agency_name}</p>
    </div>
  );
}

export default function TripPlanSharePage() {
  const params = useParams<{ token: string }>();
  const { data: plan, error, loading } = useApi(() => publicApi.tripPlan(params.token), [params.token]);

  if (loading && !plan) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (error || !plan) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-semibold">This trip plan link isn&apos;t valid</p>
        <p className="text-sm text-muted">It may have been removed, or the link was mistyped.</p>
      </div>
    );
  }

  const brand = plan.agency_brand_color || "#d6136c";
  const contactBits = [plan.agency_contact_phone, plan.agency_contact_email, plan.agency_website].filter(Boolean);
  const plannerHref = plan.agency_public_key ? `/?agency=${encodeURIComponent(plan.agency_public_key)}` : null;
  const dateRange = plan.start_date && plan.end_date ? `${formatDate(plan.start_date)} – ${formatDate(plan.end_date)}` : null;

  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border bg-surface px-6 py-4">
        <div className="mx-auto flex max-w-2xl items-center justify-between">
          <AgencyMark plan={plan} />
          <a
            href={publicApi.tripPlanPdfUrl(params.token)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold transition hover:border-brand/40 hover:text-brand"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            Download PDF
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 px-6 py-8">
        {plan.cover_image_url && (
          // eslint-disable-next-line @next/next/no-img-element -- an agency-uploaded image, not a known/optimizable local asset
          <img src={plan.cover_image_url} alt="" className="h-64 w-full rounded-2xl object-cover" />
        )}

        <div>
          {plan.destination && (
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide" style={{ color: brand }}>
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {plan.origin ? `${plan.origin} → ${plan.destination}` : plan.destination}
            </p>
          )}
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{plan.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {plan.total_price != null && (
              <p className="text-xl font-bold tabular-nums" style={{ color: brand }}>
                {formatPrice(plan.total_price, plan.currency)}
              </p>
            )}
            {dateRange && <p className="text-xs text-muted">{dateRange}</p>}
            {plan.adults > 0 && <p className="text-xs text-muted">{plan.adults} traveler{plan.adults !== 1 ? "s" : ""}</p>}
          </div>
        </div>

        {plan.summary && <p className="text-base leading-relaxed text-foreground">{plan.summary}</p>}

        {plan.flight && (plan.flight.airline || plan.flight.flight_number || plan.flight.price != null) && (
          <div className="rounded-2xl border border-border bg-surface p-5">
            <p className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
              <Plane className="h-4 w-4" style={{ color: brand }} aria-hidden />
              Flight
            </p>
            <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
              {plan.flight.airline && (
                <>
                  <dt className="text-muted">Airline</dt>
                  <dd className="text-right font-medium">{plan.flight.airline}</dd>
                </>
              )}
              {plan.flight.departure && plan.flight.arrival && (
                <>
                  <dt className="text-muted">Route</dt>
                  <dd className="text-right font-medium">{plan.flight.departure} → {plan.flight.arrival}</dd>
                </>
              )}
              {plan.flight.price != null && (
                <>
                  <dt className="text-muted">Price</dt>
                  <dd className="text-right font-medium">{formatPrice(plan.flight.price, plan.currency)}</dd>
                </>
              )}
            </dl>
            {(plan.flight.return_departure || plan.flight.return_arrival || plan.flight.return_airline) && (
              <dl className="mt-3 grid grid-cols-2 gap-y-1.5 border-t border-border pt-3 text-sm">
                <dt className="col-span-2 mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted">Return flight</dt>
                {plan.flight.return_airline && (
                  <>
                    <dt className="text-muted">Airline</dt>
                    <dd className="text-right font-medium">{plan.flight.return_airline}</dd>
                  </>
                )}
                {plan.flight.return_departure && plan.flight.return_arrival && (
                  <>
                    <dt className="text-muted">Route</dt>
                    <dd className="text-right font-medium">{plan.flight.return_departure} → {plan.flight.return_arrival}</dd>
                  </>
                )}
              </dl>
            )}
          </div>
        )}

        {plan.hotel && (plan.hotel.name || plan.hotel.price_per_night != null) && (
          <div className="rounded-2xl border border-border bg-surface p-5">
            <p className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
              <HotelIcon className="h-4 w-4" style={{ color: brand }} aria-hidden />
              Hotel
            </p>
            <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
              {plan.hotel.name && (
                <>
                  <dt className="text-muted">Name</dt>
                  <dd className="text-right font-medium">{plan.hotel.name}</dd>
                </>
              )}
              {plan.hotel.nights != null && (
                <>
                  <dt className="text-muted">Nights</dt>
                  <dd className="text-right font-medium">{plan.hotel.nights}</dd>
                </>
              )}
              {plan.hotel.price_per_night != null && (
                <>
                  <dt className="text-muted">Price / night</dt>
                  <dd className="text-right font-medium">{formatPrice(plan.hotel.price_per_night, plan.currency)}</dd>
                </>
              )}
            </dl>
          </div>
        )}

        {plan.itinerary_text && (
          <div>
            <p className="mb-3 text-sm font-semibold">Day-by-day plan</p>
            <ItineraryMarkdown markdown={plan.itinerary_text} />
          </div>
        )}

        <div className="rounded-2xl border border-border bg-surface p-5">
          <p className="mb-3 text-sm font-semibold">Questions about this trip?</p>
          <div className="flex flex-wrap gap-3 text-sm">
            {plan.agency_contact_phone && (
              <a href={`tel:${plan.agency_contact_phone}`} className="flex items-center gap-1.5 hover:text-brand">
                <Phone className="h-3.5 w-3.5" aria-hidden />
                {plan.agency_contact_phone}
              </a>
            )}
            {plan.agency_contact_email && (
              <a href={`mailto:${plan.agency_contact_email}`} className="flex items-center gap-1.5 hover:text-brand">
                <Mail className="h-3.5 w-3.5" aria-hidden />
                {plan.agency_contact_email}
              </a>
            )}
            {plan.agency_website && (
              <a href={plan.agency_website} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 hover:text-brand">
                <Globe className="h-3.5 w-3.5" aria-hidden />
                {plan.agency_website}
              </a>
            )}
          </div>
          {contactBits.length === 0 && <p className="text-sm text-muted">Reply to the message this link was shared in.</p>}
          {plannerHref && (
            <div className="mt-4">
              <a href={plannerHref}>
                <Button size="sm">Continue planning with {plan.agency_name} &rarr;</Button>
              </a>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
