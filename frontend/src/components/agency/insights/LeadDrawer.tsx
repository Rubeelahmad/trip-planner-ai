"use client";

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import clsx from "clsx";
import {
  Award,
  Bot,
  DollarSign,
  Eye,
  ExternalLink,
  FileText,
  Hotel,
  Link as LinkIcon,
  Mail,
  MapPin,
  MessageCircle,
  NotebookPen,
  Pencil,
  Phone,
  Plane,
  RotateCcw,
  Save,
  ScrollText,
  Send,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { Avatar, Button, Drawer, ErrorNotice, Field, Input, KeyValue, Modal, Select, Skeleton, Spinner, Textarea } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { isValidPhone } from "@/lib/leadInfo";
import { toast } from "@/components/ui/toast";
import { LEAD_STATUSES, LEAD_STATUS_META, LeadStatusBadge } from "@/components/dashboard/status";
import { agencyApi, type Lead, type LeadDetail, type LeadPlan, type LeadStatus, type TripProposal, type WhatsAppMessage } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { formatDate, formatMoney, formatPrice } from "@/lib/format";
import { useWhatsAppRealtime } from "@/lib/whatsappRealtime";
import { ItineraryMarkdown } from "./ItineraryMarkdown";
import {
  ButtonLink,
  ItineraryPreview,
  LeadSourceBadge,
  PlanStatusBadge,
  RelativeTime,
  fullDateTime,
  mailtoHref,
  telHref,
  travellersLabel,
  tripDateRange,
  tripDestination,
  updateLeadWithToast,
  whatsappHref,
} from "./shared";

const NOTES_MAX = 5000;

/** Drawer with one lead's details. Mount it with `leadId=null` to keep it closed. */
export function LeadDrawer({
  leadId,
  preview,
  onClose,
  onUpdated,
}: {
  leadId: number | null;
  /** The table row, when opened from it — used for the title while the detail loads. */
  preview?: Lead;
  onClose: () => void;
  /** Called after a successful save with the fresh lead and the status it had before. */
  onUpdated: (lead: LeadDetail, previousStatus: LeadStatus) => void;
}) {
  if (leadId === null) return null;
  return (
    <LeadDrawerContent key={leadId} leadId={leadId} preview={preview} onClose={onClose} onUpdated={onUpdated} />
  );
}

function LeadDrawerContent({
  leadId,
  preview,
  onClose,
  onUpdated,
}: {
  leadId: number;
  preview?: Lead;
  onClose: () => void;
  onUpdated: (lead: LeadDetail, previousStatus: LeadStatus) => void;
}) {
  const { data, error, reload, setData } = useApi(() => agencyApi.lead(leadId), [leadId]);
  const statusMutation = useMutation(updateLeadWithToast);
  const statusSelectId = useId();
  const lead: Lead | undefined = data ?? preview;
  const [bookingModalOpen, setBookingModalOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  async function applyStatus(next: LeadStatus, bookingValueCents?: number, bookingCurrency?: string) {
    if (!data) return;
    const previous = data.status;
    const updated = await statusMutation.run(leadId, {
      status: next,
      ...(bookingValueCents ? { booking_value_cents: bookingValueCents, booking_currency: bookingCurrency } : {}),
    });
    if (updated) {
      setData(updated);
      onUpdated(updated, previous);
      toast.success(`${updated.name} moved to ${LEAD_STATUS_META[next].label}.`);
    }
  }

  async function changeStatus(next: LeadStatus) {
    if (!data || next === data.status) return;
    // A lead is only ever charged a commission once — commission_invoice_id
    // being set means a previous "booked" already recorded (and billed) a
    // value, so re-selecting it now is just a status change.
    if (next === "booked" && data.commission_invoice_id === null) {
      setBookingModalOpen(true);
      return;
    }
    await applyStatus(next);
  }

  async function confirmBooking(bookingValueCents: number | null, currency: string) {
    setBookingModalOpen(false);
    if (bookingValueCents) await applyStatus("booked", bookingValueCents, currency);
    else await applyStatus("booked");
  }

  function handleNotesSaved(updated: LeadDetail) {
    setData(updated);
    onUpdated(updated, updated.status);
  }

  function handlePhoneSaved(updated: LeadDetail) {
    setData(updated);
    onUpdated(updated, updated.status);
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={lead?.name ?? "Lead"}
      subtitle={
        lead ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <LeadStatusBadge status={lead.status} />
            <LeadSourceBadge source={lead.source} />
            <span title={fullDateTime(lead.created_at)}>Lead since {formatDate(lead.created_at)}</span>
          </span>
        ) : undefined
      }
    >
      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <DrawerSkeleton />
      ) : (
        <div className="space-y-7">
          <ContactCard lead={data} onPhoneSaved={handlePhoneSaved} />

          <section aria-labelledby={`${statusSelectId}-heading`} className="space-y-5">
            <h3 id={`${statusSelectId}-heading`} className="sr-only">
              Follow-up
            </h3>
            <Field
              label={
                <span className="flex items-center justify-between gap-2">
                  <span>Pipeline status</span>
                  <button
                    type="button"
                    onClick={() => setNotesOpen((v) => !v)}
                    className={clsx(
                      "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold normal-case tracking-normal transition",
                      notesOpen ? "bg-brand/12 text-brand" : "text-muted hover:bg-foreground/6 hover:text-foreground"
                    )}
                  >
                    <NotebookPen className="h-3 w-3" aria-hidden />
                    {data.notes ? "Notes" : "Add notes"}
                    {!notesOpen && data.notes && (
                      <span className="inline-flex h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />
                    )}
                  </button>
                </span>
              }
              htmlFor={statusSelectId}
              hint="Changes are saved as soon as you pick a new status."
            >
              <div className="relative">
                <Select
                  id={statusSelectId}
                  value={data.status}
                  disabled={statusMutation.busy}
                  onChange={(e) => changeStatus(e.target.value as LeadStatus)}
                >
                  {LEAD_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {LEAD_STATUS_META[s].label}
                    </option>
                  ))}
                </Select>
                {statusMutation.busy && (
                  <Spinner className="absolute right-8 top-1/2 h-4 w-4 -translate-y-1/2 text-brand" />
                )}
              </div>
            </Field>

            {data.booking_value_cents != null && (
              <div className="flex items-center gap-2.5 rounded-xl border border-success/25 bg-success/8 px-3.5 py-2.5 text-xs">
                <Award className="h-4 w-4 shrink-0 text-success" aria-hidden />
                <span>
                  Booked at{" "}
                  <span className="font-semibold tabular-nums">
                    {formatMoney(data.booking_value_cents, data.booking_currency ?? "USD")}
                  </span>
                  {data.commission_cents != null && (
                    <span className="text-muted">
                      {" "}
                      · platform commission {formatMoney(data.commission_cents, data.booking_currency ?? "USD")}
                    </span>
                  )}
                </span>
              </div>
            )}

            {notesOpen && (
              <NotesEditor
                leadId={data.id}
                saved={data.notes ?? ""}
                onSaved={handleNotesSaved}
                onCancel={() => setNotesOpen(false)}
              />
            )}
          </section>

          <BookingValueModal
            open={bookingModalOpen}
            leadName={data.name}
            busy={statusMutation.busy}
            onClose={() => setBookingModalOpen(false)}
            onConfirm={confirmBooking}
          />

          {data.phone && (
            <WhatsAppConversationSection
              leadId={data.id}
              destination={data.last_destination}
              leadPhone={data.phone}
              onRead={() => {
                // Opening the conversation is what marks it read server-side
                // (see GET .../whatsapp) — this just reflects that back into
                // the leads list's own local state instantly, via the same
                // onUpdated channel a status/notes save already uses,
                // instead of waiting for the list's next full refetch.
                if (data.whatsapp_unread) onUpdated({ ...data, whatsapp_unread: false }, data.status);
              }}
            />
          )}

          <section aria-labelledby="lead-plans">
            <h3 id="lead-plans" className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 text-brand" aria-hidden />
              Plans
              <span className="rounded-full bg-foreground/6 px-1.5 text-[10px] font-semibold text-muted tabular-nums">
                {data.plans.length}
              </span>
            </h3>
            {data.plans.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs leading-relaxed text-muted">
                {data.source === "package_enquiry"
                  ? "No AI plans are linked to this lead — they reached you through a package enquiry. Their message is in the notes above."
                  : "No AI plans are linked to this lead yet."}
              </p>
            ) : (
              <ul className="space-y-3">
                {data.plans.map((plan) => (
                  <PlanCard key={plan.id} plan={plan} />
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Record details" className="rounded-2xl border border-border px-4 py-1.5">
            <div className="divide-y divide-border/70">
              <KeyValue label="Source">
                <LeadSourceBadge source={data.source} />
              </KeyValue>
              <KeyValue label="Created">
                <span title={fullDateTime(data.created_at)}>{formatDate(data.created_at)}</span>
              </KeyValue>
              <KeyValue label="Last activity">
                <RelativeTime iso={data.updated_at} />
              </KeyValue>
            </div>
          </section>
        </div>
      )}
    </Drawer>
  );
}

/** Asks for the deal value when a lead is first moved to "booked" — a
 * platform commission invoice is created from it (see repo.update_agency_lead),
 * so this is optional but skippable: an agency can mark a lead booked
 * without recording a value and simply isn't charged a commission. */
function BookingValueModal({
  open,
  leadName,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  leadName: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (bookingValueCents: number | null, currency: string) => void;
}) {
  const valueId = useId();
  const currencyId = useId();
  const [value, setValue] = useState("");
  const [currency, setCurrency] = useState("USD");
  const parsed = Number(value);
  const valid = value.trim() === "" || (Number.isFinite(parsed) && parsed >= 0);

  function reset() {
    setValue("");
    setCurrency("USD");
  }

  function skip() {
    onConfirm(null, currency.trim().toUpperCase() || "USD");
    reset();
  }

  function confirm() {
    if (!valid || !value.trim()) return;
    onConfirm(Math.round(parsed * 100), currency.trim().toUpperCase() || "USD");
    reset();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Mark as booked"
      description={`Record what ${leadName}'s trip booked for — we invoice a small platform commission on it. Skip if you'd rather not.`}
      footer={
        <>
          <Button variant="ghost" onClick={skip} loading={busy}>
            Skip — no value
          </Button>
          <Button onClick={confirm} loading={busy} disabled={!valid || !value.trim()}>
            Mark as booked
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <Field label="Booking value" htmlFor={valueId} error={!valid ? "Enter a valid amount." : null} className="flex-1">
          <Input
            id={valueId}
            icon={DollarSign}
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="0.00"
            error={!valid ? "Enter a valid amount." : null}
          />
        </Field>
        <Field label="Currency" htmlFor={currencyId}>
          <Input
            id={currencyId}
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            maxLength={3}
            spellCheck={false}
            className="w-20 font-mono uppercase"
          />
        </Field>
      </div>
    </Modal>
  );
}

/** The WhatsApp message history for a lead sourced from that channel, plus
 * a reply box — sending a reply here hands the conversation to the human
 * agent (see repo.set_whatsapp_conversation_takeover): the AI stops
 * auto-answering this traveler until "Resume AI" is clicked. */
function WhatsAppConversationSection({
  leadId,
  destination,
  leadPhone,
  onRead,
}: {
  leadId: number;
  destination: string | null;
  leadPhone: string;
  /** Fired once the conversation successfully loads — the GET itself is
   * what marks it read server-side; this just lets the caller reflect
   * that back into any locally-cached "unread" state instantly. */
  onRead?: () => void;
}) {
  const { data, error, errorStatus, reload, setData } = useApi(() => agencyApi.leadWhatsApp(leadId), [leadId]);

  useEffect(() => {
    if (data) onRead?.();
    // Only when a conversation actually loads — not on every onRead identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const startMutation = useMutation(agencyApi.startLeadWhatsApp);
  const sendMutation = useMutation(agencyApi.sendLeadWhatsAppReply);
  const resumeMutation = useMutation(agencyApi.resumeLeadWhatsAppAi);
  const proposalsMutation = useMutation(agencyApi.generateLeadProposals);
  const sendProposalMutation = useMutation(agencyApi.sendLeadProposal);
  const sendAllProposalsMutation = useMutation(agencyApi.sendAllLeadProposals);
  const [draft, setDraft] = useState("");
  const [waTab, setWaTab] = useState<"chat" | "links">("chat");
  const links = useMemo(() => extractConversationLinks(data?.messages ?? []), [data?.messages]);
  const [proposals, setProposals] = useState<TripProposal[] | null>(null);
  const [sendingProposal, setSendingProposal] = useState<number | null>(null);
  const [previewProposal, setPreviewProposal] = useState<TripProposal | null>(null);

  // Live-updates this one conversation the instant a new WhatsApp message
  // (in either direction) arrives — see ws_manager.py / whatsappRealtime.ts.
  // No page refresh needed, addressing the "must refresh every time" report.
  const onRealtimeEvent = useCallback(
    (event: { wa_id: string }) => {
      if (data && event.wa_id === data.wa_id) reload();
    },
    [data, reload]
  );
  useWhatsAppRealtime(onRealtimeEvent, Boolean(data?.wa_id));

  async function startConversation() {
    const res = await startMutation.run(leadId);
    if (!res) {
      toast.error(startMutation.error || "Could not start a WhatsApp conversation with this lead.");
      return;
    }
    reload();
  }

  async function send() {
    const text = draft.trim();
    if (!text || sendMutation.busy || !data) return;
    const message = await sendMutation.run(leadId, text);
    if (!message) {
      toast.error("Could not send that message on WhatsApp.");
      return;
    }
    setData({ ...data, human_takeover: true, messages: [...data.messages, message] });
    setDraft("");
  }

  async function resumeAi() {
    if (!data) return;
    const res = await resumeMutation.run(leadId);
    if (!res) return;
    setData({ ...data, human_takeover: false });
    toast.success("Handed this conversation back to the AI planner.");
  }

  async function generateProposals() {
    const res = await proposalsMutation.run(leadId);
    if (!res) {
      toast.error("Couldn't generate proposals — make sure a flight or hotel search has run for this lead.");
      return;
    }
    setProposals(res.proposals);
  }

  async function sendProposal(index: number) {
    const proposal = proposals?.[index];
    if (!proposal || !data) return;
    setSendingProposal(index);
    try {
      const message = await sendProposalMutation.run(leadId, destination || "your trip", proposal);
      if (!message) {
        toast.error("Could not send that proposal on WhatsApp.");
        return;
      }
      setData({ ...data, human_takeover: true, messages: [...data.messages, message] });
      toast.success(`Sent "${proposal.title}" as a link to the traveller.`);
      setPreviewProposal(null);
    } finally {
      setSendingProposal(null);
    }
  }

  async function sendAllProposals() {
    if (!proposals || !data) return;
    const message = await sendAllProposalsMutation.run(leadId, destination || "your trip", proposals);
    if (!message) {
      toast.error("Could not send those proposals on WhatsApp.");
      return;
    }
    setData({ ...data, human_takeover: true, messages: [...data.messages, message] });
    toast.success(`Sent all ${proposals.length} options as links to the traveller.`);
  }

  return (
    <section aria-labelledby="lead-whatsapp" className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id="lead-whatsapp" className="flex items-center gap-2 text-sm font-semibold">
            <MessageCircle className="h-4 w-4 text-success" aria-hidden />
            {data ? data.contact_name || leadPhone : "WhatsApp conversation"}
            <span className="inline-flex h-1.5 w-1.5 rounded-full bg-success" title="Live" aria-hidden />
          </h3>
          {data && (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 pl-6 text-[11px] text-muted">
              <span className="tabular-nums">{leadPhone}</span>
              <span aria-hidden>·</span>
              <span>
                Active <RelativeTime iso={data.last_inbound_at} />
              </span>
            </p>
          )}
        </div>
        {data?.human_takeover && (
          <Button size="sm" variant="ghost" icon={RotateCcw} loading={resumeMutation.busy} onClick={resumeAi}>
            Resume AI
          </Button>
        )}
      </div>

      {errorStatus === 404 && !data ? (
        <div className="rounded-xl border border-dashed border-border bg-background p-4 text-center">
          <p className="text-xs text-muted">
            {leadPhone
              ? `No WhatsApp conversation with this lead yet — start one using ${leadPhone}.`
              : "This lead has no phone number on file, so a WhatsApp conversation can't be started."}
          </p>
          {leadPhone && (
            <Button size="sm" className="mt-3" icon={MessageCircle} loading={startMutation.busy} onClick={startConversation}>
              Start WhatsApp conversation
            </Button>
          )}
        </div>
      ) : error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <Skeleton className="h-32 w-full rounded-xl" />
      ) : (
        <>
          <div className="flex gap-1 text-xs">
            <button
              type="button"
              onClick={() => setWaTab("chat")}
              className={clsx(
                "rounded-lg px-2.5 py-1 font-medium",
                waTab === "chat" ? "bg-brand/12 text-brand" : "text-muted hover:bg-foreground/6 hover:text-foreground"
              )}
            >
              Chat
            </button>
            <button
              type="button"
              onClick={() => setWaTab("links")}
              className={clsx(
                "inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium",
                waTab === "links" ? "bg-brand/12 text-brand" : "text-muted hover:bg-foreground/6 hover:text-foreground"
              )}
            >
              <LinkIcon className="h-3 w-3" aria-hidden />
              Links &amp; files
              {links.length > 0 && <span className="tabular-nums">({links.length})</span>}
            </button>
          </div>
          {waTab === "chat" ? (
            <div className="max-h-128 min-h-50 space-y-2.5 overflow-y-auto rounded-xl border border-border bg-background p-3">
              {data.messages.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted">No messages yet.</p>
              ) : (
                data.messages.map((m) => (
                  <WhatsAppBubble key={m.id} message={m} contactName={data.contact_name} />
                ))
              )}
            </div>
          ) : (
            <div className="max-h-128 min-h-50 space-y-1.5 overflow-y-auto rounded-xl border border-border bg-background p-3">
              {links.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted">No links or files shared in this conversation yet.</p>
              ) : (
                links.map((link, i) => (
                  <a
                    key={`${link.url}-${i}`}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-foreground/6"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">{link.label}</span>
                      <span className="text-[10px] text-muted">
                        <RelativeTime iso={link.created_at} />
                      </span>
                    </span>
                    <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-brand" aria-hidden />
                  </a>
                ))
              )}
            </div>
          )}
          <div className="flex items-end gap-2">
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={data.human_takeover ? "Reply as yourself…" : "Reply to take over from the AI…"}
              rows={2}
              maxLength={4000}
              className="min-h-0 flex-1"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <Button icon={Send} loading={sendMutation.busy} disabled={!draft.trim()} onClick={send}>
              Send
            </Button>
          </div>
          {!data.human_takeover && (
            <p className="text-[11px] text-muted">
              The AI is currently replying to this traveler automatically. Sending a message here takes over the
              conversation.
            </p>
          )}

          <div className="border-t border-border pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold">AI trip proposals</p>
              <div className="flex items-center gap-2">
                {proposals && proposals.length > 1 && (
                  <Button
                    size="sm"
                    icon={Send}
                    loading={sendAllProposalsMutation.busy}
                    onClick={sendAllProposals}
                  >
                    Send all {proposals.length} as links
                  </Button>
                )}
                <Button size="sm" variant="secondary" icon={Sparkles} loading={proposalsMutation.busy} onClick={generateProposals}>
                  {proposals ? "Regenerate" : "Generate proposals"}
                </Button>
              </div>
            </div>
            {proposals && proposals.length > 1 && (
              <p className="mt-1.5 text-[11px] text-muted">
                Bundles all {proposals.length} options into one message — each clearly labeled with its category,
                title and price, so the traveller can compare and reply with their pick.
              </p>
            )}
            {!proposals && (
              <p className="mt-1.5 text-[11px] text-muted">
                Drafts 2-3 priced options (budget/comfort/premium) from this traveller&apos;s flight and hotel search —
                pick one to send as-is.
              </p>
            )}
            {proposals && (
              <ul className="mt-3 space-y-2.5">
                {proposals.map((p, i) => (
                  <li key={i} className="overflow-hidden rounded-xl border border-border bg-background">
                    <div className={clsx("h-1", TIER_ACCENT[p.label] ?? "bg-brand")} aria-hidden />
                    <div className="p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-brand">{p.label}</p>
                          <p className="text-sm font-semibold">{p.title}</p>
                        </div>
                        <p className="whitespace-nowrap text-sm font-semibold tabular-nums">
                          {formatMoney(Math.round(p.total_price * 100), p.currency)}
                        </p>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-foreground/80">{p.pitch}</p>
                      <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px] text-muted">
                        {p.flight && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-foreground/6 px-2 py-0.5">
                            <Plane className="h-3 w-3" aria-hidden /> Flight included
                          </span>
                        )}
                        {p.hotel && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-foreground/6 px-2 py-0.5">
                            <Hotel className="h-3 w-3" aria-hidden /> Hotel included
                          </span>
                        )}
                        {p.itinerary_text && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-foreground/6 px-2 py-0.5">
                            <ScrollText className="h-3 w-3" aria-hidden /> Day-by-day plan
                          </span>
                        )}
                      </div>
                      <div className="mt-2.5 flex gap-2">
                        <Button size="sm" variant="secondary" icon={Eye} onClick={() => setPreviewProposal(p)}>
                          Preview
                        </Button>
                        <Button
                          size="sm"
                          icon={Send}
                          loading={sendingProposal === i}
                          disabled={sendingProposal !== null}
                          onClick={() => sendProposal(i)}
                        >
                          Send as link
                        </Button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <ProposalPreviewModal
        proposal={previewProposal}
        destination={destination}
        busy={sendingProposal !== null}
        onClose={() => setPreviewProposal(null)}
        onSend={() => {
          if (!proposals || !previewProposal) return;
          const index = proposals.indexOf(previewProposal);
          if (index !== -1) void sendProposal(index);
        }}
      />
    </section>
  );
}

const TIER_ACCENT: Record<TripProposal["label"], string> = {
  Budget: "bg-success",
  Comfort: "bg-brand",
  Premium: "bg-accent",
};

/** Full detail view of one AI-drafted proposal tier — flight, hotel and
 * the day-by-day plan — opened from the "Preview" button so an agent can
 * check it over before sending the PDF link to the traveller. */
function ProposalPreviewModal({
  proposal,
  destination,
  busy,
  onClose,
  onSend,
}: {
  proposal: TripProposal | null;
  destination: string | null;
  busy: boolean;
  onClose: () => void;
  onSend: () => void;
}) {
  if (!proposal) return null;
  const flight = proposal.flight as Record<string, unknown> | null;
  const hotel = proposal.hotel as Record<string, unknown> | null;

  return (
    <Modal
      open
      onClose={onClose}
      title={`${proposal.title} — ${destination || "Trip"}`}
      description={proposal.pitch}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button icon={Send} loading={busy} onClick={onSend}>
            Send as link
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex items-center justify-between rounded-xl border border-brand/20 bg-brand/6 px-4 py-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-brand">{proposal.label} tier</span>
          <span className="text-lg font-bold tabular-nums text-brand">
            {formatMoney(Math.round(proposal.total_price * 100), proposal.currency)}
          </span>
        </div>

        {flight && (
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              <Plane className="h-3.5 w-3.5" aria-hidden /> Flight
            </h4>
            <div className="mt-1.5 rounded-xl border border-border bg-background p-3 text-xs">
              <p className="font-medium">{String(flight.airline ?? flight.carrier ?? "Flight")}</p>
              <p className="mt-0.5 text-muted">
                {String(flight.currency ?? "")} {String(flight.price ?? "?")}
              </p>
            </div>
          </div>
        )}

        {hotel && (
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              <Hotel className="h-3.5 w-3.5" aria-hidden /> Hotel
            </h4>
            <div className="mt-1.5 rounded-xl border border-border bg-background p-3 text-xs">
              <p className="font-medium">{String(hotel.name ?? "Hotel")}</p>
              <p className="mt-0.5 text-muted">
                {String(hotel.currency ?? "")} {String(hotel.price ?? "?")}
              </p>
            </div>
          </div>
        )}

        {proposal.itinerary_text ? (
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              <ScrollText className="h-3.5 w-3.5" aria-hidden /> Day-by-day plan
            </h4>
            <div className="mt-1.5 max-h-96 overflow-y-auto rounded-xl border border-border bg-background px-3 py-2">
              <ItineraryMarkdown markdown={proposal.itinerary_text} />
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted">No day-by-day plan was drafted for this tier.</p>
        )}

        <p className="text-[11px] text-muted">
          Sending renders this as a PDF and shares a link over WhatsApp — the full text is never dumped into the chat.
        </p>
      </div>
    </Modal>
  );
}

const URL_SPLIT_RE = /(https?:\/\/\S+)/g;

/** Turns any raw http(s) URL in a message's text into a clickable link
 * (opens in a new tab) — the AI's own itinerary-ready/proposal messages
 * only ever embed the PDF link as plain text in the content (see
 * app/platform/whatsapp_gateway.py's reply builders), so this is what
 * lets an agent actually open it from the dashboard instead of having to
 * copy/paste the raw URL. */
function linkifyContent(content: string): ReactNode[] {
  return content.split(URL_SPLIT_RE).map((part, i) =>
    part.startsWith("http://") || part.startsWith("https://") ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 break-all font-medium text-brand underline underline-offset-2 hover:text-brand-hover"
      >
        {part}
        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
      </a>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

interface ConversationLink {
  url: string;
  label: string;
  created_at: string;
}

/** Pulls every link the AI or an agent has sent in this conversation
 * (itinerary PDFs, single/bundled proposal PDFs, Stripe checkout links)
 * straight out of the message history, newest first — so an agent can
 * jump to any of them without scrolling back through the whole chat or
 * re-reading long itinerary/proposal text that's already just a link. The
 * label is whatever text sat right before the URL (same line, or the
 * nearest preceding non-empty line), stripped of list numbering/markdown
 * bold markers — covers every link-sending message in whatsapp.py/
 * agency.py without needing each one to carry separate structured data. */
function extractConversationLinks(messages: WhatsAppMessage[]): ConversationLink[] {
  const links: ConversationLink[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const lines = message.content.split("\n");
    lines.forEach((line, i) => {
      const match = line.match(/https?:\/\/\S+/);
      if (!match) return;
      const url = match[0];
      if (seen.has(url)) return;
      let label = line.slice(0, match.index).replace(/[:\s—-]+$/, "").trim();
      if (!label) {
        for (let j = i - 1; j >= 0; j--) {
          const prev = lines[j].trim();
          if (prev) {
            label = prev;
            break;
          }
        }
      }
      label = label.replace(/^\d+[.)]\s*/, "").replace(/\*/g, "").trim() || "Link";
      seen.add(url);
      links.push({ url, label, created_at: message.created_at });
    });
  }
  return links.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

function WhatsAppBubble({ message, contactName }: { message: WhatsAppMessage; contactName: string | null }) {
  const fromTraveler = message.role === "user";
  const fromAgent = message.metadata?.sent_by === "agent";
  return (
    <div className={clsx("flex", fromTraveler ? "justify-start" : "justify-end")}>
      <div
        className={clsx(
          "max-w-[80%] rounded-2xl px-3 py-2 text-xs leading-relaxed",
          fromTraveler ? "bg-foreground/6 text-foreground" : "bg-brand/12 text-foreground"
        )}
      >
        <p className="whitespace-pre-line">{linkifyContent(message.content)}</p>
        <p className="mt-1 flex items-center gap-1 text-[10px] text-muted">
          {!fromTraveler && (fromAgent ? <UserRound className="h-3 w-3" aria-hidden /> : <Bot className="h-3 w-3" aria-hidden />)}
          {fromTraveler ? contactName || "Traveller" : fromAgent ? "You" : "AI"} · <RelativeTime iso={message.created_at} />
        </p>
      </div>
    </div>
  );
}

function ContactCard({ lead, onPhoneSaved }: { lead: LeadDetail; onPhoneSaved: (lead: LeadDetail) => void }) {
  const mail = mailtoHref(lead.email, lead.last_destination ? `Your trip to ${lead.last_destination}` : undefined);
  const tel = telHref(lead.phone);
  const wa = whatsappHref(lead.phone);
  const [editingPhone, setEditingPhone] = useState(false);
  return (
    <div className="rounded-2xl border border-brand/20 bg-linear-to-br from-brand/7 to-accent/6 p-4">
      <div className="flex items-start gap-3">
        <Avatar name={lead.name} className="h-11 w-11 text-sm" />
        <div className="min-w-0 flex-1 space-y-1 text-xs">
          <p className="truncate text-sm font-semibold">{lead.name}</p>
          {lead.email ? (
            <a href={`mailto:${lead.email}`} className="flex min-w-0 items-center gap-1.5 text-foreground/80 hover:text-brand">
              <Mail className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
              <span className="truncate">{lead.email}</span>
            </a>
          ) : (
            <p className="flex items-center gap-1.5 text-muted">
              <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden />
              No email shared
            </p>
          )}
          {editingPhone ? (
            <PhoneEditor lead={lead} onDone={(updated) => { setEditingPhone(false); if (updated) onPhoneSaved(updated); }} />
          ) : lead.phone ? (
            <div className="flex items-center gap-1.5">
              <a href={tel ?? undefined} className="flex min-w-0 items-center gap-1.5 text-foreground/80 hover:text-brand">
                <Phone className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                <span className="tabular-nums">{lead.phone}</span>
              </a>
              <button
                type="button"
                onClick={() => setEditingPhone(true)}
                className="text-muted transition hover:text-brand"
                title="Edit phone number"
              >
                <Pencil className="h-3 w-3" aria-hidden />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setEditingPhone(true)}
              className="flex items-center gap-1.5 text-muted transition hover:text-brand"
            >
              <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden />
              Add a phone number
            </button>
          )}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <ButtonLink
          href={mail ?? "#"}
          size="sm"
          icon={Mail}
          disabled={!mail}
          title={mail ? `Email ${lead.email}` : "No email address"}
        >
          Email
        </ButtonLink>
        <ButtonLink
          href={tel ?? "#"}
          size="sm"
          icon={Phone}
          disabled={!tel}
          title={tel ? `Call ${lead.phone}` : "No phone number"}
        >
          Call
        </ButtonLink>
        <ButtonLink
          href={wa ?? "#"}
          size="sm"
          icon={MessageCircle}
          newTab
          disabled={!wa}
          title={wa ? "Message on WhatsApp (needs the number in international format)" : "No phone number"}
        >
          WhatsApp
        </ButtonLink>
      </div>
    </div>
  );
}

function PhoneEditor({ lead, onDone }: { lead: LeadDetail; onDone: (updated: LeadDetail | null) => void }) {
  // A number captured before country codes were required (e.g. a bare
  // "0545440637") isn't valid E.164 — PhoneInput tries to auto-recover it
  // using defaultCountry as a hint (e.g. "0545440637" + AE resolves to
  // "+971545440637") and reports the fix back through onChange, so `value`
  // below picks it up automatically instead of needing the field re-typed
  // from scratch.
  const savedIsValid = Boolean(lead.phone) && isValidPhone(lead.phone ?? "");
  const [value, setValue] = useState(lead.phone ?? "");
  const mutation = useMutation(updateLeadWithToast);
  const valid = value.trim() ? isValidPhone(value) : false;

  async function save() {
    if (!valid || mutation.busy) return;
    const updated = await mutation.run(lead.id, { phone: value.trim() });
    if (updated) {
      toast.success("Phone number saved.");
      onDone(updated);
    }
  }

  return (
    <div className="space-y-1.5 pt-0.5">
      {!savedIsValid && lead.phone && (
        <p className="text-[11px] text-muted">
          Was saved as <span className="tabular-nums">{lead.phone}</span> — missing a country code, so WhatsApp
          sends to it failed. Confirm the number below and save.
        </p>
      )}
      <PhoneInput value={value} onChange={setValue} error={Boolean(value.trim()) && !valid} />
      <div className="flex items-center gap-2">
        <Button size="sm" icon={Save} loading={mutation.busy} disabled={!valid} onClick={save}>
          Save
        </Button>
        <Button variant="ghost" size="sm" icon={X} disabled={mutation.busy} onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function NotesEditor({
  leadId,
  saved,
  onSaved,
  onCancel,
}: {
  leadId: number;
  saved: string;
  onSaved: (lead: LeadDetail) => void;
  /** Collapses the editor back out of view — from the "Notes" toggle
   * button next to Pipeline status (see LeadDrawerContent). Warns first if
   * there's an unsaved draft rather than silently discarding it. */
  onCancel: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(saved);
  const mutation = useMutation(updateLeadWithToast);
  const trimmed = draft.trim();
  const dirty = trimmed !== saved.trim();
  const tooLong = trimmed.length > NOTES_MAX;
  const tooLongMessage = tooLong
    ? `Notes can be at most ${NOTES_MAX.toLocaleString("en-US")} characters.`
    : null;

  async function save() {
    if (!dirty || tooLong || mutation.busy) return;
    const updated = await mutation.run(leadId, { notes: trimmed });
    if (updated) {
      setDraft(updated.notes ?? "");
      onSaved(updated);
      toast.success("Notes saved.");
    }
  }

  function cancel() {
    if (dirty && !confirm("Discard your unsaved notes?")) return;
    onCancel();
  }

  return (
    <div>
      <Field
        label={
          <span className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <NotebookPen className="h-3.5 w-3.5 text-muted" aria-hidden />
              Notes
            </span>
            <button
              type="button"
              onClick={cancel}
              aria-label="Close notes"
              className="rounded-md p-0.5 text-muted transition hover:bg-foreground/6 hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        }
        htmlFor={id}
        error={tooLongMessage}
        hint="Visible to your team only. Package enquiries include the traveller's message here."
      >
        <Textarea
          id={id}
          value={draft}
          rows={6}
          error={tooLongMessage}
          placeholder="Add call notes, quotes sent, preferences…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void save();
            }
          }}
          className="min-h-35 resize-y leading-relaxed"
        />
      </Field>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className={clsx("text-[11px] tabular-nums", tooLong ? "font-semibold text-danger" : "text-muted")}>
          {trimmed.length.toLocaleString("en-US")} / {NOTES_MAX.toLocaleString("en-US")}
        </span>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => setDraft(saved)} disabled={mutation.busy}>
              Discard
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={cancel} disabled={mutation.busy}>
            Cancel
          </Button>
          <Button size="sm" icon={Save} loading={mutation.busy} disabled={!dirty || tooLong} onClick={save}>
            Save notes
          </Button>
        </div>
      </div>
    </div>
  );
}

function PlanCard({ plan }: { plan: LeadPlan }) {
  const tr = plan.trip_request;
  const dates = tripDateRange(tr?.start_date, tr?.end_date);
  const duration = tr?.duration_days ? `${tr.duration_days} day${tr.duration_days === 1 ? "" : "s"}` : null;
  const travellers = travellersLabel(tr?.adults);
  const budget =
    typeof tr?.budget === "number" && tr.budget > 0 ? formatPrice(tr.budget, tr.home_currency || "USD") : null;

  const facts = [
    { label: "Dates", value: dates ?? duration, wide: true },
    { label: "Travellers", value: travellers },
    { label: "Budget", value: budget },
  ];

  return (
    <li className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
              <span className="truncate">{tripDestination(tr)}</span>
            </p>
            <p className="mt-0.5 text-[11px] text-muted">
              Planned <RelativeTime iso={plan.created_at} />
              {tr?.origin ? ` · from ${tr.origin}` : ""}
            </p>
          </div>
          <PlanStatusBadge status={plan.status} />
        </div>

        <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {facts.map((f) => (
            <div key={f.label} className={clsx("rounded-lg bg-foreground/4 px-2.5 py-2", f.wide && "col-span-2")}>
              <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted">{f.label}</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {f.value ?? <span className="text-muted">—</span>}
                {f.label === "Dates" && tr?.dates_assumed && (
                  <span className="ml-1 font-normal text-muted">(flexible)</span>
                )}
              </dd>
            </div>
          ))}
        </dl>

        {plan.query && (
          <div className="mt-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Original request</p>
            <p className="mt-1 whitespace-pre-line rounded-lg border-l-2 border-brand/40 bg-foreground/4 px-3 py-2 text-xs leading-relaxed text-foreground/80">
              {plan.query}
            </p>
          </div>
        )}
      </div>

      <ItineraryPreview
        itinerary={plan.itinerary}
        pdfUrl={plan.pdf_url}
        label={tripDestination(tr)}
        failed={plan.status === "failed"}
      />
    </li>
  );
}

function DrawerSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <Skeleton className="h-36 w-full rounded-2xl" />
      <div className="space-y-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-10 w-full rounded-xl" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-36 w-full rounded-xl" />
      </div>
      <Skeleton className="h-44 w-full rounded-2xl" />
    </div>
  );
}
