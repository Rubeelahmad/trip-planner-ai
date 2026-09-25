"use client";

import { useState } from "react";
import { AlertTriangle, Download, Loader2, PenLine } from "lucide-react";
import { submitLead, type ApprovalInterrupt } from "@/lib/chatApi";
import { publicApi } from "@/lib/b2bApi";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import {
  FlightsSection,
  HotelsSection,
  SelectedFlightCard,
  SelectedHotelCard,
  WeatherSection,
} from "@/components/ResultCards";
import { FlightOptionsGrid } from "@/components/chat/FlightSelectionCard";
import { HotelOptionsGrid } from "@/components/chat/HotelSelectionCard";
import ItineraryView from "@/components/chat/ItineraryView";
import LeadCaptureModal from "@/components/chat/LeadCaptureModal";
import { downloadTripPdf } from "@/lib/pdf";
import { getStoredLeadInfo, setStoredLeadInfo, type LeadInfo } from "@/lib/leadInfo";

export type ApprovalDecision =
  | { decision: "approve" }
  | { decision: "revise"; feedback: string }
  | { decision: "reselect"; domain: "flight" | "hotel"; index: number };

export default function ApprovalCard({
  interrupt,
  onDecision,
  onDownloaded,
  sending,
}: {
  interrupt: ApprovalInterrupt;
  onDecision: (decision: ApprovalDecision) => void;
  /** Fired once a PDF download actually completes, so the caller can show
   * "you might also like" recommendations. */
  onDownloaded?: (destination: string) => void;
  sending: boolean;
}) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [showLeadCapture, setShowLeadCapture] = useState(false);
  const [editingDomain, setEditingDomain] = useState<"flight" | "hotel" | null>(null);
  const { data } = interrupt;

  function submitRevision(e: React.FormEvent) {
    e.preventDefault();
    if (!feedback.trim() || sending) return;
    onDecision({ decision: "revise", feedback: feedback.trim() });
    setFeedback("");
    setRevising(false);
  }

  function runDownload(lead: LeadInfo) {
    setDownloading(true);
    try {
      const pdfBlob = downloadTripPdf({
        tripRequest: interrupt.trip_request,
        data,
        itinerary: interrupt.itinerary,
        travelerName: lead.name,
      });
      if (interrupt.trip_search_id != null) {
        // Best-effort, fire-and-forget: uploads the same PDF to file
        // storage so it can be reopened later (e.g. from the agency's
        // leads CRM) without regenerating it — never blocks or fails the
        // download the traveler is actually waiting on.
        void publicApi
          .uploadItineraryPdf(interrupt.trip_search_id, pdfBlob)
          .catch(() => undefined);
      }
    } finally {
      setDownloading(false);
    }
    onDecision({ decision: "approve" });
  }

  function handleDownloadClick() {
    setShowLeadCapture(true);
  }

  async function handleLeadSubmit(lead: LeadInfo) {
    setStoredLeadInfo(lead);
    setShowLeadCapture(false);
    runDownload(lead);
    try {
      await submitLead({ ...lead, trip_search_id: interrupt.trip_search_id });
    } catch {
      // Non-critical: the PDF already downloaded and the trip is approved
      // either way — a lead-persistence hiccup shouldn't look like a
      // failure to the user.
    }
    if (interrupt.trip_request.destination) {
      onDownloaded?.(interrupt.trip_request.destination);
    }
  }

  function handleEditDay(dayNumber: number, title: string, instruction: string) {
    onDecision({ decision: "revise", feedback: `For Day ${dayNumber} (${title}): ${instruction}` });
  }

  function handleReselectFlight(option: FlightOfferOption) {
    setEditingDomain(null);
    onDecision({ decision: "reselect", domain: "flight", index: parseInt(option.option_id, 10) });
  }

  function handleReselectHotel(option: HotelOfferOption) {
    setEditingDomain(null);
    onDecision({ decision: "reselect", domain: "hotel", index: parseInt(option.option_id, 10) });
  }

  return (
    <div className="ml-11 space-y-3 rounded-2xl border border-brand/30 bg-brand/5 p-4">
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
              <p className="text-xs font-medium text-muted">Pick a different flight:</p>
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
              <p className="text-xs font-medium text-muted">Pick a different hotel:</p>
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

      <p className="text-sm font-medium">Does this itinerary look good?</p>

      {!revising ? (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleDownloadClick}
            disabled={sending || downloading}
            className="flex items-center gap-1.5 rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sending || downloading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            Download PDF
          </button>
          <button
            onClick={() => setRevising(true)}
            disabled={sending}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium transition hover:border-brand/50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <PenLine className="h-4 w-4" />
            Change / Edit
          </button>
        </div>
      ) : (
        <form onSubmit={submitRevision} className="flex flex-col gap-2 sm:flex-row">
          <input
            autoFocus
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="e.g. make it cheaper, add more museums, extend by 2 days…"
            className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={sending || !feedback.trim()}
              className="flex-1 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
            >
              Send
            </button>
            <button
              type="button"
              onClick={() => setRevising(false)}
              className="rounded-lg border border-border px-3 py-2 text-sm text-muted transition hover:text-foreground"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {showLeadCapture && (
        <LeadCaptureModal
          initial={getStoredLeadInfo()}
          onCancel={() => setShowLeadCapture(false)}
          onSubmit={handleLeadSubmit}
        />
      )}
    </div>
  );
}
