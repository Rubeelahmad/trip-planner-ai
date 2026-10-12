"use client";

import { BedDouble, Plane, Sparkles } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import RequireFeature from "@/components/portal/RequireFeature";
import {
  PopularDestinationsMapSection,
  PopularFlightsCarousel,
  PopularHotelsCarousel,
  PopularTripsCarousel,
} from "@/components/portal/PopularSearchCarousels";
import { publicApi } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";

/** Crowd-sourced "what other travelers are searching for" — distinct
 * from an agency's own curated trip packages (see /packages): these
 * cards come from aggregated search activity (repo.py's
 * get_popular_flight_routes/get_popular_hotel_cities/get_popular_trip_destinations),
 * not from anything an agency wrote. Each card is a real preview
 * (cheapest fare/rate/combo, pre-computed server-side — see public.py's
 * _build_popular_previews) — clicking a flight/hotel card deep-links
 * straight into the Flights/Hotels page with that search already
 * applied and run; a trip card hands off to the AI planner, since no
 * single search page shows a combined flight+hotel result.
 *
 * Fetched ONCE here and passed down to every row below — these four
 * sections used to each fetch publicApi.popularSearches() themselves
 * (four redundant requests for the same data) and the hotels carousel and
 * the destinations map used to each run their own independent live hotel
 * search for the same cities on top of that. One fetch, one shared set of
 * previews, no per-section network calls at all. */
export default function PopularSearchesPage() {
  const { data, error, loading } = useApi(() => publicApi.popularSearches(), []);
  // null => still loading (rows show their skeleton); a request that's
  // settled with an error degrades to empty rows (same as a genuinely
  // empty result) rather than leaving every row stuck in "loading"
  // forever, which is what passing `data` straight through would do.
  const failed = Boolean(error) && !loading;
  const flights = data?.flights ?? (failed ? [] : null);
  const hotels = data?.hotels ?? (failed ? [] : null);
  const trips = data?.trips ?? (failed ? [] : null);

  return (
    <PortalShell>
      <RequireFeature feature="popular_searches">
        <div className="flex-1">
          <section className="border-b border-border bg-gradient-to-b from-brand/[0.06] to-transparent px-6 pb-10 pt-14 sm:pb-14 sm:pt-20">
            <div className="mx-auto max-w-3xl text-center">
              <h1 className="text-3xl font-bold tracking-tight sm:text-5xl">
                Popular searches
                <span className="text-brand"> right now</span>
              </h1>
              <p className="mx-auto mt-4 max-w-xl text-sm text-muted sm:text-base">
                Routes and cities other travelers are searching for, with a real preview fare or
                rate — pick one to jump straight into full results.
              </p>
            </div>
          </section>

          <section className="mx-auto max-w-5xl space-y-10 px-6 py-10">
            <div>
              <h2 className="mb-4 flex items-center gap-1.5 text-sm font-bold">
                <Plane className="h-4 w-4 text-brand" />
                Popular flights
              </h2>
              <PopularFlightsCarousel routes={flights} />
            </div>

            <div>
              <h2 className="mb-4 flex items-center gap-1.5 text-sm font-bold">
                <BedDouble className="h-4 w-4 text-brand" />
                Popular hotels
              </h2>
              <PopularHotelsCarousel cities={hotels} />
            </div>

            <div>
              <h2 className="mb-4 flex items-center gap-1.5 text-sm font-bold">
                <Sparkles className="h-4 w-4 text-brand" />
                Popular trips
              </h2>
              <PopularTripsCarousel trips={trips} />
            </div>

            {/* This section renders its own "Popular destinations" header
               (unlike the three above) so it can hide both together when
               there's nothing to show — see PopularDestinationsMapSection's
               own docstring for why it empties out more easily than the
               others. */}
            <PopularDestinationsMapSection cities={hotels} />
          </section>
        </div>
      </RequireFeature>
    </PortalShell>
  );
}
