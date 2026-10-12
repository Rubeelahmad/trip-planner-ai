"use client";

import { useState, type ComponentType } from "react";
import { BedDouble, Package, Plane, RotateCcw, SlidersHorizontal, Sparkles, Zap } from "lucide-react";
import { Button, Card, CardHeader, Toggle } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { AGENCY_FEATURE_KEYS, adminApi, type Agency, type AgencyFeatureKey, type AgencyFeatures } from "@/lib/b2bApi";

const FEATURE_META: Record<AgencyFeatureKey, { label: string; description: string; icon: ComponentType<{ className?: string }> }> = {
  plan_with_ai: {
    label: "Plan with AI",
    description: "The conversational AI trip planner — their widget's home tab.",
    icon: Sparkles,
  },
  flights: { label: "Flights", description: "Flight search, fare options and checkout.", icon: Plane },
  hotels: { label: "Hotels", description: "Hotel search and checkout.", icon: BedDouble },
  packages: { label: "Packages", description: "Their own curated travel packages tab.", icon: Package },
  popular_searches: {
    label: "Popular searches",
    description: "Trending routes, hotels and destinations page.",
    icon: Zap,
  },
};

/**
 * What this agency's widget can actually offer travelers — a super-admin-
 * only entitlement (there is no agency-self-service equivalent, by
 * product decision: an agency that doesn't sell hotels shouldn't be able
 * to flip that tab back on for itself). Turning something off here hides
 * it in the nav and on direct navigation, AND rejects it server-side
 * (app/platform/deps.py's require_feature) — a real switch, not cosmetic.
 */
export default function FeaturesCard({ agency, onSaved }: { agency: Agency; onSaved: (agency: Agency) => void }) {
  const [values, setValues] = useState<AgencyFeatures>(agency.enabled_features);
  const [busy, setBusy] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);

  const dirty = AGENCY_FEATURE_KEYS.some((key) => values[key] !== agency.enabled_features[key]);

  async function save() {
    setBusy(true);
    try {
      const updated = await adminApi.updateAgency(agency.id, { enabled_features: values });
      onSaved(updated);
      toast.success("Features updated");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the feature settings.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleRefundEligible(next: boolean) {
    setRefundBusy(true);
    try {
      const updated = await adminApi.updateAgency(agency.id, { refund_eligible: next });
      onSaved(updated);
      toast.success(next ? "This agency can now request refunds." : "This agency can no longer request refunds.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save this setting.");
    } finally {
      setRefundBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader
        icon={SlidersHorizontal}
        title="Features"
        description="What this agency's planner is actually allowed to offer travelers"
      />
      <div className="space-y-2.5">
        {AGENCY_FEATURE_KEYS.map((key) => {
          const meta = FEATURE_META[key];
          return (
            <div key={key} className="flex items-start justify-between gap-3 rounded-xl border border-border p-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <meta.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{meta.label}</p>
                  <p className="text-xs text-muted">{meta.description}</p>
                </div>
              </div>
              <Toggle
                checked={values[key]}
                onChange={(next) => setValues((v) => ({ ...v, [key]: next }))}
                disabled={busy}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-end gap-2 border-t border-border pt-4">
        {dirty && (
          <Button variant="ghost" onClick={() => setValues(agency.enabled_features)} disabled={busy}>
            Discard
          </Button>
        )}
        <Button onClick={save} loading={busy} disabled={!dirty}>
          Save changes
        </Button>
      </div>

      <div className="mt-4 flex items-start justify-between gap-3 border-t border-border pt-4">
        <div className="flex min-w-0 items-start gap-2.5">
          <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-semibold">Refund eligible</p>
            <p className="text-xs text-muted">
              Allows this agency to request a refund on a paid invoice. Off by default for every agency — an explicit
              allowlist, not an opt-out.
            </p>
          </div>
        </div>
        <Toggle checked={agency.refund_eligible} onChange={toggleRefundEligible} disabled={refundBusy} />
      </div>
    </Card>
  );
}
