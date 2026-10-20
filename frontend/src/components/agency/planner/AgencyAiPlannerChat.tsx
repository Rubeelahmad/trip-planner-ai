"use client";

/** The agency dashboard's own conversational AI trip planner — the exact
 * same LangGraph engine (clarifying questions, flight/hotel selection
 * with skip, approval) as the client-facing chat widget, reached here as
 * a logged-in agency user instead of an anonymous website visitor (see
 * app/platform/routers/agency_planner.py). Deliberately NOT a reuse of
 * ChatWindow.tsx itself — that component's final step is a lead-capture-
 * gated PDF download, which makes no sense for an internal user; this
 * swaps that one step for "Save to Trip Plans" (AgencyApprovalCard) while
 * reusing every other presentational piece (ClarifyPrompt, the flight/
 * hotel selection cards, ItineraryView) as-is. */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Bot, Briefcase, Building2, GraduationCap, Gem, Heart, Landmark, Sparkles, User, Users, UsersRound, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import ChatInput from "@/components/chat/ChatInput";
import ClarifyPrompt from "@/components/chat/ClarifyPrompt";
import FlightSelectionCard from "@/components/chat/FlightSelectionCard";
import HotelSelectionCard from "@/components/chat/HotelSelectionCard";
import { SelectedFlightCard, SelectedHotelCard } from "@/components/ResultCards";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { PlannerHistoryPanel } from "@/components/agency/planner/PlannerHistoryPanel";
import { agencyApi, type TripProposal } from "@/lib/b2bApi";
import type { ApprovalInterrupt, InterruptPayload } from "@/lib/chatApi";
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import AgencyApprovalCard, { type AgencyApprovalDecision } from "./AgencyApprovalCard";

interface LocalMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Set instead of plain text when this message is "you picked this
   * flight/hotel" — renders the real result card (same one the selection
   * grid and the approval step use) rather than a "Selected flight: ..."
   * line, mirroring the client-facing chat widget's own MessageBubble. */
  selectedFlight?: FlightOfferOption;
  selectedHotel?: HotelOfferOption;
}

