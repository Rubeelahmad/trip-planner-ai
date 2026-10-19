"use client";

import { useSearchParams } from "next/navigation";
import AgencyAiPlannerChat from "@/components/agency/planner/AgencyAiPlannerChat";

const DEFAULT_RETURN_TO = "/agency/proposals";

/** Only ever a same-origin relative path — never follows an arbitrary
 * `from` value (which comes straight off the URL) anywhere external. */
function safeReturnTo(raw: string | null): string {
  if (raw && raw.startsWith("/") && !raw.startsWith("//")) return raw;
  return DEFAULT_RETURN_TO;
}

export default function AgencyProposalPlannerPage() {
  const params = useSearchParams();
  const returnTo = safeReturnTo(params.get("from"));

  return <AgencyAiPlannerChat returnTo={returnTo} variant="proposal" />;
}
