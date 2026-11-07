"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, BedDouble, Backpack, Briefcase, CloudSun, Compass, FileText, Gem, Heart, Landmark, Loader2, MessageSquarePlus, Mountain, PartyPopper, Plane, UserRound, Users, UsersRound } from "lucide-react";
import PlannerMark from "@/components/chat/PlannerMark";
import HeroScene from "@/components/portal/HeroScene";
import {
  getMessages,
  getRecommendations,
  streamTurn,
  submitLead,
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
import { getStoredLeadInfo, hasCompleteLeadInfo } from "@/lib/leadInfo";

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
  onNewTrip,
  creatingTrip = false,
}: {
  threadId: string | null;
  onTurnComplete?: () => void;
  /** Fired after 5 minutes of no activity on a thread that's actually
   * been used — the caller should start a new thread so the traveler
   * returns to a clean slate rather than silently resuming stale context. */
  onIdleTimeout?: () => void;
  /** Pre-fills the message box (not sent) — see the `?q=` hand-off in app/page.tsx. */
  initialDraft?: string;
  /** Starts a brand-new trip from the end of this conversation, even while this one is mid-plan. */
  onNewTrip?: () => void;
  creatingTrip?: boolean;
}) {
  const { t, locale } = useLanguage();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [liveSteps, setLiveSteps] = useState<string[]>([]);
  const [pendingInterrupt, setPendingInterrupt] = useState<InterruptPayload | null>(null);
  const [latestData, setLatestData] = useState<TripData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The message box's seed. Example chips put their text here for the traveler to edit (city, dates) instead of sending it:
  // bumping the key remounts the input with the new text.
  const [draft, setDraft] = useState(initialDraft ?? "");
  const [draftKey, setDraftKey] = useState(0);
  function fillDraft(text: string) {
    setDraft(text);
    setDraftKey((k) => k + 1);
  }
  const scrollRef = useRef<HTMLDivElement>(null);
  const approvalAnchorRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Every trip_search_id already offered to the lead-link call this
  // session, so a traveler who sends several messages on the same search
  // (revise, re-selections, ...) doesn't trigger a redundant upsert each
  // time — see maybeAutoLinkLead below.
  const autoLinkedSearchIds = useRef<Set<number>>(new Set());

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
        const lastInterrupt = last?.role === "assistant" && last.metadata?.interrupt ? last.metadata.interrupt : null;
        setPendingInterrupt(lastInterrupt);
        const lastWithData = [...msgs].reverse().find((m) => m.metadata?.data);
        setLatestData(lastWithData?.metadata?.data ?? null);
        // Reopening an existing conversation is itself a chance to close
        // the lead gap — e.g. contact info was only saved to localStorage
        // AFTER this thread's last turn (today's RequireLeadInfo flow, or
        // an earlier visit's download), so there was nothing to link at
        // the time.
        maybeAutoLinkLead(
          last?.metadata?.trip_search_id ?? (lastInterrupt?.type === "approval" ? lastInterrupt.trip_search_id : undefined)
        );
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
    // The empty welcome screen is read top-down — never jump it to the
    // bottom (that hides its header content behind the top of the pane).
    if (messages.length === 0 && !pendingInterrupt) {
      scrollRef.current?.scrollTo({ top: 0 });
      return;
    }
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, liveSteps, pendingInterrupt]);

  /** Closes the "no lead at all" gap on a trip_search as soon as one
   * actually exists: RequireLeadInfo's own 15-second popup (see
   * lib/leadInfo.ts) only ever writes name/email/phone to localStorage —
   * it never calls the backend, so a traveler who filled it in (or who
   * already has it saved from an earlier visit/download) still left
   * every later trip_search with no `leads` row at all. The moment a
   * fresh trip_search_id comes back on a turn and complete contact info
   * is already sitting in localStorage, silently upsert/link it — same
   * "a lead-persistence hiccup shouldn't look like a failure" convention
   * ApprovalCard's own handleLeadSubmit already uses, just proactive
   * instead of waiting for Book/Enquire.
   *
   * `final.trip_search_id` is now the single top-level field runner.py
   * sends back for every turn, interrupted or not (clarify is the only
   * interrupt type where it's still None — nothing's been extracted yet
   * at that point to search for). The `interrupt?.trip_search_id` fallback
   * below only matters for a message saved before this field existed. */
  function maybeAutoLinkLead(tripSearchId: number | null | undefined) {
    if (!tripSearchId || autoLinkedSearchIds.current.has(tripSearchId)) return;
    const stored = getStoredLeadInfo();
    if (!hasCompleteLeadInfo(stored)) return;
    autoLinkedSearchIds.current.add(tripSearchId);
    submitLead({ ...stored, trip_search_id: tripSearchId }).catch(() => {
      // Non-critical — the chat turn itself already succeeded.
    });
  }

  function applyFinal(threadId: string, final: TurnResult | null) {
    if (!final) return;
    maybeAutoLinkLead(
      final.trip_search_id ?? (final.interrupt?.type === "approval" ? final.interrupt.trip_search_id : undefined)
    );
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

  function handleFlightSkip() {
    if (!threadId) return;
    setMessages((prev) => [...prev, makeMessage(threadId, "user", "Skipped flight selection")]);
    setPendingInterrupt(null);
    void runTurn({ resume: { skip: true } });
  }

  function handleHotelSkip() {
    if (!threadId) return;
    setMessages((prev) => [...prev, makeMessage(threadId, "user", "Skipped hotel selection")]);
    setPendingInterrupt(null);
    void runTurn({ resume: { skip: true } });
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
          <PlannerMark className="mx-auto mb-3 h-12 w-12" />
          <p className="text-sm text-muted">Starting a new trip…</p>
        </div>
      </div>
    );
  }

  const isEmpty = !loading && messages.length === 0;
  // The conversation panel only shows once there is something in it.
  const showPanel = !isEmpty || sending || !!error || !!pendingInterrupt;

  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      <HeroScene scene="dawn" shade="bottom" />
      <div ref={scrollRef} className={`flex-1 overflow-y-auto px-4 sm:px-8 ${isEmpty ? "py-2" : "py-4 sm:py-6"}`}>
        {loading && (
          <div className="flex items-center justify-center py-10 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}

        {isEmpty && (
          <div className="mx-auto flex min-h-full w-full max-w-4xl flex-col items-center justify-start py-6 text-center text-white sm:py-8 lg:justify-center">
            <PlannerMark className="h-10 w-10" glow />
            <h2 className="font-display mt-4 text-3xl font-normal leading-[1.1] tracking-tight sm:text-4xl">{t("chat.emptyTitle")}</h2>

            <ul className="mt-5 flex flex-wrap justify-center gap-2">
              {[
                { icon: Plane, label: t("chat.capFlights") },
                { icon: BedDouble, label: t("chat.capHotels") },
                { icon: CloudSun, label: t("chat.capWeather") },
                { icon: FileText, label: t("chat.capItinerary") },
              ].map((c) => (
                <li key={c.label} className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-semibold backdrop-blur">
                  <c.icon className="h-3.5 w-3.5 text-[#ffd9a0]" aria-hidden />
                  {c.label}
                </li>
              ))}
            </ul>

            <p className="mt-6 text-[11px] font-bold uppercase tracking-[0.18em] text-white/60">{t("chat.chooseStyle")}</p>
            <div className="mt-3 grid w-full grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { key: "Honeymoon", icon: Heart, tone: "from-[#ff5aa5] to-[#c2105f]" },
                { key: "Family", icon: Users, tone: "from-[#ffb454] to-[#f2674a]" },
                { key: "Corporate", icon: Briefcase, tone: "from-[#6aa8ff] to-[#3a56d4]" },
                { key: "Group", icon: UsersRound, tone: "from-[#4fd1a5] to-[#119a78]" },
                { key: "Solo", icon: UserRound, tone: "from-[#b58cff] to-[#6c3fd1]" },
                { key: "Friends", icon: PartyPopper, tone: "from-[#ff8fb1] to-[#e0457b]" },
                { key: "Luxury", icon: Gem, tone: "from-[#ffd37a] to-[#c98a1a]" },
                { key: "Adventure", icon: Mountain, tone: "from-[#7fd4ff] to-[#1b8ab8]" },
              ].map((c) => (
                <button
                  key={c.key}
                  onClick={() => handleSend(t(`chat.style${c.key}Prompt`))}
                  className="group flex flex-col items-start gap-2 rounded-3xl border border-white/20 bg-white/10 p-3.5 text-start backdrop-blur transition hover:-translate-y-0.5 hover:border-white/50 hover:bg-white/20"
                >
                  <span className={`flex h-10 w-10 items-center justify-center rounded-2xl bg-linear-to-br ${c.tone} text-white shadow-lg shadow-black/25 ring-1 ring-white/30`}>
                    <c.icon className="h-5 w-5" aria-hidden />
                  </span>
                  <span>
                    <span className="block text-sm font-semibold leading-tight">{t(`chat.style${c.key}Title`)}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-white/70">{t(`chat.style${c.key}Desc`)}</span>
                  </span>
                </button>
              ))}
            </div>

            <p className="mt-5 text-[11px] font-bold uppercase tracking-[0.18em] text-white/60">{t("chat.orTry")}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {[
                { icon: Compass, text: t("chat.suggestionJapan") },
                { icon: Landmark, text: t("chat.suggestionRome") },
                { icon: Backpack, text: t("chat.suggestionVietnam") },
              ].map((c) => (
                <button
                  key={c.text}
                  onClick={() => fillDraft(c.text)}
                  className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-4 py-2 text-xs font-medium backdrop-blur transition hover:bg-white hover:text-[#1a1424]"
                >
                  <c.icon className="h-3.5 w-3.5 text-[#ffd9a0]" aria-hidden />
                  {c.text}
                </button>
              ))}
            </div>

            <ol className="mt-6 flex w-full flex-col items-stretch gap-2 text-start sm:flex-row sm:items-center">
              {[t("chat.step1"), t("chat.step2"), t("chat.step3")].map((label, i) => (
                <li key={label} className="flex flex-1 items-center gap-2.5 rounded-2xl border border-white/15 bg-black/20 px-3.5 py-2.5 backdrop-blur">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#d6136c] text-[11px] font-bold">{i + 1}</span>
                  <span className="text-xs font-medium text-white/90">{label}</span>
                </li>
              ))}
            </ol>
            <p className="mt-3 pb-2 text-[11px] text-white/60">{t("chat.emptyFootnote")}</p>
          </div>
        )}

        <div
          className={
            showPanel
              ? "mx-auto w-full max-w-4xl space-y-4 rounded-3xl border border-white/15 bg-background/85 p-4 shadow-2xl shadow-black/30 backdrop-blur-md sm:p-6"
              : "hidden"
          }
        >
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
          <FlightSelectionCard
            interrupt={pendingInterrupt}
            onSelect={handleFlightSelect}
            onSkip={handleFlightSkip}
            sending={sending}
          />
        )}

        {pendingInterrupt?.type === "hotel_selection" && (
          <HotelSelectionCard
            interrupt={pendingInterrupt}
            onSelect={handleHotelSelect}
            onSkip={handleHotelSkip}
            sending={sending}
          />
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

        {onNewTrip && (
          <div className="flex justify-center border-t border-border/60 pt-4">
            <button
              type="button"
              onClick={onNewTrip}
              disabled={creatingTrip}
              className="inline-flex items-center gap-2 rounded-full border border-dashed border-brand/40 bg-brand/5 px-5 py-2.5 text-sm font-medium text-brand transition hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <MessageSquarePlus className="h-4 w-4" aria-hidden />
              {t("chat.newTrip")}
            </button>
          </div>
        )}
        </div>
      </div>

      <div className="border-t border-white/15 bg-[#0f0824]/45 p-3 backdrop-blur-md sm:p-4">
        <ChatInput
          key={draftKey}
          onSend={handleSend}
          initialValue={draft}
          disabled={sending || !!pendingInterrupt}
          placeholder={pendingInterrupt ? t("chat.answerToContinue") : t("chat.placeholder")}
        />
      </div>
    </div>
  );
}
