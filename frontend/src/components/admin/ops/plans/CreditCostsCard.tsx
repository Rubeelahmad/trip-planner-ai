"use client";

import clsx from "clsx";
import { Coins, Download, Gift, Hotel, Plane, Server, Sparkles, type LucideIcon } from "lucide-react";
import { Badge, Card, CardHeader, ErrorNotice, Skeleton } from "@/components/ui";
import type { PublicPlans } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";

const ACTIONS: { key: keyof PublicPlans["credit_costs"]; label: string; icon: LucideIcon }[] = [
  { key: "trip_search", label: "AI trip search", icon: Sparkles },
  { key: "plan_download", label: "Itinerary PDF download", icon: Download },
  { key: "flight_search", label: "Flight search", icon: Plane },
  { key: "hotel_search", label: "Hotel search", icon: Hotel },
];

function Tile({
  icon: Icon,
  label,
  value,
  free,
  highlight,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  free?: boolean;
  highlight?: boolean;
}) {
  return (
    <div
      className={clsx(
        "flex items-center gap-3 rounded-xl border p-3",
        highlight ? "border-brand/25 bg-brand/5" : "border-border bg-background"
      )}
    >
      <span
        className={clsx(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
          highlight ? "bg-brand text-brand-foreground" : "bg-brand/10 text-brand"
        )}
      >
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="truncate text-xs text-muted">{label}</p>
        <p className={clsx("text-sm font-bold tabular-nums", free && "text-success")}>{value}</p>
      </div>
    </div>
  );
}

export default function CreditCostsCard({
  data,
  error,
  onRetry,
}: {
  data: PublicPlans | undefined;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <Card>
      <CardHeader
        icon={Coins}
        title="Credit costs"
        description="What each traveller action deducts from an agency's credit balance."
        action={
          <Badge>
            <Server className="h-3 w-3" aria-hidden />
            Server setting
          </Badge>
        }
      />
      {error && !data ? (
        <ErrorNotice message={error} onRetry={onRetry} />
      ) : !data ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-busy="true" aria-label="Loading credit costs">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {ACTIONS.map((a) => {
            const cost = data.credit_costs[a.key];
            return (
              <Tile
                key={a.key}
                icon={a.icon}
                label={a.label}
                value={cost === 0 ? "Free" : `${formatNumber(cost)} ${cost === 1 ? "credit" : "credits"}`}
                free={cost === 0}
              />
            );
          })}
          <Tile
            icon={Gift}
            label="Trial credits on approval"
            value={`${formatNumber(data.trial_credits)} ${data.trial_credits === 1 ? "credit" : "credits"}`}
            highlight
          />
        </div>
      )}
      <p className="mt-4 text-xs leading-relaxed text-muted">
        These are configured on the server through environment settings (<code className="font-mono">CREDIT_COST_*</code>{" "}
        and <code className="font-mono">TRIAL_CREDITS</code>) and can&apos;t be changed from the dashboard. Trial
        credits are granted once, when an agency is first approved.
      </p>
    </Card>
  );
}
