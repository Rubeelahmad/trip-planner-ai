"use client";

/** One AI-drafted proposal tier (Budget/Comfort/Premium) — price, pitch,
 * an expandable flight/hotel/itinerary preview, and a caller-supplied
 * actions slot (send buttons in AiProposalGeneratorModal, a "Save as trip
 * plan" button in the live proposal planner's approval card). Shared so
 * both places render tiers identically. */
import { useState } from "react";
import type { ReactNode } from "react";
import { Copy, Eye, FileText, Hotel, Plane, ScrollText } from "lucide-react";
import clsx from "clsx";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { SelectedFlightCard, SelectedHotelCard } from "@/components/ResultCards";
import { ItineraryMarkdown } from "@/components/agency/insights/ItineraryMarkdown";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { agencyApi, type TripProposal } from "@/lib/b2bApi";
import { formatMoney } from "@/lib/format";
import { getSiteUrl } from "@/lib/siteUrl";

export const TIER_ACCENT: Record<TripProposal["label"], string> = {
  Budget: "bg-success",
  Comfort: "bg-brand",
  Premium: "bg-accent",
};

export function ProposalTierCard({
  proposal,
  destination,
  expanded,
  onToggleExpand,
  actions,
  savedShareToken,
}: {
  proposal: TripProposal;
  /** Needed only for the PDF preview call (TripProposal itself carries no
   * destination field — see b2bApi.ts's TripProposal docstring). */
  destination: string;
  expanded: boolean;
  onToggleExpand: () => void;
  actions: ReactNode;
  /** Set once this tier has been saved as a trip plan — shows a "Copy
   * share link" button to its public page (/tp/{token}), same as every
   * other trip plan already has. Unsaved tiers have no link yet. */
  savedShareToken?: string | null;
}) {
  const [previewing, setPreviewing] = useState(false);
  const flight = proposal.flight as unknown as FlightOfferOption | null;
  const hotel = proposal.hotel as unknown as HotelOfferOption | null;

  async function previewPdf() {
    setPreviewing(true);
    try {
      await agencyApi.previewProposalPdf({
        destination, label: proposal.label, title: proposal.title, pitch: proposal.pitch,
        total_price: proposal.total_price, currency: proposal.currency,
        flight: proposal.flight, hotel: proposal.hotel, itinerary_text: proposal.itinerary_text,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open the preview — please try again.");
    } finally {
      setPreviewing(false);
    }
  }

  function copyShareLink(e: React.MouseEvent) {
    e.preventDefault();
    const url = `${getSiteUrl()}/tp/${savedShareToken}`;
    navigator.clipboard.writeText(url).then(
      () => toast.success("Share link copied."),
      () => toast.error("Could not copy the link.")
    );
  }

  return (
    <li className="overflow-hidden rounded-xl border border-border bg-background">
      <div className={clsx("h-1", TIER_ACCENT[proposal.label] ?? "bg-brand")} aria-hidden />
      <div className="p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-brand">{proposal.label}</p>
            <p className="text-sm font-semibold">{proposal.title}</p>
          </div>
          <p className="whitespace-nowrap text-base font-bold tabular-nums">
            {formatMoney(Math.round(proposal.total_price * 100), proposal.currency)}
          </p>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-foreground/80">{proposal.pitch}</p>

        {expanded && (
          <div className="mt-3 space-y-3">
            {flight ? (
              <SelectedFlightCard flight={flight} />
            ) : (
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <Plane className="h-3.5 w-3.5" aria-hidden /> No flight included in this tier.
              </p>
            )}
            {hotel ? (
              <SelectedHotelCard hotel={hotel} />
            ) : (
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <Hotel className="h-3.5 w-3.5" aria-hidden /> No hotel included in this tier.
              </p>
            )}
            {proposal.itinerary_text ? (
              <div>
                <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                  <ScrollText className="h-3.5 w-3.5" aria-hidden /> Day-by-day plan
                </h4>
                <div className="mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-border bg-surface px-3 py-2">
                  <ItineraryMarkdown markdown={proposal.itinerary_text} />
                </div>
              </div>
            ) : null}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" icon={Eye} onClick={onToggleExpand}>
            {expanded ? "Hide details" : "View details"}
          </Button>
          <Button size="sm" variant="secondary" icon={FileText} loading={previewing} onClick={previewPdf}>
            Preview PDF
          </Button>
          {savedShareToken && (
            <Button size="sm" variant="secondary" icon={Copy} onClick={copyShareLink}>
              Copy share link
            </Button>
          )}
          {actions}
        </div>
      </div>
    </li>
  );
}
