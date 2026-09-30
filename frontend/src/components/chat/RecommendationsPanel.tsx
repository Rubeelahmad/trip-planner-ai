"use client";

import { BedDouble, Compass, MapPin } from "lucide-react";
import type { HotelsResult } from "@/lib/api";
import type { PlaceRecommendation } from "@/lib/chatApi";

/** Shown after a successful PDF download (or an idle chat wrapping up —
 * see ChatWindow.tsx) — AI-suggested related destinations, each one click
 * away from planning that trip too (in this same chat planner), plus real
 * hotel offers for the destination just planned, when dates were known. */
export default function RecommendationsPanel({
  recommendations,
  hotels,
  onPlan,
}: {
  recommendations: PlaceRecommendation[];
  hotels?: HotelsResult | null;
  onPlan: (place: string) => void;
}) {
  const hotelOptions = hotels?.hotels ?? hotels?.mock?.hotels ?? [];
  if (recommendations.length === 0 && hotelOptions.length === 0) return null;

  return (
    <div className="ml-11 space-y-4 rounded-2xl border border-brand/20 bg-brand/5 p-4">
      {recommendations.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/10 text-brand">
              <Compass className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold">You might also like</p>
              <p className="text-xs text-muted">A few places worth planning next</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {recommendations.map((rec) => (
              <div
                key={rec.name}
                className="flex flex-col justify-between rounded-xl border border-border bg-surface p-3.5 shadow-sm"
              >
                <div>
                  <div className="flex items-center gap-1.5 text-sm font-semibold">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-brand" />
                    {rec.name}
                  </div>
                  <p className="mt-1 text-xs text-muted">{rec.reason}</p>
                </div>
                <button
                  onClick={() => onPlan(rec.name)}
                  className="mt-3 rounded-lg border border-brand/30 bg-brand/5 px-3 py-1.5 text-xs font-semibold text-brand transition hover:bg-brand/10"
                >
                  Plan this trip
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {hotelOptions.length > 0 && (
        <div className="space-y-3 border-t border-brand/10 pt-4">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/10 text-brand">
              <BedDouble className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold">Hotels you might like{hotels?.city ? ` in ${hotels.city}` : ""}</p>
              <p className="text-xs text-muted">Real offers for the same dates</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {hotelOptions.slice(0, 4).map((hotel, i) => (
              <div key={i} className="rounded-xl border border-border bg-surface p-3.5 shadow-sm">
                <p className="text-sm font-semibold">{hotel.name}</p>
                {hotel.room_type && <p className="mt-0.5 text-xs text-muted">{hotel.room_type}</p>}
                {hotel.price && (
                  <p className="mt-2 text-sm font-semibold text-brand">
                    {hotel.currency} {hotel.price}
                    <span className="ml-1 text-xs font-normal text-muted">/ stay</span>
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
