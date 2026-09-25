"use client";

import { Compass, MapPin } from "lucide-react";
import type { PlaceRecommendation } from "@/lib/chatApi";

/** Shown after a successful PDF download — AI-suggested related
 * destinations, each one click away from planning that trip too (in this
 * same chat planner). */
export default function RecommendationsPanel({
  recommendations,
  onPlan,
}: {
  recommendations: PlaceRecommendation[];
  onPlan: (place: string) => void;
}) {
  if (recommendations.length === 0) return null;

  return (
    <div className="ml-11 space-y-3 rounded-2xl border border-brand/20 bg-brand/5 p-4">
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
  );
}
