"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Sparkles } from "lucide-react";
import {
  getMessages,
  getRecommendations,
  streamTurn,
  type ChatMessage,
  type InterruptPayload,
  type RecommendationContext,
  type TripData,
  type TurnResult,
} from "@/lib/chatApi";
import { ApiError, type FlightOfferOption, type HotelOfferOption } from "@/lib/api";
import MessageBubble from "@/components/chat/MessageBubble";
import AgentTraceStrip from "@/components/chat/AgentTraceStrip";
import ClarifyPrompt from "@/components/chat/ClarifyPrompt";
import ApprovalCard, { type ApprovalDecision } from "@/components/chat/ApprovalCard";
import FlightSelectionCard from "@/components/chat/FlightSelectionCard";
import HotelSelectionCard from "@/components/chat/HotelSelectionCard";
import ChatInput from "@/components/chat/ChatInput";
import {
  FlightsSection,
  HotelsSection,
  SelectedFlightCard,
  SelectedHotelCard,
  WeatherSection,
} from "@/components/ResultCards";
import { DestinationSummary } from "@/components/ItineraryPanel";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

let tempIdCounter = -1;

function makeMessage(
  threadId: string,
  role: "user" | "assistant",
  content: string,
  metadata: ChatMessage["metadata"] = {}
): ChatMessage {
  return {
    id: tempIdCounter--,
    thread_id: threadId,
    role,
    content,
    metadata,
    created_at: new Date().toISOString(),
  };
}

// How long a chat can sit untouched before it's considered "abandoned" —
// the traveler may well have changed their mind and be coming back to
// plan something else, so rather than silently resuming this exact
// context whenever they next type, the window wraps up with a
// recommendations send-off and hands control back to the caller to start
// a fresh thread (see page.tsx's onIdleTimeout -> handleNewTrip).
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;

