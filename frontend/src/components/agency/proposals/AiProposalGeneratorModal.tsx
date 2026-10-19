"use client";

/** The live AI proposal generator on the Proposals page — picks a lead,
 * drafts 2-3 priced tiers (budget/comfort/premium) from whatever flights
 * and hotels the AI planner already found for that lead's trip search
 * (see app/platform/proposals.py), and lets an agency send any tier by
 * email or WhatsApp. Reuses the exact same generate/send endpoints the
 * per-lead WhatsApp panel uses (LeadDrawer.tsx) — this is just a second,
 * more prominent front door into the same feature, with richer previews
 * (live flight/hotel cards instead of plain text) and an email channel
 * that panel never had. */
import { useState } from "react";
import { Bookmark, Mail, MapPin, Phone, Send, Sparkles } from "lucide-react";
import { Button, EmptyState, Field, Modal, Select, Skeleton } from "@/components/ui";
import { SendModal } from "./SendModal";
import { ProposalTierCard } from "./ProposalTierCard";
import { agencyApi, type TripProposal } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { toast } from "@/components/ui/toast";

export function AiProposalGeneratorModal({ open, onClose, onSent }: { open: boolean; onClose: () => void; onSent: () => void }) {
  const [leadId, setLeadId] = useState<number | "">("");
  const [proposals, setProposals] = useState<TripProposal[] | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [emailTarget, setEmailTarget] = useState<TripProposal | null>(null);
  const [sendingWhatsAppIndex, setSendingWhatsAppIndex] = useState<number | null>(null);
  const [sentIndexes, setSentIndexes] = useState<Record<number, "email" | "whatsapp">>({});
  const [savingTierIndex, setSavingTierIndex] = useState<number | null>(null);
  const [savedTierShareTokens, setSavedTierShareTokens] = useState<Record<number, string>>({});

  const leadsQuery = useApi(() => agencyApi.leads({ limit: 100 }), []);
  const generateMutation = useMutation(agencyApi.generateLeadProposals);
  const sendAllMutation = useMutation(agencyApi.sendAllLeadProposals);

  const leads = leadsQuery.data?.leads ?? [];
  const selectedLead = leads.find((l) => l.id === leadId) ?? null;
  const destination = selectedLead?.last_destination || "your trip";

  function reset() {
    setLeadId("");
    setProposals(null);
    setExpanded(null);
    setSentIndexes({});
    setSavedTierShareTokens({});
  }

  function handleClose() {
    reset();
    onClose();
  }

  function pickLead(value: string) {
    setLeadId(value ? Number(value) : "");
    setProposals(null);
    setExpanded(null);
    setSentIndexes({});
    setSavedTierShareTokens({});
  }

  async function saveTier(proposal: TripProposal, index: number) {
    if (!leadId) return;
    setSavingTierIndex(index);
    try {
      const plan = await agencyApi.saveLeadProposalTier(leadId, proposal);
      toast.success("Proposal saved to Trip Plans.");
      setSavedTierShareTokens((prev) => ({ ...prev, [index]: plan.share_token }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save this proposal — please try again.");
    } finally {
      setSavingTierIndex(null);
    }
  }

  async function sendWhatsApp(proposal: TripProposal, index: number) {
    if (!leadId) return;
    setSendingWhatsAppIndex(index);
    try {
      await agencyApi.sendLeadProposal(leadId, destination, proposal);
      toast.success(`Sent "${proposal.title}" as a link on WhatsApp.`);
      setSentIndexes((prev) => ({ ...prev, [index]: "whatsapp" }));
      onSent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send that proposal on WhatsApp.");
    } finally {
      setSendingWhatsAppIndex(null);
    }
  }

  async function generate() {
    if (!leadId) return;
    const res = await generateMutation.run(leadId);
    if (!res) {
      toast.error(generateMutation.error || "Couldn't generate proposals for this lead.");
      return;
    }
    if (res.proposals.length === 0) {
      toast.error("No flight or hotel options found for this lead — nothing to propose yet.");
      return;
    }
    setProposals(res.proposals);
    setSentIndexes({});
    setSavedTierShareTokens({});
  }

  async function sendAll() {
    if (!leadId || !proposals) return;
    const message = await sendAllMutation.run(leadId, destination, proposals);
    if (!message) {
      toast.error(sendAllMutation.error || "Could not send those proposals on WhatsApp.");
      return;
    }
    toast.success(`Sent all ${proposals.length} options as links on WhatsApp.`);
    setSentIndexes(Object.fromEntries(proposals.map((_, i) => [i, "whatsapp" as const])));
    onSent();
  }

  return (
    <>
      <Modal
        open={open}
        onClose={handleClose}
        title="Generate an AI proposal"
        description="Pick a lead who already has a flight or hotel search, and draft 2-3 priced options from it."
        size="lg"
        footer={<Button variant="ghost" onClick={handleClose}>Close</Button>}
      >
        <div className="space-y-4">
          <Field label="Lead" htmlFor="ai-proposal-lead" hint="Only leads with a completed search can be proposed to.">
            {leadsQuery.loading && !leadsQuery.data ? (
              <Skeleton className="h-9 w-full" />
            ) : leads.length === 0 ? (
              <p className="text-xs text-muted">No leads yet — a lead shows up here once a traveler reaches out.</p>
            ) : (
              <Select id="ai-proposal-lead" value={leadId} onChange={(e) => pickLead(e.target.value)}>
                <option value="">Choose a lead…</option>
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} — {l.email || l.phone || `no contact on file (#${l.id})`}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          {selectedLead && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {selectedLead.email || "No email on file"}
              </span>
              <span className="flex items-center gap-1.5">
                <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {selectedLead.phone || "No phone on file"}
              </span>
              {selectedLead.last_destination && (
                <span className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  {selectedLead.last_destination}
                </span>
              )}
            </div>
          )}

          {leadId !== "" && (
            <Button
              icon={Sparkles}
              loading={generateMutation.busy}
              onClick={generate}
              variant={proposals ? "secondary" : "primary"}
            >
              {proposals ? "Regenerate" : "Generate proposals"}
            </Button>
          )}

          {proposals && proposals.length > 1 && (
            <div className="flex items-center justify-between rounded-xl border border-border bg-background p-3">
              <p className="text-xs text-muted">
                Bundle all {proposals.length} options into one WhatsApp message, clearly labeled, so {selectedLead?.name || "the traveler"}{" "}
                can compare and reply with their pick.
              </p>
              <Button size="sm" icon={Send} loading={sendAllMutation.busy} onClick={sendAll}>
                Send all {proposals.length}
              </Button>
            </div>
          )}

          {proposals && (
            <ul className="space-y-3">
              {proposals.map((p, i) => {
                const sentVia = sentIndexes[i];
                return (
                  <ProposalTierCard
                    key={i}
                    proposal={p}
                    destination={destination}
                    expanded={expanded === i}
                    onToggleExpand={() => setExpanded(expanded === i ? null : i)}
                    savedShareToken={savedTierShareTokens[i]}
                    actions={
                      <>
                        {!savedTierShareTokens[i] && (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={Bookmark}
                            loading={savingTierIndex === i}
                            disabled={savingTierIndex !== null}
                            onClick={() => saveTier(p, i)}
                          >
                            Save as trip plan
                          </Button>
                        )}
                        <Button size="sm" icon={Send} onClick={() => setEmailTarget(p)}>
                          Email
                        </Button>
                        <Button
                          size="sm"
                          icon={Send}
                          loading={sendingWhatsAppIndex === i}
                          disabled={sendingWhatsAppIndex !== null}
                          onClick={() => sendWhatsApp(p, i)}
                        >
                          WhatsApp
                        </Button>
                        {sentVia && <span className="text-xs font-medium text-success">Sent via {sentVia} ✓</span>}
                      </>
                    }
                  />
                );
              })}
            </ul>
          )}

          {!proposals && leadId === "" && leads.length > 0 && (
            <EmptyState
              icon={Sparkles}
              title="Choose a lead to get started"
              description="Proposals are drafted from the flights and hotels the AI planner already found for that lead's trip search."
            />
          )}
        </div>
      </Modal>

      {emailTarget && (
        <SendModal
          open
          onClose={() => setEmailTarget(null)}
          kind="email"
          leads={leads}
          defaultLeadId={leadId || ""}
          onSend={async (value) => {
            if (!leadId) return;
            const index = proposals?.indexOf(emailTarget) ?? -1;
            const res = await agencyApi.sendLeadProposalEmail(leadId, destination, emailTarget, value || undefined);
            toast.success(`Sent to ${res.sent_to}.`);
            if (index !== -1) setSentIndexes((prev) => ({ ...prev, [index]: "email" }));
            onSent();
          }}
        />
      )}
    </>
  );
}
