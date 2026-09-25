"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Bot, Sparkles } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import TripForm from "@/components/TripForm";
import ResultsSkeleton from "@/components/ResultsSkeleton";
import {
  BudgetSection,
  FlightsSection,
  HotelsSection,
  WeatherSection,
} from "@/components/ResultCards";
import {
  AgenticItinerary,
  DestinationSummary,
  ToolTrace,
} from "@/components/ItineraryPanel";
import { ApiError, checkHealth, planTrip, type TripRequest, type TripResponse } from "@/lib/api";

export default function QuickPlanPage() {
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TripResponse | null>(null);

  useEffect(() => {
    checkHealth().then(setApiOnline);
  }, []);

  async function handleSubmit(req: TripRequest) {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await planTrip(req);
      setResult(res);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <PortalShell apiOnline={apiOnline}>
      <div className="flex-1">
        <section className="border-b border-border bg-gradient-to-b from-brand/[0.06] to-transparent px-6 pb-10 pt-14 sm:pb-14 sm:pt-20">
          <div className="mx-auto max-w-3xl text-center">
            <span className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-muted">
              <Bot className="h-3.5 w-3.5 text-brand" />
              Quick form · single-shot planner
            </span>
            <h1 className="text-3xl font-bold tracking-tight sm:text-5xl">
              Plan your next trip
              <span className="text-brand"> in seconds</span>
            </h1>
            <p className="mx-auto mt-4 max-w-xl text-sm text-muted sm:text-base">
              A one-shot form that autonomously searches flights, hotels, and weather
              forecasts, then builds a complete, budget-aware itinerary. Prefer a
              conversation instead? Try the{" "}
              <Link href="/" className="font-medium text-brand underline underline-offset-2">
                chat planner
              </Link>
              .
            </p>
          </div>

          <div className="mx-auto mt-8 max-w-3xl">
            <TripForm onSubmit={handleSubmit} loading={loading} />
          </div>
        </section>

        <section className="mx-auto max-w-3xl px-6 py-10">
          {apiOnline === false && (
            <div className="mb-6 flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Can&apos;t reach the trip planner API. Make sure the FastAPI
                backend is running (e.g. <code>uvicorn app.main:app</code>)
                and{" "}
                <code className="rounded bg-danger/10 px-1">
                  NEXT_PUBLIC_API_URL
                </code>{" "}
                points to it.
              </span>
            </div>
          )}

          {error && (
            <div className="mb-6 flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading && <ResultsSkeleton />}

          {!loading && result && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-medium text-muted">
                <Sparkles className="h-3.5 w-3.5 text-brand" />
                {result.mode === "agentic"
                  ? "Planned autonomously by Claude"
                  : "Planned via deterministic tool pipeline"}
              </div>

              {result.data?.geocode && (
                <DestinationSummary geo={result.data.geocode} />
              )}

              {result.mode === "agentic" && (
                <AgenticItinerary text={result.itinerary} />
              )}

              {result.data?.weather && (
                <WeatherSection result={result.data.weather} />
              )}

              {(result.data?.flights || result.data?.hotels) && (
                <div className="grid gap-4 sm:grid-cols-2">
                  {result.data?.flights && (
                    <FlightsSection result={result.data.flights} />
                  )}
                  {result.data?.hotels && (
                    <HotelsSection result={result.data.hotels} />
                  )}
                </div>
              )}

              {result.data?.budget && (
                <BudgetSection result={result.data.budget} />
              )}

              <ToolTrace calls={result.tool_calls} />
            </div>
          )}

          {!loading && !result && !error && (
            <div className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted">
              Fill in your trip details above and Plan To Travel will build
              your itinerary using live travel data.
            </div>
          )}
        </section>
      </div>
    </PortalShell>
  );
}
