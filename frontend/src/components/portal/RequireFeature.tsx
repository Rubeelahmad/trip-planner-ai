"use client";

import { ShieldAlert } from "lucide-react";
import { EmptyState } from "@/components/ui";
import { useTenant } from "@/components/portal/TenantProvider";
import type { AgencyFeatureKey } from "@/lib/b2bApi";

const FEATURE_LABEL: Record<AgencyFeatureKey, string> = {
  plan_with_ai: "AI trip planning",
  flights: "Flight search",
  hotels: "Hotel search",
  packages: "Travel packages",
  popular_searches: "Popular searches",
};

/**
 * Gates a page behind a super-admin-controlled entitlement
 * (agency.enabled_features — see FeaturesCard.tsx/deps.require_feature).
 * Hiding the nav link (Header.tsx) stops most travelers from ever landing
 * here, but someone can still type the URL directly or follow an old
 * bookmark — this is what they see instead of a half-broken page (an
 * empty search form that 403s the moment it's submitted). The backend
 * rejects the underlying API calls regardless, so this is a clean
 * explanation on top of a real restriction, not the only thing enforcing
 * it.
 *
 * The platform's own marketplace site (no agency) never gates anything —
 * every feature is always available there, same as the backend's own
 * no-op for direct traffic in deps.require_feature.
 */
export default function RequireFeature({
  feature,
  children,
}: {
  feature: AgencyFeatureKey;
  children: React.ReactNode;
}) {
  const tenant = useTenant();
  const enabled = tenant.agency?.enabled_features[feature] ?? true;
  if (enabled) return <>{children}</>;

  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <EmptyState
        icon={ShieldAlert}
        title="Not available here"
        description={`${FEATURE_LABEL[feature]} isn't offered on ${tenant.agency?.name ?? "this"}'s planner.`}
      />
    </div>
  );
}
