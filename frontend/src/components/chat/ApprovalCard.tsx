"use client";

import { useState } from "react";
import { AlertTriangle, Calendar, CircleCheck, Download, Hotel, Loader2, Mail, MessageCircle, PenLine, Plane, ScrollText, Sparkles, UserRoundCheck } from "lucide-react";
import { submitLead, type ApprovalInterrupt, type RecommendationContext } from "@/lib/chatApi";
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
import VoiceMicButton from "@/components/chat/VoiceMicButton";
import { useTenant } from "@/components/portal/TenantProvider";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import TripCostSummary from "@/components/chat/TripCostSummary";
import { getStoredLeadInfo, hasCompleteLeadInfo, setStoredLeadInfo, type LeadInfo } from "@/lib/leadInfo";

export type ApprovalDecision =
  | { decision: "approve" }
  | { decision: "revise"; feedback: string }
  | { decision: "reselect"; domain: "flight" | "hotel"; index: number };

/** Shown instead of the read-only "found" list when the traveller skipped a flight or hotel but options were fetched: it says so and
 * lets them add one now (the options open as a selectable list, the same one used to change a pick). */
function SkippedStepCard({ icon: Icon, title, body, cta, onAdd, disabled }: {
  icon: typeof Plane;
  title: string;
  body: string;
  cta: string;
  onAdd: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed border-border bg-surface p-3.5">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/10 text-brand"><Icon className="h-4 w-4" aria-hidden /></span>
      <p className="text-sm font-semibold">{title}</p>
      <p className="text-xs text-muted">{body}</p>
      <button
        type="button"
        onClick={onAdd}
        disabled={disabled}
        className="mt-1 rounded-lg bg-brand px-3.5 py-2 text-xs font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
      >
        {cta}
      </button>
    </div>
  );
}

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
  onDownloaded?: (trip: RecommendationContext) => void;
  sending: boolean;
}) {
  const { t } = useLanguage();
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [editingDomain, setEditingDomain] = useState<"flight" | "hotel" | null>(null);
  // Expanded by default: the traveler sees the full day-by-day itinerary
  // immediately, with "Hide itinerary" collapsing it back to just the
  // short "ready" summary and three options (view, book, or talk to a
  // person) if they want a more compact view.
  const [showItinerary, setShowItinerary] = useState(true);
  // Which flow the lead-capture modal is currently serving — "book" downloads
  // the PDF and links it to this search; "enquire" just hands the agency
  // the traveler's contact details (no PDF), for whoever would rather have
  // a human follow up than self-serve a download. Both bill the same
  // credit_cost_plan_download (same /api/leads endpoint either way) — the
  // agency gets a lead out of this regardless of which one the traveler picks.
  const [captureMode, setCaptureMode] = useState<"book" | "enquire" | "email" | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [emailedTo, setEmailedTo] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [enquirySent, setEnquirySent] = useState(false);
  const [enquireError, setEnquireError] = useState(false);
  const { data } = interrupt;
  const { agency } = useTenant();
  const fmtPrice = useFormatPrice();

  const destination = interrupt.trip_request.destination;
  // Whose plan it is: the agency's name and contact details on an agency site, Plan To Travel on the main site.
  const pdfBrand = { name: agency?.name, contact: [agency?.contact_email, agency?.contact_phone, agency?.website].filter((x): x is string => Boolean(x)) };

  // This trip was scoped to just one domain from how it was first asked
  // for (see extractor.py's wants_flights/wants_hotels) — offer to widen
  // it to a full trip instead of silently leaving the other domain out.
  const missingDomain: "flight" | "hotel" | null =
    interrupt.trip_request.wants_flights === false && interrupt.trip_request.wants_hotels !== false
      ? "flight"
      : interrupt.trip_request.wants_hotels === false && interrupt.trip_request.wants_flights !== false
      ? "hotel"
      : null;

  function handleAddMissingDomain() {
    if (!missingDomain || sending) return;
    const feedback =
      missingDomain === "flight"
        ? "Yes, please also find flight options for this trip."
        : "Yes, please also find hotel options for this trip.";
    onDecision({ decision: "revise", feedback });
  }

  function submitRevision(e: React.FormEvent) {
    e.preventDefault();
    if (!feedback.trim() || sending) return;
    onDecision({ decision: "revise", feedback: feedback.trim() });
    setFeedback("");
    setRevising(false);
  }

  async function runDownload(lead: LeadInfo): Promise<string | undefined> {
    setDownloading(true);
    let pdfUrl: string | undefined;
    try {
      // jsPDF (and this whole builder) is sizeable and only ever needed the
      // moment someone actually downloads a plan — lazy-imported so it
      // doesn't ship in the initial chat bundle every traveler loads.
      const { downloadTripPdf } = await import("@/lib/pdf");
      const pdfBlob = downloadTripPdf({
        tripRequest: interrupt.trip_request,
        data,
        itinerary: interrupt.itinerary,
        travelerName: lead.name,
        formatPrice: fmtPrice,
        brand: pdfBrand,
      });
      if (interrupt.trip_search_id != null) {
        // Awaited (not fire-and-forget): uploads the same PDF to file
        // storage so it can be reopened later (e.g. from the agency's
        // leads CRM), and the resulting URL is passed into submitLead so
        // the traveler also gets a backup "here's your itinerary" email —
        // a small, fast upload, worth the brief wait for guaranteed
        // delivery rather than racing it against the lead submission.
        try {
          const result = await publicApi.uploadItineraryPdf(interrupt.trip_search_id, pdfBlob);
          pdfUrl = result.url;
        } catch {
          // Non-critical: the PDF already downloaded locally either way —
          // the traveler just won't get the backup email this time.
        }
      }
    } finally {
      setDownloading(false);
    }
    onDecision({ decision: "approve" });
    return pdfUrl;
  }

  // Once we already have a complete, valid name/email/phone from earlier
  // in this browser (any prior download/enquiry, on any trip), every
  // later action reuses it silently instead of asking again — the modal
  // only ever appears the first time. See lib/leadInfo.ts.
  function handleDownloadClick() {
    const stored = getStoredLeadInfo();
    if (hasCompleteLeadInfo(stored)) {
      void handleLeadSubmit(stored, "book");
      return;
    }
    setCaptureMode("book");
  }

  function handleEnquireClick() {
    setEnquirySent(false);
    setEnquireError(false);
    const stored = getStoredLeadInfo();
    if (hasCompleteLeadInfo(stored)) {
      void handleLeadSubmit(stored, "enquire");
      return;
    }
    setCaptureMode("enquire");
  }

  function handleTalkToAgent() {
    if (agency?.whatsapp_number) {
      const trip = interrupt.trip_request;
      const dates = trip.start_date && trip.end_date ? ` (${trip.start_date} to ${trip.end_date})` : "";
      const text = `Hi! I'd like to talk about my trip to ${trip.destination || "my destination"}${dates}.`;
      window.open(`https://wa.me/${agency.whatsapp_number}?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
      return;
    }
    // No WhatsApp connected for this agency — fall back to the same
    // contact-details capture used for "Enquire" instead of a dead end.
    handleEnquireClick();
  }

  function handleEmailClick() {
    setEmailError(null);
    const stored = getStoredLeadInfo();
    if (hasCompleteLeadInfo(stored)) {
      void runEmailPlan(stored);
      return;
    }
    setCaptureMode("email");
  }

  /** Builds the PDF in the browser, has the server e-mail it as an attachment, and says so only when it really went out. The plan is not
   * approved or closed: the traveller can keep changing it afterwards. */
  async function runEmailPlan(lead: LeadInfo) {
    if (interrupt.trip_search_id == null) {
      setEmailError(t("approval.emailPlanError"));
      return;
    }
    setEmailing(true);
    setEmailedTo(null);
    setEmailError(null);
    try {
      const { tripPdfBlob } = await import("@/lib/pdf");
      const pdf = tripPdfBlob({ tripRequest: interrupt.trip_request, data, itinerary: interrupt.itinerary, travelerName: lead.name, formatPrice: fmtPrice, brand: pdfBrand });
      const result = await publicApi.emailPlan(interrupt.trip_search_id, pdf, { email: lead.email, name: lead.name });
      setEmailedTo(result.email);
      // The traveller gave their details, so the agency gets the lead (no second email: no PDF link is passed).
      try {
        await submitLead({ ...lead, trip_search_id: interrupt.trip_search_id });
      } catch {
        // Non-critical: the plan was emailed either way.
      }
    } catch (e) {
      setEmailError(e instanceof Error && e.message ? e.message : t("approval.emailPlanError"));
    } finally {
      setEmailing(false);
    }
  }

  async function handleLeadSubmit(lead: LeadInfo, mode: "book" | "enquire" | "email" | null = captureMode) {
    setStoredLeadInfo(lead);
    setCaptureMode(null);

    if (mode === "email") {
      await runEmailPlan(lead);
      return;
    }

    if (mode === "book") {
      const pdfUrl = await runDownload(lead);
      try {
        await submitLead({ ...lead, trip_search_id: interrupt.trip_search_id, pdf_url: pdfUrl });
      } catch {
        // Non-critical: the PDF already downloaded and the trip is approved
        // either way — a lead-persistence hiccup shouldn't look like a
        // failure to the user.
      }
      if (interrupt.trip_request.destination) {
        onDownloaded?.({
          destination: interrupt.trip_request.destination,
          start_date: interrupt.trip_request.start_date,
          end_date: interrupt.trip_request.end_date,
          adults: interrupt.trip_request.adults,
        });
      }
      return;
    }

    // "enquire" — just hands the agency the traveler's contact details, no
    // PDF and no implicit approval of the itinerary (they may still want
    // to change something once a human gets back to them).
    try {
      await submitLead({ ...lead, trip_search_id: interrupt.trip_search_id });
      setEnquirySent(true);
    } catch {
      setEnquireError(true);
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

      <div className="space-y-1.5 rounded-xl bg-brand/10 p-3.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-brand">
          <Sparkles className="h-4 w-4" />
          {destination
            ? `${t("approval.yourTripToPrefix")} ${destination} ${t("approval.isReadySuffix")}`
            : t("approval.readyNoDestination")}
        </p>
        {(interrupt.trip_request.start_date || interrupt.trip_request.duration_days) && (
          <p className="flex items-center gap-1.5 text-xs text-muted">
            <Calendar className="h-3.5 w-3.5" />
            {interrupt.trip_request.start_date && interrupt.trip_request.end_date
              ? `${interrupt.trip_request.start_date} ${t("approval.dateRangeTo")} ${interrupt.trip_request.end_date}`
              : `${interrupt.trip_request.duration_days} ${
                  interrupt.trip_request.duration_days === 1 ? t("approval.daySingular") : t("approval.dayPlural")
                }`}
          </p>
        )}

        <TripCostSummary
          flight={data?.selected_flight}
          hotel={data?.selected_hotel}
          wantsFlights={interrupt.trip_request.wants_flights}
          wantsHotels={interrupt.trip_request.wants_hotels}
        />

        {missingDomain && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-brand/30 bg-surface px-3 py-2 text-xs">
            <span>
              {t("approval.missingDomainPrefix")} {missingDomain === "flight" ? t("approval.hotelsWord") : t("approval.flightsWord")}{" "}
              {t("approval.missingDomainSuffix")} {missingDomain === "flight" ? t("approval.aFlightWord") : t("approval.aHotelWord")}?
            </span>
            <button
              onClick={handleAddMissingDomain}
              disabled={sending}
              className="ml-auto flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1 text-xs font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {missingDomain === "flight" ? <Plane className="h-3.5 w-3.5" /> : <Hotel className="h-3.5 w-3.5" />}
              {t("approval.yesAddIt")}
            </button>
          </div>
        )}

        <div className="mt-2 flex flex-wrap gap-2">
          <button
            onClick={() => setShowItinerary((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-1.5 text-xs font-semibold transition hover:border-brand/50"
          >
            <ScrollText className="h-3.5 w-3.5" />
            {showItinerary ? t("approval.hideItinerary") : t("approval.viewFullItinerary")}
          </button>
          <button
            onClick={handleDownloadClick}
            disabled={sending || downloading}
            className="flex items-center gap-1.5 rounded-lg bg-success px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sending || downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {t("approval.bookNow")}
          </button>
          <button
            onClick={handleTalkToAgent}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-1.5 text-xs font-semibold transition hover:border-brand/50"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            {agency?.whatsapp_number ? t("approval.chatOnWhatsapp") : t("approval.talkToAgent")}
          </button>
        </div>

        {enquirySent && (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-success">
            <UserRoundCheck className="h-3.5 w-3.5" />
            {t("approval.thanksPrefix")} {agency?.name || t("approval.theTeam")} {t("approval.hasYourDetails")}
          </p>
        )}
        {enquireError && (
          <p className="mt-2 text-xs font-medium text-danger">
            {t("approval.enquireErrorMsg")}
          </p>
        )}
      </div>

      {showItinerary && (
        <ItineraryView
          markdown={interrupt.itinerary}
          tripRequest={interrupt.trip_request}
          onEditDay={sending ? undefined : handleEditDay}
          extraInfoCard={data?.weather ? <WeatherSection result={data.weather} /> : undefined}
        />
      )}

      {showItinerary && (data?.flights || data?.hotels) && (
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
              ) : (data?.all_flight_options?.length ?? 0) > 0 ? (
                <SkippedStepCard
                  icon={Plane}
                  title={t("approval.noFlightTitle")}
                  body={t("approval.noFlightBody")}
                  cta={t("approval.addFlight")}
                  onAdd={() => setEditingDomain((d) => (d === "flight" ? null : "flight"))}
                  disabled={sending}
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
              ) : (data?.all_hotel_options?.length ?? 0) > 0 ? (
                <SkippedStepCard
                  icon={Hotel}
                  title={t("approval.noHotelTitle")}
                  body={t("approval.noHotelBody")}
                  cta={t("approval.addHotel")}
                  onAdd={() => setEditingDomain((d) => (d === "hotel" ? null : "hotel"))}
                  disabled={sending}
                />
              ) : (
                data?.hotels && <HotelsSection result={data.hotels} />
              )}
            </div>
          )}

          {editingDomain === "flight" && data?.all_flight_options && (
            <div className="space-y-2 rounded-2xl border border-dashed border-brand/30 bg-brand/5 p-3.5">
              <p className="text-xs font-medium text-muted">{data.selected_flight ? t("approval.pickDifferentFlight") : t("approval.pickAFlight")}</p>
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
              <p className="text-xs font-medium text-muted">{data.selected_hotel ? t("approval.pickDifferentHotel") : t("approval.pickAHotel")}</p>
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

      {showItinerary && <p className="text-sm font-medium">{t("approval.looksGoodQuestion")}</p>}

      {showItinerary && !revising && (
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
            {t("approval.downloadPdf")}
          </button>
          <button
            onClick={handleEmailClick}
            disabled={sending || downloading || emailing}
            className="flex items-center gap-1.5 rounded-lg border border-brand/40 bg-brand/5 px-4 py-2 text-sm font-semibold text-brand transition hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {emailing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
            {t("approval.emailPlan")}
          </button>
          <button
            onClick={() => setRevising(true)}
            disabled={sending}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium transition hover:border-brand/50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <PenLine className="h-4 w-4" />
            {t("approval.changeEdit")}
          </button>
        </div>
      )}
      {showItinerary && emailedTo && (
        <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-success">
          <CircleCheck className="h-3.5 w-3.5" aria-hidden />
          {t("approval.emailPlanSent")} {emailedTo}
        </p>
      )}
      {showItinerary && emailError && (
        <p role="alert" className="text-xs font-medium text-danger">{emailError}</p>
      )}
      {showItinerary && revising && (
        <form onSubmit={submitRevision} className="flex flex-col gap-2 sm:flex-row">
          <input
            autoFocus
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder={t("approval.revisePlaceholder")}
            className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
          <div className="flex items-center gap-2">
            <VoiceMicButton value={feedback} onText={setFeedback} disabled={sending} />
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

      {captureMode && (
        <LeadCaptureModal
          initial={getStoredLeadInfo()}
          onCancel={() => setCaptureMode(null)}
          onSubmit={handleLeadSubmit}
          title={captureMode === "book" ? t("leadCapture.title") : captureMode === "email" ? t("leadCapture.emailTitle") : t("leadCapture.agentTitle")}
          description={captureMode === "book" ? t("leadCapture.description") : captureMode === "email" ? t("leadCapture.emailDescription") : t("leadCapture.agentDescription")}
          submitLabel={captureMode === "book" ? t("leadCapture.submit") : captureMode === "email" ? t("leadCapture.emailSubmit") : t("leadCapture.agentSubmit")}
        />
      )}
    </div>
  );
}