function Bubble({ message }: { message: LocalMessage }) {
  const { t } = useLanguage();
  const isUser = message.role === "user";

  if (message.selectedFlight || message.selectedHotel) {
    return (
      <div className="flex flex-row-reverse items-start gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-foreground/10 text-foreground">
          <User className="h-4 w-4" />
        </div>
        <div className="min-w-0 max-w-[85%]">
          <p className="mb-1.5 text-right text-xs font-medium text-muted">{t("chat.youSelected")}</p>
          {message.selectedFlight && <SelectedFlightCard flight={message.selectedFlight} />}
          {message.selectedHotel && <SelectedHotelCard hotel={message.selectedHotel} />}
        </div>
      </div>
    );
  }

  return (
    <div className={`flex items-start gap-3 ${isUser ? "flex-row-reverse" : ""}`}>
      <div
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
          isUser ? "bg-foreground/10 text-foreground" : "bg-brand/10 text-brand"
        }`}
      >
        {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </div>
      <div
        className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
          isUser ? "bg-brand text-brand-foreground" : "border border-border bg-surface"
        }`}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap">{message.content}</p>
        ) : (
          <div className="prose prose-sm max-w-none prose-p:my-1.5 [&_*]:text-inherit">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AgencyAiPlannerChat({
  returnTo,
  variant = "trip-plan",
}: {
  returnTo: string;
  /** "proposal" drafts 2-3 priced tiers at the approval step instead of
   * saving a single trip plan — the live proposal planner on the
   * Proposals page. Same thread/turn API either way (the underlying
   * conversational search is identical); only what happens once it
   * reaches "approval" differs. */
  variant?: "trip-plan" | "proposal";
}) {
  const router = useRouter();
  const { t } = useLanguage();
  // Agency use cases — what an agent actually plans for a client, as
  // opposed to the traveller-facing styles (honeymoon / solo / adventure).
  const USE_CASES = [
    { key: "Honeymoon", icon: Heart, tone: "from-[#ff5aa5] to-[#c2105f]" },
    { key: "Family", icon: Users, tone: "from-[#ffb454] to-[#f2674a]" },
    { key: "Corporate", icon: Briefcase, tone: "from-[#6aa8ff] to-[#3a56d4]" },
    { key: "Group", icon: UsersRound, tone: "from-[#4fd1a5] to-[#119a78]" },
    { key: "Pilgrimage", icon: Landmark, tone: "from-[#7fd4b0] to-[#1c8a6a]" },
    { key: "Student", icon: GraduationCap, tone: "from-[#b58cff] to-[#6c3fd1]" },
    { key: "Luxury", icon: Gem, tone: "from-[#ffd37a] to-[#c98a1a]" },
    { key: "City", icon: Building2, tone: "from-[#7fd4ff] to-[#1b8ab8]" },
  ];
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [pendingInterrupt, setPendingInterrupt] = useState<InterruptPayload | null>(null);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [proposalTiers, setProposalTiers] = useState<TripProposal[] | null>(null);
  const [generatingProposals, setGeneratingProposals] = useState(false);
  const [savingTierIndex, setSavingTierIndex] = useState<number | null>(null);
  const [savedTierShareTokens, setSavedTierShareTokens] = useState<Record<number, string>>({});
  const [historyKey, setHistoryKey] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    agencyApi.aiPlanner
      .createThread()
      .then((thread) => {
        if (!cancelled) setThreadId(thread.id);
      })
      .catch((err) => {
        if (!cancelled) setInitError(err instanceof Error ? err.message : t("agencyPlanner.couldNotStartPlanner"));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- creates the thread exactly once on mount; `t` only matters for a rare error-path fallback string, not worth re-creating a thread over a language switch
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pendingInterrupt]);

  function appendUser(content: string, extra?: { selectedFlight?: FlightOfferOption; selectedHotel?: HotelOfferOption }) {
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", content, ...extra }]);
  }

  function appendAssistant(content: string) {
    if (!content.trim()) return;
    setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", content }]);
  }

  async function runTurn(body: { message?: string; resume?: Record<string, unknown> }) {
    if (!threadId || sending) return;
    setSending(true);
    setPendingInterrupt(null);
    // A new turn means a new (or revised) search — any proposal tiers
    // drafted from the previous approval step no longer match it.
    setProposalTiers(null);
    setSavedTierShareTokens({});
    try {
      const result = await agencyApi.aiPlanner.turn(threadId, body);
      if (result.reply) appendAssistant(result.reply);
      if (result.status === "interrupted" && result.interrupt) {
        setPendingInterrupt(result.interrupt);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("agencyPlanner.plannerHitSnag"));
    } finally {
      setSending(false);
    }
  }

  function handleSend(text: string) {
    appendUser(text);
    void runTurn({ message: text });
  }

  function handleClarifyAnswer(answer: string) {
    appendUser(answer);
    void runTurn({ resume: { answer } });
  }

  function handleFlightSelect(option: FlightOfferOption) {
    const label = `${option.currency} ${option.price}`;
    appendUser(label, { selectedFlight: option });
    void runTurn({ resume: { option_id: option.option_id, label } });
  }

  function handleFlightSkip() {
    appendUser(t("agencyPlanner.skippedFlightSelection"));
    void runTurn({ resume: { skip: true } });
  }

  function handleHotelSelect(option: HotelOfferOption) {
    appendUser(option.name, { selectedHotel: option });
    void runTurn({ resume: { option_id: option.option_id, label: option.name } });
  }

  function handleHotelSkip() {
    appendUser(t("agencyPlanner.skippedHotelSelection"));
    void runTurn({ resume: { skip: true } });
  }

  function handleApprovalDecision(decision: AgencyApprovalDecision) {
    appendUser(
      decision.decision === "revise"
        ? `${t("agencyPlanner.pleaseRevisePrefix")} ${decision.feedback}`
        : decision.domain === "flight"
        ? t("agencyPlanner.changedFlightPick")
        : t("agencyPlanner.changedHotelPick")
    );
    void runTurn({ resume: decision });
  }

  async function handleSave() {
    const interrupt = pendingInterrupt as ApprovalInterrupt;
    setSaving(true);
    try {
      await agencyApi.tripPlans.createFromPlanner({
        trip_request: interrupt.trip_request,
        selected_flight: interrupt.data?.selected_flight ?? null,
        selected_hotel: interrupt.data?.selected_hotel ?? null,
        itinerary_text: interrupt.itinerary,
      });
      toast.success(t("agencyPlanner.tripPlanSaved"));
      // Deliberately NOT `returnTo` (where Back/Close go) — a successful
      // save always lands on the main trip-plans list, where the new
      // plan now shows up, regardless of which screen this chat was
      // opened from.
      router.push("/agency/trip-plans");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("agencyPlanner.couldNotSaveTripPlan"));
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerateProposals() {
    const interrupt = pendingInterrupt as ApprovalInterrupt;
    setGeneratingProposals(true);
    try {
      const res = await agencyApi.generateProposalsFromPlanner({
        trip_request: interrupt.trip_request,
        flight_options: interrupt.data?.all_flight_options ?? [],
        hotel_options: interrupt.data?.all_hotel_options ?? [],
      });
      if (res.proposals.length === 0) {
        toast.error(t("agencyPlanner.couldNotGenerateProposals"));
        return;
      }
      setProposalTiers(res.proposals);
      setSavedTierShareTokens({});
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("agencyPlanner.couldNotGenerateProposals"));
    } finally {
      setGeneratingProposals(false);
    }
  }

  async function handleSaveProposalTier(tier: TripProposal, index: number) {
    const interrupt = pendingInterrupt as ApprovalInterrupt;
    setSavingTierIndex(index);
    try {
      const plan = await agencyApi.saveProposalTierFromPlanner({
        trip_request: interrupt.trip_request,
        label: tier.label, title: tier.title, pitch: tier.pitch,
        total_price: tier.total_price, currency: tier.currency,
        flight: tier.flight, hotel: tier.hotel, itinerary_text: tier.itinerary_text,
      });
      toast.success(t("agencyPlanner.proposalSaved"));
      setSavedTierShareTokens((prev) => ({ ...prev, [index]: plan.share_token }));
      setHistoryKey((k) => k + 1); // the new proposal shows up in the history panel right away
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("agencyPlanner.couldNotSaveProposal"));
    } finally {
      setSavingTierIndex(null);
    }
  }

  function goBack() {
    router.push(returnTo);
  }

  return (
    <div className="mx-auto flex h-[calc(100dvh-7rem)] max-w-[1500px] gap-3">
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-background">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
        <button
          type="button"
          onClick={goBack}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-muted transition hover:bg-foreground/5 hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("common.back")}
        </button>
        <div className="min-w-0 flex-1 text-center">
          <p className="truncate text-sm font-semibold">
            {variant === "proposal" ? t("agencyPlanner.proposalTitle") : t("agencyPlanner.title")}
          </p>
          <p className="truncate text-[11px] text-muted">
            {variant === "proposal" ? t("agencyPlanner.proposalSubtitle") : t("agencyPlanner.subtitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={goBack}
          aria-label={t("agencyPlanner.closeChatPlanner")}
          title={t("agencyPlanner.closeChatPlanner")}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-foreground/5 hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      {initError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <AlertTriangle className="h-6 w-6 text-danger" aria-hidden />
          <p className="text-sm font-semibold">{initError}</p>
        </div>
      ) : !threadId ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : (
        <>
          <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-4">
            {messages.length === 0 && !pendingInterrupt ? (
              <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col items-center justify-center gap-5 py-2 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand/10 text-brand ring-1 ring-brand/15">
                  <Sparkles className="h-6 w-6" />
                </div>
                <div>
                  <p className="font-display text-xl font-semibold tracking-tight">
                    {variant === "proposal" ? t("agencyUseCases.proposalTitle") : t("agencyUseCases.title")}
                  </p>
                  <p className="mx-auto mt-1.5 max-w-md text-sm text-muted">{t("agencyUseCases.subtitle")}</p>
                </div>
                <div className="grid w-full grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {USE_CASES.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => handleSend(t(`agencyUseCases.use${c.key}Prompt`))}
                      className="group flex flex-col items-start gap-2 rounded-2xl border border-border bg-surface p-3 text-start shadow-sm transition hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-md"
                    >
                      <span className={`flex h-9 w-9 items-center justify-center rounded-xl bg-linear-to-br ${c.tone} text-white shadow-sm ring-1 ring-white/25`}>
                        <c.icon className="h-[18px] w-[18px]" aria-hidden />
                      </span>
                      <span>
                        <span className="block text-[13px] font-semibold leading-tight">{t(`agencyUseCases.use${c.key}Title`)}</span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-muted">{t(`agencyUseCases.use${c.key}Desc`)}</span>
                      </span>
                    </button>
                  ))}
                </div>
                <p className="max-w-md text-xs text-muted">{t("agencyUseCases.tip")}</p>
              </div>
            ) : (
              <>
                {messages.map((m) => (
                  <Bubble key={m.id} message={m} />
                ))}

                {pendingInterrupt?.type === "clarification" && (
                  <ClarifyPrompt interrupt={pendingInterrupt} onAnswer={handleClarifyAnswer} sending={sending} />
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
                {pendingInterrupt?.type === "approval" && (
                  <AgencyApprovalCard
                    interrupt={pendingInterrupt}
                    onDecision={handleApprovalDecision}
                    onSave={variant === "trip-plan" ? handleSave : undefined}
                    sending={sending}
                    saving={saving}
                    mode={variant === "proposal" ? "proposal" : "plan"}
                    proposalTiers={proposalTiers}
                    onGenerateProposals={handleGenerateProposals}
                    generatingProposals={generatingProposals}
                    onSaveProposalTier={handleSaveProposalTier}
                    savingTierIndex={savingTierIndex}
                    savedTierShareTokens={savedTierShareTokens}
                  />
                )}

                {sending && !pendingInterrupt && (
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Spinner />
                    {t("chat.typing")}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="shrink-0 border-t border-border p-3">
            <ChatInput onSend={handleSend} disabled={sending || !!pendingInterrupt} placeholder={t("chat.placeholder")} />
          </div>
        </>
      )}
    </div>
    <PlannerHistoryPanel refreshKey={historyKey} />
    </div>
  );
}
