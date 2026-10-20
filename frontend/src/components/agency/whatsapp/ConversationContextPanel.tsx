"use client";

import { useState } from "react";
import clsx from "clsx";
import { Bookmark, ExternalLink, FileText, Link as LinkIcon, Send, Sparkles, X } from "lucide-react";
import { Avatar, Badge, Button, CopyButton, ErrorNotice, Skeleton, Tabs } from "@/components/ui";
import { LeadStatusBadge } from "@/components/dashboard/status";
import { toast } from "@/components/ui/toast";
import { presence } from "@/components/agency/whatsapp/presence";
import { PlanCard } from "@/components/agency/insights/LeadDrawer";
import { RelativeTime } from "@/components/agency/insights/shared";
import { ProposalTierCard } from "@/components/agency/proposals/ProposalTierCard";
import { agencyApi, type TripProposal } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useApi, useMutation } from "@/lib/useApi";

export type PanelTab = "profile" | "plans" | "proposals" | "files";

/** The side panel of the WhatsApp Leads page: everything the agency has for this
 * customer next to the chat — their AI plans and itineraries (with PDFs), the AI
 * proposal generator, and every file and link already sent. */
export function ConversationContextPanel({
  conversationId,
  leadId,
  tab,
  onTab,
  onClose,
  onChatChanged,
  refreshKey,
}: {
  conversationId: number;
  leadId: number | null;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onClose: () => void;
  /** A proposal was sent into the chat: refresh the conversation. */
  onChatChanged: () => void;
  /** Bumps when a new message arrives, so the file list stays current. */
  refreshKey: number;
}) {
  const { t } = useLanguage();
  const lead = useApi(() => (leadId != null ? agencyApi.lead(leadId) : Promise.resolve(null)), [leadId]);
  const links = useApi(() => agencyApi.whatsappInboxLinks(conversationId), [conversationId, refreshKey]);

  const [proposals, setProposals] = useState<TripProposal[] | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [sending, setSending] = useState<number | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  const [saved, setSaved] = useState<Record<number, string>>({});
  const generate = useMutation(agencyApi.generateLeadProposals);
  const sendAll = useMutation(agencyApi.sendAllLeadProposals);

  const destination = lead.data?.last_destination || "";
  const plans = lead.data?.plans ?? [];
  const files = links.data?.links ?? [];

  async function generateProposals() {
    if (leadId == null) return;
    const res = await generate.run(leadId);
    if (!res) {
      toast.error(t("waInbox.proposalsNeedSearch"));
      return;
    }
    setProposals(res.proposals);
    setSaved({});
  }

  async function sendOne(index: number) {
    const proposal = proposals?.[index];
    if (!proposal || leadId == null) return;
    setSending(index);
    try {
      await agencyApi.sendLeadProposal(leadId, destination || "your trip", proposal);
      toast.success(t("waInbox.proposalSent"));
      onChatChanged();
    } catch {
      toast.error(t("waInbox.proposalSendFailed"));
    } finally {
      setSending(null);
    }
  }

  async function sendEvery() {
    if (!proposals || leadId == null) return;
    const message = await sendAll.run(leadId, destination || "your trip", proposals);
    if (!message) {
      toast.error(t("waInbox.proposalSendFailed"));
      return;
    }
    toast.success(t("waInbox.proposalSent"));
    onChatChanged();
  }

  async function saveOne(index: number) {
    const proposal = proposals?.[index];
    if (!proposal || leadId == null) return;
    setSaving(index);
    try {
      const plan = await agencyApi.saveLeadProposalTier(leadId, proposal);
      setSaved((prev) => ({ ...prev, [index]: plan.share_token }));
      toast.success(t("waInbox.proposalSaved"));
    } catch {
      toast.error(t("waInbox.actionFailed"));
    } finally {
      setSaving(null);
    }
  }

  return (
    <aside className="flex h-full min-h-0 w-full flex-col border-border bg-surface xl:w-[380px] xl:border-s" aria-label={t("waInbox.panelTitle")}>
      <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-bold">{t("waInbox.panelTitle")}</h2>
        <button onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-background" aria-label={t("waInbox.panelClose")}>
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="border-b border-border px-3 py-2">
        <Tabs<PanelTab>
          value={tab}
          onChange={onTab}
          options={[
            { value: "profile", label: t("waInbox.tabProfile") },
            { value: "plans", label: t("waInbox.tabPlans"), count: plans.length },
            { value: "proposals", label: t("waInbox.tabProposals") },
            { value: "files", label: t("waInbox.tabFiles"), count: files.length },
          ]}
        />
      </div>

      <div className="scrollbar-brand min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {tab === "profile" ? (
          <ProfileTab conversationId={conversationId} refreshKey={refreshKey} />
        ) : leadId == null ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted">{t("waInbox.noLead")}</p>
        ) : tab === "plans" ? (
          lead.error && !lead.data ? (
            <ErrorNotice message={lead.error} onRetry={lead.reload} />
          ) : !lead.data ? (
            <Skeleton className="h-40 w-full rounded-2xl" />
          ) : plans.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs leading-relaxed text-muted">{t("waInbox.plansEmpty")}</p>
          ) : (
            <ul className="space-y-3">{plans.map((plan) => <PlanCard key={plan.id} plan={plan} />)}</ul>
          )
        ) : tab === "proposals" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted">{t("waInbox.proposalsIntro")}</p>
              <div className="flex items-center gap-2">
                {proposals && proposals.length > 1 && (
                  <Button size="sm" icon={Send} loading={sendAll.busy} onClick={sendEvery}>
                    {t("waInbox.sendAll")}
                  </Button>
                )}
                <Button size="sm" variant="secondary" icon={Sparkles} loading={generate.busy} onClick={generateProposals}>
                  {proposals ? t("waInbox.regenerate") : t("waInbox.generate")}
                </Button>
              </div>
            </div>
            {proposals && (
              <ul className="space-y-2.5">
                {proposals.map((p, i) => (
                  <ProposalTierCard
                    key={i}
                    proposal={p}
                    destination={destination}
                    expanded={expanded === i}
                    onToggleExpand={() => setExpanded(expanded === i ? null : i)}
                    savedShareToken={saved[i]}
                    actions={
                      <>
                        {!saved[i] && (
                          <Button size="sm" variant="secondary" icon={Bookmark} loading={saving === i} disabled={saving !== null} onClick={() => saveOne(i)}>
                            {t("waInbox.saveAsPlan")}
                          </Button>
                        )}
                        <Button size="sm" icon={Send} loading={sending === i} disabled={sending !== null} onClick={() => sendOne(i)}>
                          {t("waInbox.sendAsLink")}
                        </Button>
                      </>
                    }
                  />
                ))}
              </ul>
            )}
          </>
        ) : links.error && !links.data ? (
          <ErrorNotice message={links.error} onRetry={links.reload} />
        ) : !links.data ? (
          <Skeleton className="h-24 w-full rounded-2xl" />
        ) : files.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted">{t("waInbox.filesEmpty")}</p>
        ) : (
          <ul className="space-y-1.5">
            {files.map((f) => (
              <li key={f.url}>
                <a
                  href={f.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-3 rounded-xl border border-border bg-background px-3 py-2.5 text-xs transition hover:border-brand/40"
                >
                  <span className={clsx("grid h-9 w-9 shrink-0 place-items-center rounded-lg", f.is_pdf ? "bg-danger/10 text-danger" : "bg-brand/10 text-brand")}>
                    {f.is_pdf ? <FileText className="h-4 w-4" /> : <LinkIcon className="h-4 w-4" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-foreground">{f.label}</span>
                    <span className="text-[10px] text-muted"><RelativeTime iso={f.created_at} /></span>
                  </span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}


function ProfileTab({ conversationId, refreshKey }: { conversationId: number; refreshKey: number }) {
  const { t, locale } = useLanguage();
  const code = locale === "ar" ? "ar" : "en";
  const profile = useApi(() => agencyApi.whatsappInboxProfile(conversationId), [conversationId, refreshKey]);
  const history = useApi(() => agencyApi.whatsappInboxHistory(conversationId), [conversationId, refreshKey]);
  const p = profile.data;
  if (profile.error && !p) return <ErrorNotice message={profile.error} onRetry={profile.reload} />;
  if (!p) return <Skeleton className="h-64 w-full rounded-2xl" />;

  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(code, { year: "numeric", month: "short", day: "numeric" }) : "—");
  const pres = presence(p.last_inbound_at, code);
  const lastActive = pres ? (pres.online ? t("waInbox.activeNow") : pres.when) : "—";

  const rows: { label: string; value: React.ReactNode }[] = [
    { label: t("waInbox.pfLastActive"), value: <span className={pres?.online ? "font-semibold text-success" : ""}>{lastActive}</span> },
    { label: t("waInbox.pfFirstMessage"), value: date(p.first_contact_at) },
    { label: t("waInbox.pfLeadSince"), value: date(p.lead_since) },
    { label: t("waInbox.pfSource"), value: (p.source ?? "whatsapp").replace(/_/g, " ") },
    { label: t("waInbox.pfLanguage"), value: p.language === "ar" ? "العربية" : "English" },
    { label: t("waInbox.pfFromCustomer"), value: p.from_customer },
    { label: t("waInbox.pfToCustomer"), value: p.to_customer },
    { label: t("waInbox.pfAssigned"), value: p.assigned_to ?? t("waInbox.pfUnassigned") },
    { label: t("waInbox.pfFollowUps"), value: p.marketing_opt_out ? <Badge tone="danger">{t("waInbox.pfOptedOut")}</Badge> : <Badge tone="success">{t("waInbox.pfAllowed")}</Badge> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Avatar name={p.name || t("waInbox.customer")} className="h-14 w-14 text-lg" />
        <div className="min-w-0">
          <p className="truncate text-base font-bold">{p.name || t("waInbox.customer")}</p>
          <LeadStatusBadge status={p.lead_status} />
        </div>
      </div>

      <div className="space-y-1.5 rounded-xl border border-border bg-background p-3 text-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("waInbox.pfNumber")}</p>
            <p className="truncate tabular-nums" dir="ltr">+{p.wa_id}</p>
          </div>
          <CopyButton value={`+${p.wa_id}`} label={t("waInbox.pfCopy")} />
        </div>
        {p.email && (
          <div className="flex items-center justify-between gap-2 border-t border-border pt-1.5">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("waInbox.pfEmail")}</p>
              <p className="truncate">{p.email}</p>
            </div>
            <CopyButton value={p.email} label={t("waInbox.pfCopy")} />
          </div>
        )}
      </div>

      <dl className="divide-y divide-border rounded-xl border border-border text-xs">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted">{r.label}</dt>
            <dd className="text-end font-medium tabular-nums">{r.value}</dd>
          </div>
        ))}
      </dl>

      {p.trips.length > 0 && (
        <div>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">{t("waInbox.pfTrips")}</p>
          <div className="flex flex-wrap gap-1.5">
            {p.trips.map((trip) => (
              <Badge key={trip.public_ref} tone="info">{trip.public_ref}{trip.destination ? ` · ${trip.destination}` : ""}</Badge>
            ))}
          </div>
        </div>
      )}

      {p.notes && (
        <div>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">{t("waInbox.pfNotes")}</p>
          <p className="whitespace-pre-line rounded-lg bg-foreground/4 px-3 py-2 text-xs">{p.notes}</p>
        </div>
      )}

      <div>
        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">{t("waInbox.pfActivity")}</p>
        {history.data && history.data.events.length > 0 ? (
          <ul className="space-y-1.5 text-xs text-muted">
            {history.data.events.map((e, i) => (
              <li key={i} className="rounded-lg bg-foreground/4 px-2.5 py-1.5">
                <span className="font-semibold text-foreground">{e.kind}</span>: {e.from_value ?? "—"} → {e.to_value ?? "—"}
                {e.reason ? ` (${e.reason})` : ""}
                <span className="block text-[10px]">{new Date(e.created_at).toLocaleString(code)} · {e.actor}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted">{t("waInbox.historyEmpty")}</p>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-muted">{t("waInbox.presenceNote")}</p>
    </div>
  );
}
