"use client";

import { useTenant } from "@/components/portal/TenantProvider";
import { useState } from "react";
import { Download, User } from "lucide-react";
import PlannerMark from "@/components/chat/PlannerMark";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage, RecommendationContext } from "@/lib/chatApi";
import { submitLead } from "@/lib/chatApi";
import { publicApi } from "@/lib/b2bApi";
import ItineraryView, { type EditDayHandler } from "@/components/chat/ItineraryView";
import LeadCaptureModal from "@/components/chat/LeadCaptureModal";
import RecommendationsPanel from "@/components/chat/RecommendationsPanel";
import { SelectedFlightCard, SelectedHotelCard } from "@/components/ResultCards";
import { getStoredLeadInfo, hasCompleteLeadInfo, setStoredLeadInfo, type LeadInfo } from "@/lib/leadInfo";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

// The backend only ever includes `data` on the assistant message that
// carries the finalized (approved) itinerary — blocked/interrupted replies
// never set it (see app/agents/runner.py). That's a reliable signal to
// render the professional day-by-day template instead of a plain bubble.
function isFinalItinerary(message: ChatMessage): boolean {
  return message.role === "assistant" && !message.metadata?.interrupt && message.metadata?.data !== undefined;
}

export default function MessageBubble({
  message,
  onEditDay,
  onDownloaded,
  onPlanRecommendation,
}: {
  message: ChatMessage;
  /** Lets the traveler request a change to a specific day of an
   * already-finalized itinerary — forwarded to ItineraryView, only used
   * on the final-itinerary render path below. */
  onEditDay?: EditDayHandler;
  /** Fired once a PDF download actually completes for this message, so
   * the caller can fetch and show "you might also like" recommendations. */
  onDownloaded?: (trip: RecommendationContext) => void;
  /** "Plan this trip" on a recommendation card. */
  onPlanRecommendation?: (place: string) => void;
}) {
  const { t } = useLanguage();
  const fmtPrice = useFormatPrice();
  const { agency } = useTenant();
  const isUser = message.role === "user";
  const [showLeadCapture, setShowLeadCapture] = useState(false);

  if (message.metadata?.recommendations || message.metadata?.recommendedHotels) {
    return (
      <RecommendationsPanel
        recommendations={message.metadata.recommendations ?? []}
        hotels={message.metadata.recommendedHotels}
        onPlan={(place) => onPlanRecommendation?.(place)}
      />
    );
  }

  // An "approval" interrupt's full itinerary text is already rendered as
  // the rich ItineraryView card by ApprovalCard (see ChatWindow.tsx) —
  // this message only exists in history for its `content`/`metadata`, so
  // showing it again here as a second, plain-markdown wall of text would
  // just duplicate the same day-by-day plan the card already shows.
  if (message.metadata?.interrupt?.type === "approval") {
    return null;
  }

  if (message.metadata?.selectedFlight || message.metadata?.selectedHotel) {
    return (
      <div className="flex flex-row-reverse gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground">
          <User className="h-4 w-4" />
        </div>
        <div className="min-w-0 max-w-[85%] sm:max-w-[75%]">
          <p className="mb-1.5 text-right text-xs font-medium text-muted">{t("chat.youSelected")}</p>
          {message.metadata.selectedFlight && <SelectedFlightCard flight={message.metadata.selectedFlight} />}
          {message.metadata.selectedHotel && <SelectedHotelCard hotel={message.metadata.selectedHotel} />}
        </div>
      </div>
    );
  }

  if (isFinalItinerary(message)) {
    const destination = message.metadata?.trip_request?.destination;

    const handleLeadSubmit = async (lead: LeadInfo) => {
      setStoredLeadInfo(lead);
      setShowLeadCapture(false);
      // Lazy-imported — jsPDF is sizeable and only ever needed the moment
      // someone actually downloads a plan, not on every chat page load.
      const { downloadTripPdf } = await import("@/lib/pdf");
      const pdfBlob = downloadTripPdf({
        tripRequest: message.metadata?.trip_request,
        data: message.metadata?.data,
        itinerary: message.content,
        travelerName: lead.name,
        formatPrice: fmtPrice,
        brand: { name: agency?.name, contact: [agency?.contact_email, agency?.contact_phone, agency?.website].filter((x): x is string => Boolean(x)) },
      });
      const tripSearchId = message.metadata?.trip_search_id;
      let pdfUrl: string | undefined;
      if (tripSearchId != null) {
        // Awaited (not fire-and-forget): links the same PDF in file
        // storage to this trip so it can be reopened later, and the
        // resulting URL lets submitLead email the traveler a backup copy.
        try {
          const result = await publicApi.uploadItineraryPdf(tripSearchId, pdfBlob);
          pdfUrl = result.url;
        } catch {
          // Non-critical: the PDF already downloaded locally either way.
        }
      }
      try {
        await submitLead({ ...lead, trip_search_id: tripSearchId, pdf_url: pdfUrl });
      } catch {
        // Non-critical: the PDF already downloaded either way.
      }
      if (destination) {
        onDownloaded?.({
          destination,
          start_date: message.metadata?.trip_request?.start_date,
          end_date: message.metadata?.trip_request?.end_date,
          adults: message.metadata?.trip_request?.adults,
        });
      }
    };

    return (
      <div className="flex gap-3">
        <PlannerMark className="mt-0.5 h-7 w-7 shrink-0" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <ItineraryView
            markdown={message.content}
            tripRequest={message.metadata?.trip_request}
            onEditDay={onEditDay}
          />
          <button
            onClick={() => {
              // Already have complete details from earlier in this browser
              // (any prior download/enquiry) — reuse them silently instead
              // of asking again. See lib/leadInfo.ts.
              const stored = getStoredLeadInfo();
              if (hasCompleteLeadInfo(stored)) void handleLeadSubmit(stored);
              else setShowLeadCapture(true);
            }}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-muted transition hover:border-brand/50 hover:text-brand"
          >
            <Download className="h-3.5 w-3.5" />
            {t("approval.downloadPdf")}
          </button>
          {showLeadCapture && (
            <LeadCaptureModal
              initial={getStoredLeadInfo()}
              onCancel={() => setShowLeadCapture(false)}
              onSubmit={handleLeadSubmit}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : ""}`}>
      {isUser ? (
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground">
          <User className="h-4 w-4" />
        </div>
      ) : (
        <PlannerMark className="mt-0.5 h-8 w-8 shrink-0" />
      )}
      <div
        className={`max-w-[85%] rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed shadow-sm sm:max-w-[75%] ${
          isUser
            ? "bg-brand text-brand-foreground"
            : "border border-border bg-surface text-foreground"
        }`}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap">{message.content}</p>
        ) : (
          <div className="prose prose-sm max-w-none prose-p:my-2 prose-headings:my-2 prose-ul:my-2 prose-li:my-0.5 [&_*]:text-inherit">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        )}
      </div>
    </div>
  );
}
