"use client";

import { useState } from "react";
import { ChevronDown, MapPinned, Sparkles, Wrench } from "lucide-react";
import type { GeocodeResult, ToolCall } from "@/lib/api";

export function DestinationSummary({ geo }: { geo: GeocodeResult }) {
  if (geo.error) return null;
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-4 shadow-sm">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
        <MapPinned className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold">{geo.display_name}</p>
        <p className="text-xs text-muted">
          {geo.country} · {geo.lat?.toFixed(2)}, {geo.lon?.toFixed(2)}
        </p>
      </div>
    </div>
  );
}

export function AgenticItinerary({ text }: { text: string }) {
  return (
    <div className="rounded-2xl border border-brand/20 bg-gradient-to-br from-brand/[0.04] to-accent/[0.04] p-5 shadow-sm sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/10 text-brand">
          <Sparkles className="h-4 w-4" />
        </div>
        <h3 className="text-sm font-semibold">Your AI-planned itinerary</h3>
      </div>
      <div className="prose prose-sm max-w-none whitespace-pre-wrap text-[13.5px] leading-relaxed text-foreground">
        {text}
      </div>
    </div>
  );
}

export function ToolTrace({ calls }: { calls: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  if (!calls.length) return null;

  return (
    <div className="rounded-2xl border border-border bg-surface shadow-sm">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between p-4 text-left"
      >
        <span className="flex items-center gap-2 text-sm font-medium">
          <Wrench className="h-4 w-4 text-muted" />
          Agent tool trace
          <span className="rounded-full bg-background px-2 py-0.5 text-xs text-muted">
            {calls.length} call{calls.length === 1 ? "" : "s"}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 text-muted transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      {open && (
        <div className="space-y-2 border-t border-border p-4">
          {calls.map((call, i) => (
            <div
              key={i}
              className="rounded-lg bg-background p-3 font-mono text-xs"
            >
              <span className="text-brand">{call.tool}</span>
              <span className="text-muted">
                ({JSON.stringify(call.input)})
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
