"use client";

import { CheckCircle2, Loader2 } from "lucide-react";
import { AGENT_LABELS } from "@/lib/chatApi";

const ORDER = [
  "extract_details",
  "clarify",
  "supervisor",
  "weather_agent",
  "flights_agent",
  "select_flight",
  "hotels_agent",
  "select_hotel",
  "itinerary_agent",
  "output_guardrail",
  "approval",
];

/** Live strip of which graph nodes have fired this turn — visualizes the
 * supervisor's routing decisions as they happen. */
export default function AgentTraceStrip({
  steps,
  active,
}: {
  steps: string[];
  active: boolean;
}) {
  if (steps.length === 0) return null;

  const seen = new Set(steps);
  const visible = ORDER.filter((n) => seen.has(n));
  const current = steps[steps.length - 1];

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-11 text-xs text-muted">
      {visible.map((node) => {
        const isCurrent = active && node === current;
        return (
          <span
            key={node}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 transition ${
              isCurrent
                ? "border-brand/40 bg-brand/10 text-brand"
                : "border-border bg-surface text-muted"
            }`}
          >
            {isCurrent ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3 w-3 text-success" />
            )}
            {AGENT_LABELS[node] ?? node}
          </span>
        );
      })}
    </div>
  );
}