export default function ChatWindow({
  threadId,
  onTurnComplete,
  onIdleTimeout,
  initialDraft,
}: {
  threadId: string | null;
  onTurnComplete?: () => void;
  /** Fired after 5 minutes of no activity on a thread that's actually
   * been used — the caller should start a new thread so the traveler
   * returns to a clean slate rather than silently resuming stale context. */
  onIdleTimeout?: () => void;
  /** Pre-fills the message box (not sent) — see the `?q=` hand-off in app/page.tsx. */
  initialDraft?: string;
}) {
  const { t, locale } = useLanguage();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [liveSteps, setLiveSteps] = useState<string[]>([]);
  const [pendingInterrupt, setPendingInterrupt] = useState<InterruptPayload | null>(null);
  const [latestData, setLatestData] = useState<TripData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const approvalAnchorRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Cancel any in-flight stream when this ChatWindow instance goes away
  // (it's remounted per-thread via `key` in page.tsx) so an abandoned
  // turn stops consuming backend/LLM work once nobody can see the result.
  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!threadId) {
        if (!cancelled) {
          setMessages([]);
          setPendingInterrupt(null);
          setLatestData(null);
        }
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const msgs = await getMessages(threadId);
        if (cancelled) return;
        setMessages(msgs);
        const last = msgs[msgs.length - 1];
        setPendingInterrupt(
          last?.role === "assistant" && last.metadata?.interrupt ? last.metadata.interrupt : null
        );
        const lastWithData = [...msgs].reverse().find((m) => m.metadata?.data);
        setLatestData(lastWithData?.metadata?.data ?? null);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : "Failed to load conversation.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  useEffect(() => {
    // The itinerary approval card is expanded (shows the full day-by-day
    // plan) right away, which can be taller than the whole chat window —
    // scrolling straight to the bottom would jump the traveler past its
    // "ready" header into the middle of the plan. Scroll that header into
    // view instead and let them scroll down themselves from there.
    if (pendingInterrupt?.type === "approval" && approvalAnchorRef.current) {
      approvalAnchorRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, liveSteps, pendingInterrupt]);

  function applyFinal(threadId: string, final: TurnResult | null) {
    if (!final) return;
    if (final.status === "interrupted" && final.interrupt) {
      const interrupt = final.interrupt;
      const content = interrupt.type === "approval" ? interrupt.itinerary : interrupt.question;
      setMessages((prev) => [
        ...prev,
        makeMessage(threadId, "assistant", content, { interrupt }),
      ]);
      setPendingInterrupt(interrupt);
      if (interrupt.type === "approval") setLatestData(interrupt.data ?? null);
    } else {
      setMessages((prev) => [
        ...prev,
        makeMessage(threadId, "assistant", final.reply ?? "", {
          data: final.data ?? undefined,
          trip_request: final.trip_request ?? undefined,
          trip_search_id: final.trip_search_id ?? undefined,
        }),
      ]);
      setPendingInterrupt(null);
      if (final.data) setLatestData(final.data);
    }
    onTurnComplete?.();
  }

  async function runTurn(body: { message?: string; resume?: Record<string, unknown> }) {
    if (!threadId || sending) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSending(true);
    setLiveSteps([]);
    setError(null);
    try {
      let final: TurnResult | null = null;
      for await (const event of streamTurn(threadId, { ...body, language: locale }, controller.signal)) {
        if (event.type === "step") {
          setLiveSteps((prev) => (prev[prev.length - 1] === event.node ? prev : [...prev, event.node]));
        } else {
          final = event;
        }
      }
      applyFinal(threadId, final);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setSending(false);
      setLiveSteps([]);
    }
  }

  function handleSend(text: string) {
    if (!threadId) return;
    setMessages((prev) => [...prev, makeMessage(threadId, "user", text)]);
    void runTurn({ message: text });
  }

  function handleClarifyAnswer(answer: string) {
    if (!threadId) return;
    setMessages((prev) => [...prev, makeMessage(threadId, "user", answer)]);
    setPendingInterrupt(null);
    void runTurn({ resume: { answer } });
  }

  function handleApprovalDecision(decision: ApprovalDecision) {
    if (!threadId) return;
    const label =
      decision.decision === "approve"
        ? "Downloaded the itinerary as a PDF ✅"
        : decision.decision === "reselect"
        ? `Selected a different ${decision.domain}`
        : `Please revise: ${decision.feedback}`;
    setMessages((prev) => [...prev, makeMessage(threadId, "user", label)]);
    setPendingInterrupt(null);
    void runTurn({ resume: decision });
  }

  function handleFlightSelect(option: FlightOfferOption) {
    if (!threadId) return;
    const label = `${option.currency} ${option.price}${
      option.labels.length ? ` (${option.labels.join(", ")})` : ""
    }`;
    setMessages((prev) => [
      ...prev,
      makeMessage(threadId, "user", `Selected flight: ${label}`, { selectedFlight: option }),
    ]);
    setPendingInterrupt(null);
    void runTurn({ resume: { option_id: option.option_id, label } });
  }

  function handleHotelSelect(option: HotelOfferOption) {
    if (!threadId) return;
    const label = `${option.name}${option.labels.length ? ` (${option.labels.join(", ")})` : ""}`;
    setMessages((prev) => [
      ...prev,
      makeMessage(threadId, "user", `Selected hotel: ${label}`, { selectedHotel: option }),
    ]);
    setPendingInterrupt(null);
    void runTurn({ resume: { option_id: option.option_id, label } });
  }

  function handleEditDay(dayNumber: number, title: string, instruction: string) {
    handleSend(`Please revise the itinerary: For Day ${dayNumber} (${title}), ${instruction}`);
  }

  async function handleDownloaded(trip: RecommendationContext) {
    if (!threadId || !trip.destination) return;
    try {
      const { recommendations, hotels } = await getRecommendations(trip);
      if (recommendations.length === 0 && !hotels?.hotels?.length && !hotels?.mock?.hotels?.length) return;
      setMessages((prev) => [
        ...prev,
        makeMessage(threadId, "assistant", "", { recommendations, recommendedHotels: hotels }),
      ]);
    } catch {
      // Recommendations are a nice-to-have surfaced after the main task is
      // already done — a failure here should never look like an error to
      // the user, just silently show nothing.
    }
  }

  function handlePlanRecommendation(place: string) {
    handleSend(`Plan a trip to ${place}`);
  }

  async function handleIdleTimeout() {
    if (!threadId) return;
    // The most recent message that actually named a destination — from
    // either a finished itinerary or one still mid-flow (e.g. they left
    // right after picking a hotel, before approving).
    const lastTrip = [...messages].reverse().find((m) => m.metadata?.trip_request?.destination)?.metadata
      ?.trip_request;
    if (lastTrip?.destination) {
      try {
        const { recommendations, hotels } = await getRecommendations({
          destination: lastTrip.destination,
          start_date: lastTrip.start_date,
          end_date: lastTrip.end_date,
          adults: lastTrip.adults,
        });
        if (recommendations.length > 0 || hotels?.hotels?.length || hotels?.mock?.hotels?.length) {
          setMessages((prev) => [
            ...prev,
            makeMessage(threadId, "assistant", "", { recommendations, recommendedHotels: hotels }),
          ]);
        }
      } catch {
        // Best-effort wind-down — a failed lookup shouldn't block starting a fresh thread.
      }
    }
    onIdleTimeout?.();
  }

  // Resets on every message (user send or AI reply) — 5 minutes of
  // silence after that wraps up the session. Skipped entirely for an
  // empty/never-used thread (nothing to wind down) and while a turn is
  // still in flight (that's activity, not idleness).
  useEffect(() => {
    if (!threadId || messages.length === 0 || sending) return;
    const timer = setTimeout(() => {
      void handleIdleTimeout();
    }, IDLE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [threadId, messages, sending]);

  if (!threadId) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="max-w-sm text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand/10 text-brand">
            <Sparkles className="h-6 w-6" />
          </div>
          <p className="text-sm text-muted">Starting a new trip…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-6 sm:px-8">
        {loading && (
          <div className="flex items-center justify-center py-10 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}

        {!loading && messages.length === 0 && (
          <div className="mx-auto max-w-lg space-y-4 py-10 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand/10 text-brand">
              <Sparkles className="h-7 w-7" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">{t("chat.emptyTitle")}</h2>
              <p className="mt-1.5 text-sm text-muted">{t("chat.emptyDescription")}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {[t("chat.suggestionJapan"), t("chat.suggestionRome"), t("chat.suggestionVietnam")].map((s) => (
                <button
                  key={s}
                  onClick={() => handleSend(s)}
                  className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted transition hover:border-brand/50 hover:text-brand"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <MessageBubble
            key={m.id}
            message={m}
            onEditDay={sending ? undefined : handleEditDay}
            onDownloaded={handleDownloaded}
            onPlanRecommendation={sending ? undefined : handlePlanRecommendation}
          />
        ))}

        {latestData?.geocode && !pendingInterrupt && (
          <div className="ml-11"><DestinationSummary geo={latestData.geocode} /></div>
        )}

        {pendingInterrupt?.type === "clarification" && (
          <ClarifyPrompt interrupt={pendingInterrupt} onAnswer={handleClarifyAnswer} sending={sending} />
        )}

        {pendingInterrupt?.type === "approval" && (
          <div ref={approvalAnchorRef}>
            <ApprovalCard
              interrupt={pendingInterrupt}
              onDecision={handleApprovalDecision}
              onDownloaded={handleDownloaded}
              sending={sending}
            />
          </div>
        )}

        {pendingInterrupt?.type === "flight_selection" && (
          <FlightSelectionCard interrupt={pendingInterrupt} onSelect={handleFlightSelect} sending={sending} />
        )}

        {pendingInterrupt?.type === "hotel_selection" && (
          <HotelSelectionCard interrupt={pendingInterrupt} onSelect={handleHotelSelect} sending={sending} />
        )}

        {!pendingInterrupt &&
          !sending &&
          latestData &&
          (latestData.flights || latestData.hotels || latestData.weather) && (
          <div className="ml-11 space-y-3">
            {latestData.weather && <WeatherSection result={latestData.weather} />}
            {(latestData.selected_flight || latestData.flights || latestData.selected_hotel || latestData.hotels) && (
              <div className="grid gap-3 sm:grid-cols-2">
                {latestData.selected_flight ? (
                  <SelectedFlightCard flight={latestData.selected_flight} />
                ) : (
                  latestData.flights && <FlightsSection result={latestData.flights} />
                )}
                {latestData.selected_hotel ? (
                  <SelectedHotelCard hotel={latestData.selected_hotel} />
                ) : (
                  latestData.hotels && <HotelsSection result={latestData.hotels} />
                )}
              </div>
            )}
          </div>
        )}

        {sending && <AgentTraceStrip steps={liveSteps} active />}

        {error && (
          <div className="ml-11 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-3 text-sm text-danger">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="border-t border-border bg-surface/60 p-3 sm:p-4">
        <ChatInput
          onSend={handleSend}
          initialValue={initialDraft}
          disabled={sending || !!pendingInterrupt}
          placeholder={pendingInterrupt ? t("chat.answerToContinue") : t("chat.placeholder")}
        />
      </div>
    </div>
  );
}
