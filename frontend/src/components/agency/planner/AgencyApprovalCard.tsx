"use client";

/** The agency planner's "approval" step — same underlying data as the
 * client-facing ApprovalCard (chat/ApprovalCard.tsx), but the final action
 * is "Save to Trip Plans" instead of a lead-capture-gated PDF download,
 * since the person looking at this is the agency, not a traveler. Reuses
 * every presentational building block that has no lead-capture coupling
 * (ItineraryView, the flight/hotel section/selected cards, the option
 * grids for "pick a different one"). */
import { useState } from "react";
import { AlertTriangle, Bookmark, Loader2, PenLine, Sparkles } from "lucide-react";
import type { ApprovalInterrupt } from "@/lib/chatApi";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { FlightsSection, HotelsSection, SelectedFlightCard, SelectedHotelCard, WeatherSection } from "@/components/ResultCards";
import { FlightOptionsGrid } from "@/components/chat/FlightSelectionCard";
import { HotelOptionsGrid } from "@/components/chat/HotelSelectionCard";
import ItineraryView from "@/components/chat/ItineraryView";
import { ProposalTierCard } from "@/components/agency/proposals/ProposalTierCard";
import { Button } from "@/components/ui";
import type { TripProposal } from "@/lib/b2bApi";
import { formatPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export type AgencyApprovalDecision =
  | { decision: "revise"; feedback: string }
  | { decision: "reselect"; domain: "flight" | "hotel"; index: number };

export default function AgencyApprovalCard({
  interrupt, onDecision, onSave, sending, saving,
  mode = "plan",
  proposalTiers, onGenerateProposals, generatingProposals, onSaveProposalTier, savingTierIndex, savedTierShareTokens,
}: {
  interrupt: ApprovalInterrupt;
  onDecision: (decision: AgencyApprovalDecision) => void;
  onSave?: () => void;
  sending: boolean;
  saving?: boolean;
  /** "proposal" swaps the single "Save to Trip Plans" action for a
   * "Generate 3 proposals" one, drafting 2-3 priced tiers from this same
   * search instead of saving one fixed plan (the live proposal planner —
   * see AgencyAiPlannerChat's `variant` prop). */
  mode?: "plan" | "proposal";
  proposalTiers?: TripProposal[] | null;
  onGenerateProposals?: () => void;
  generatingProposals?: boolean;
  onSaveProposalTier?: (tier: TripProposal, index: number) => void;
  savingTierIndex?: number | null;
  savedTierShareTokens?: Record<number, string>;
}) {
  const { t } = useLanguage();
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [editingDomain, setEditingDomain] = useState<"flight" | "hotel" | null>(null);
  const [expandedTier, setExpandedTier] = useState<number | null>(null);
  const { data } = interrupt;

  const destination = interrupt.trip_request.destination;
  // Only what is selected counts: a skipped flight or hotel adds nothing, and with neither selected there is no estimate.
  const pickedItems = [data?.selected_flight, data?.selected_hotel].filter(Boolean);
  const totalPrice = pickedItems.length > 0 ? pickedItems.reduce((sum, item) => sum + (Number(item?.price) || 0), 0) : null;
  const currency = data?.selected_flight?.currency || data?.selected_hotel?.currency || "";

  function submitRevision(e: React.FormEvent) {
    e.preventDefault();
    if (!feedback.trim() || sending) return;
    onDecision({ decision: "revise", feedback: feedback.trim() });
    setFeedback("");
    setRevising(false);
  }

  function handleReselectFlight(option: FlightOfferOption) {
    setEditingDomain(null);
    onDecision({ decision: "reselect", domain: "flight", index: parseInt(option.option_id, 10) });
  }

  function handleReselectHotel(option: HotelOfferOption) {
    setEditingDomain(null);
    onDecision({ decision: "reselect", domain: "hotel", index: parseInt(option.option_id, 10) });
  }

  function handleEditDay(dayNumber: number, title: string, instruction: string) {
    onDecision({ decision: "revise", feedback: `For Day ${dayNumber} (${title}): ${instruction}` });
  }

  return (
    <div className="space-y-3 rounded-2xl border border-brand/30 bg-brand/5 p-4">
      {interrupt.error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5 text-xs text-danger">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{interrupt.error}</span>
        </div>
      )}
      {interrupt.guardrail_notes.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{interrupt.guardrail_notes.join(" ")}</span>
        </div>
      )}

      <div className="space-y-1.5 rounded-xl bg-brand/10 p-3.5">
        <p className="text-sm font-semibold text-brand">
          {destination
            ? `${t("approval.yourTripToPrefix")} ${destination} ${t("approval.isReadySuffix")}.`
            : t("agencyPlanner.tripReadyGeneric")}
        </p>
        {totalPrice != null && (
          <p className="text-xs font-medium text-foreground">
            {t("agencyPlanner.estimatedTotal")} {formatPrice(totalPrice, currency || "USD")}
          </p>
        )}
      </div>

      <ItineraryView
        markdown={interrupt.itinerary}
        tripRequest={interrupt.trip_request}
        onEditDay={sending ? undefined : handleEditDay}
        extraInfoCard={data?.weather ? <WeatherSection result={data.weather} /> : undefined}
      />

      {(data?.flights || data?.hotels) && (
        <div className="space-y-3">
          {(data?.selected_flight || data?.flights || data?.selected_hotel || data?.hotels) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {data?.selected_flight ? (
                <SelectedFlightCard
                  flight={data.selected_flight}
                  onEdit={
                    !sending && (data.all_flight_options?.length ?? 0) > 1
                      ? () => setEditingDomain((d) => (d === "flight" ? null : "flight"))
                      : undefined
                  }
                />
              ) : (
                data?.flights && <FlightsSection result={data.flights} />
              )}
              {data?.selected_hotel ? (
                <SelectedHotelCard
                  hotel={data.selected_hotel}
                  onEdit={
                    !sending && (data.all_hotel_options?.length ?? 0) > 1
                      ? () => setEditingDomain((d) => (d === "hotel" ? null : "hotel"))
                      : undefined
                  }
                />
              ) : (
                data?.hotels && <HotelsSection result={data.hotels} />
              )}
            </div>
          )}

          {editingDomain === "flight" && data?.all_flight_options && (
            <div className="space-y-2 rounded-2xl border border-dashed border-brand/30 bg-brand/5 p-3.5">
              <p className="text-xs font-medium text-muted">{t("approval.pickDifferentFlight")}</p>
              <FlightOptionsGrid
                options={data.all_flight_options}
                onSelect={handleReselectFlight}
                sending={sending}
                selectedOptionId={data.selected_flight?.option_id}
              />
            </div>
          )}
          {editingDomain === "hotel" && data?.all_hotel_options && (
            <div className="space-y-2 rounded-2xl border border-dashed border-brand/30 bg-brand/5 p-3.5">
              <p className="text-xs font-medium text-muted">{t("approval.pickDifferentHotel")}</p>
              <HotelOptionsGrid
                options={data.all_hotel_options}
                onSelect={handleReselectHotel}
                sending={sending}
                selectedOptionId={data.selected_hotel?.option_id}
              />
            </div>
          )}
        </div>
      )}

      <p className="text-sm font-medium">{t("approval.looksGoodQuestion")}</p>

      {!revising && mode === "plan" && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={onSave}
            disabled={sending || saving}
            className="flex items-center gap-1.5 rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bookmark className="h-4 w-4" />}
            {t("agencyPlanner.saveToTripPlans")}
          </button>
          <button
            onClick={() => setRevising(true)}
            disabled={sending || saving}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium transition hover:border-brand/50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <PenLine className="h-4 w-4" />
            {t("agencyPlanner.askForChanges")}
          </button>
        </div>
      )}

      {!revising && mode === "proposal" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <button
              onClick={onGenerateProposals}
              disabled={sending || generatingProposals}
              className="flex items-center gap-1.5 rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {generatingProposals ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {proposalTiers ? t("agencyPlanner.regenerateProposals") : t("agencyPlanner.generateProposals")}
            </button>
            <button
              onClick={() => setRevising(true)}
              disabled={sending || generatingProposals}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium transition hover:border-brand/50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <PenLine className="h-4 w-4" />
              {t("agencyPlanner.askForChanges")}
            </button>
          </div>

          {proposalTiers && (
            <div className="space-y-3">
              <p className="text-xs text-muted">{t("agencyPlanner.proposalTiersReady")}</p>
              <ul className="space-y-3">
                {proposalTiers.map((tier, i) => (
                  <ProposalTierCard
                    key={i}
                    proposal={tier}
                    destination={interrupt.trip_request.destination || ""}
                    expanded={expandedTier === i}
                    onToggleExpand={() => setExpandedTier(expandedTier === i ? null : i)}
                    savedShareToken={savedTierShareTokens?.[i]}
                    actions={
                      savedTierShareTokens?.[i] ? (
                        <span className="text-xs font-medium text-success">{t("agencyPlanner.savedAsTripPlan")}</span>
                      ) : (
                        <Button
                          size="sm"
                          icon={Bookmark}
                          loading={savingTierIndex === i}
                          disabled={savingTierIndex !== null}
                          onClick={() => onSaveProposalTier?.(tier, i)}
                        >
                          {t("agencyPlanner.saveAsTripPlan")}
                        </Button>
                      )
                    }
                  />
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {revising && (
        <form onSubmit={submitRevision} className="flex flex-col gap-2 sm:flex-row">
          <input
            autoFocus
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder={t("approval.revisePlaceholder")}
            className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={sending || !feedback.trim()}
              className="flex-1 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
            >
              {t("chat.send")}
            </button>
            <button
              type="button"
              onClick={() => setRevising(false)}
              className="rounded-lg border border-border px-3 py-2 text-sm text-muted transition hover:text-foreground"
            >
              {t("common.cancel")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
