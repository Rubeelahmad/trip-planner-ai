"use client";

import { useEffect, useRef } from "react";
import { BedDouble, Flame, Loader2, Plane, Sparkles } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import PageSeo from "@/components/portal/site/PageSeo";
import RequireFeature from "@/components/portal/RequireFeature";
import LazyMount from "@/components/portal/LazyMount";
import { SearchHero } from "@/components/portal/search/shared";
import {
  PopularDestinationsMapSection,
  PopularFlightsCarousel,
  PopularHotelsCarousel,
  PopularSectionTitle,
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
  const { data, error, loading, reload } = useApi(() => publicApi.popularSearches(), []);

  // The server answers instantly with the cards and, when it has nothing
  // built yet, fetches the live prices in the background (`pending`) —
  // re-check a few times so the prices appear without a manual refresh.
  const attempts = useRef(0);
  useEffect(() => {
    if (!data?.pending || attempts.current >= 8) return;
    const timer = setTimeout(() => {
      attempts.current += 1;
      reload();
    }, 3000);
    return () => clearTimeout(timer);
  }, [data, reload]);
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
      <PageSeo page="popular" />
      <RequireFeature feature="popular_searches">
        <div className="flex-1">
          <SearchHero
            scene="sunset"
            icon={Flame}
            eyebrow={
              <>
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#4ade80] opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#4ade80]" />
                </span>
                Live from traveler searches
              </>
            }
            title={
              <>
                Popular searches <em className="italic text-[#ffb3d4]">right now</em>
              </>
            }
            subtitle="Routes and cities other travelers are searching for, with a real preview fare or rate — pick one to jump straight into full results."
          >
            {data?.pending && (
              <p className="mb-4 inline-flex items-center gap-2 text-xs font-medium text-white/80" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                Fetching live prices…
              </p>
            )}
            {(flights?.length || hotels?.length || trips?.length) ? (
              <div className="flex flex-wrap gap-2.5 text-xs font-semibold">
                {[
                  { icon: Plane, n: flights?.length ?? 0, label: "routes" },
                  { icon: BedDouble, n: hotels?.length ?? 0, label: "cities" },
                  { icon: Sparkles, n: trips?.length ?? 0, label: "trips" },
                ]
                  .filter((c) => c.n > 0)
                  .map((c) => (
                    <span key={c.label} className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 backdrop-blur">
                      <c.icon className="h-3.5 w-3.5 text-[#ffd9a0]" />
                      <span className="tabular-nums">{c.n}</span> {c.label}
                    </span>
                  ))}
              </div>
            ) : null}
          </SearchHero>

          <section className="mx-auto max-w-6xl space-y-14 px-4 py-10 sm:px-6 sm:py-12">
            <div className="rounded-[2rem] border border-border bg-surface/95 p-6 shadow-xl shadow-black/10 backdrop-blur sm:p-8">
              <PopularSectionTitle icon={Plane} title="Popular flights" subtitle="Cheapest preview fare per route" />
              <PopularFlightsCarousel routes={flights} />
            </div>

            <div>
              <PopularSectionTitle icon={BedDouble} title="Popular hotels" subtitle="Top-searched cities with a real nightly rate" />
              <LazyMount minHeight={330} once={false}>
                <PopularHotelsCarousel cities={hotels} />
              </LazyMount>
            </div>

            <div>
              <PopularSectionTitle icon={Sparkles} title="Popular trips" subtitle="Flight and hotel combined, ready for the AI planner" />
              <LazyMount minHeight={340} once={false}>
                <PopularTripsCarousel trips={trips} />
              </LazyMount>
            </div>

            {/* This section renders its own "Popular destinations" header
               (unlike the three above) so it can hide both together when
               there's nothing to show — see PopularDestinationsMapSection's
               own docstring for why it empties out more easily than the
               others. */}
            <LazyMount minHeight={420}>
              <PopularDestinationsMapSection cities={hotels} />
            </LazyMount>
          </section>
        </div>
      </RequireFeature>
    </PortalShell>
  );
}
