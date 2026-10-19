"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Copy, FileText, Mail, MessageCircle, Plus, Send, Sparkles, UserRound } from "lucide-react";
import {
  Badge, Button, Card, EmptyState, ErrorNotice, PageHeader, Skeleton, Tabs, type BadgeTone,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ListSearchSortBar, Pagination, RelativeTime } from "@/components/agency/insights/shared";
import { SendModal } from "@/components/agency/proposals/SendModal";
import { AiProposalGeneratorModal } from "@/components/agency/proposals/AiProposalGeneratorModal";
import { agencyApi, type CustomProposalListItem, type ListSort, type SentProposal } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatPrice } from "@/lib/format";
import { getSiteUrl } from "@/lib/siteUrl";

const PAGE_SIZE = 5;

const LABEL_TONE: Record<string, BadgeTone> = {
  budget: "success",
  comfort: "brand",
  premium: "warning",
};

const CHANNEL_META: Record<SentProposal["channel"], { label: string; icon: typeof Mail }> = {
  email: { label: "Email", icon: Mail },
  whatsapp: { label: "WhatsApp", icon: MessageCircle },
};

function SentProposalRow({ proposal }: { proposal: SentProposal }) {
  const channel = CHANNEL_META[proposal.channel] ?? CHANNEL_META.whatsapp;
  const ChannelIcon = channel.icon;
  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Badge tone={LABEL_TONE[proposal.label.toLowerCase()] ?? "brand"}>{proposal.label}</Badge>
            <p className="truncate text-sm font-semibold">{proposal.title}</p>
          </div>
          <p className="mt-1 text-xs text-muted">{proposal.destination}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-base font-bold tabular-nums">{formatPrice(proposal.total_price, proposal.currency)}</p>
          <RelativeTime iso={proposal.created_at} className="text-xs text-muted" />
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs">
        <span className="flex items-center gap-1.5 text-muted">
          <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {proposal.lead_id ? (
            <Link href={`/agency/leads?lead=${proposal.lead_id}`} className="font-medium hover:text-brand">
              {proposal.lead_name || "View lead"}
            </Link>
          ) : (
            <span>{proposal.lead_name || "Deleted lead"}</span>
          )}
        </span>
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-muted" title={proposal.sent_to || undefined}>
            <ChannelIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {channel.label}
          </span>
          <a
            href={proposal.pdf_url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden />
            View PDF
          </a>
        </div>
      </div>
    </Card>
  );
}

function CustomProposalRow({
  proposal, onSend,
}: {
  proposal: CustomProposalListItem;
  onSend: (proposal: CustomProposalListItem, kind: "email" | "whatsapp") => void;
}) {
  function copyLink(e: React.MouseEvent) {
    e.preventDefault();
    const url = `${getSiteUrl()}/p/${proposal.share_token}`;
    navigator.clipboard.writeText(url).then(
      () => toast.success("Share link copied."),
      () => toast.error("Could not copy the link.")
    );
  }

  return (
    <Card>
      <Link href={`/agency/proposals/custom/${proposal.id}`} className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {proposal.is_template && <Badge tone="brand">Template</Badge>}
            <p className="truncate text-sm font-semibold hover:text-brand">{proposal.title}</p>
          </div>
          <p className="mt-1 text-xs text-muted">{proposal.destination || "No destination set"}</p>
        </div>
        <div className="shrink-0 text-right">
          {proposal.price != null && (
            <p className="text-base font-bold tabular-nums">{formatPrice(proposal.price, proposal.currency)}</p>
          )}
          <RelativeTime iso={proposal.updated_at} className="text-xs text-muted" />
        </div>
      </Link>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
        <span className="flex items-center gap-1.5 text-muted">
          <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {proposal.lead_name || "No lead linked"}
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onSend(proposal, "email")}
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Email
          </button>
          <button
            type="button"
            onClick={() => onSend(proposal, "whatsapp")}
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden />
            WhatsApp
          </button>
          <button type="button" onClick={copyLink} className="flex items-center gap-1.5 font-semibold text-brand hover:underline">
            <Copy className="h-3.5 w-3.5" aria-hidden />
            Copy link
          </button>
          <Link href={`/agency/proposals/custom/${proposal.id}`} className="flex items-center gap-1.5 font-semibold text-brand hover:underline">
            Open
          </Link>
        </div>
      </div>
    </Card>
  );
}

function SentProposalsTab({ search, sort }: { search: string; sort: ListSort }) {
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useApi(
    () => agencyApi.sentProposals({ search: search || undefined, sort, limit: PAGE_SIZE, offset }),
    [search, sort, offset]
  );

  useEffect(() => {
    // Resets pagination when the search/sort bar (lifted up to the parent
    // page, shared with the tab switcher's own row) changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOffset(0);
  }, [search, sort]);

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Card key={i}>
            <Skeleton className="h-4 w-32" />
            <Skeleton className="mt-2 h-3 w-48" />
          </Card>
        ))}
      </div>
    );
  }
  if (data.proposals.length === 0) {
    return (
      <EmptyState
        icon={Send}
        title={search ? "No proposals match that search" : "No proposals sent yet"}
        description={
          search
            ? "Try a different title, destination or lead name."
            : 'Click "Generate AI proposal" above, or send one from a lead\'s WhatsApp panel — it\'ll show up here with its price, destination, channel and a link to the PDF.'
        }
      />
    );
  }
  return (
    <>
      <div className="space-y-3">
        {data.proposals.map((proposal) => (
          <SentProposalRow key={proposal.id} proposal={proposal} />
        ))}
      </div>
      <div className="mt-4">
        <Pagination offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} busy={loading} noun="proposals" />
      </div>
    </>
  );
}

function CustomProposalsTab({ search, sort }: { search: string; sort: ListSort }) {
  const [offset, setOffset] = useState(0);
  const [sendTarget, setSendTarget] = useState<{ proposal: CustomProposalListItem; kind: "email" | "whatsapp" } | null>(null);

  const leadsQuery = useApi(() => agencyApi.leads({ limit: 100 }), []);
  const { data, error, loading, reload } = useApi(
    () => agencyApi.customProposals.list({ search: search || undefined, sort, limit: PAGE_SIZE, offset }),
    [search, sort, offset]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOffset(0);
  }, [search, sort]);

  return (
    <>
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!error && !data && (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Card key={i}>
              <Skeleton className="h-4 w-32" />
              <Skeleton className="mt-2 h-3 w-48" />
            </Card>
          ))}
        </div>
      )}
      {!error && data && data.proposals.length === 0 && (
        <EmptyState
          icon={Sparkles}
          title={search ? "No proposals match that search" : "No custom proposals yet"}
          description={
            search
              ? "Try a different title or destination."
              : 'Build your own priced proposal with photos, text and links — click "New proposal" above to start one, or save one as a reusable template.'
          }
        />
      )}
      {!error && data && data.proposals.length > 0 && (
        <>
          <div className="space-y-3">
            {data.proposals.map((proposal) => (
              <CustomProposalRow
                key={proposal.id}
                proposal={proposal}
                onSend={(p, kind) => setSendTarget({ proposal: p, kind })}
              />
            ))}
          </div>
          <div className="mt-4">
            <Pagination offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} busy={loading} noun="proposals" />
          </div>
        </>
      )}

      {sendTarget && (
        <SendModal
          open
          onClose={() => setSendTarget(null)}
          kind={sendTarget.kind}
          leads={leadsQuery.data?.leads ?? []}
          defaultLeadId={sendTarget.proposal.lead_id ?? ""}
          onSend={async (value) => {
            if (sendTarget.kind === "email") {
              const res = await agencyApi.customProposals.sendEmail(sendTarget.proposal.id, { to_email: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            } else {
              const res = await agencyApi.customProposals.sendWhatsApp(sendTarget.proposal.id, { to_phone: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            }
          }}
        />
      )}
    </>
  );
}

export default function AgencyProposalsPage() {
  const [tab, setTab] = useState<"sent" | "custom">("custom");
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [customSearch, setCustomSearch] = useState("");
  const [customSort, setCustomSort] = useState<ListSort>("recent");
  const [sentSearch, setSentSearch] = useState("");
  const [sentSort, setSentSort] = useState<ListSort>("recent");
  const [sentReloadKey, setSentReloadKey] = useState(0);

  return (
    <div>
      <PageHeader
        title="Proposals"
        description="Every trip proposal your team has built or sent — AI-generated or your own custom ones."
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Link href="/agency/proposals/planner" className="shrink-0" title="Chat live with the AI to search real flights and hotels, then draft priced proposals from that search">
              <Button variant="secondary" icon={Sparkles}>
                AI Proposal Chat
              </Button>
            </Link>
            <Button
              variant="secondary"
              icon={Send}
              onClick={() => setGeneratorOpen(true)}
              title="Draft priced proposals from a lead's existing flight/hotel search"
            >
              Generate for a Lead
            </Button>
            <Link href="/agency/proposals/custom/new" className="shrink-0" title="Build your own proposal by hand — photos, text and links">
              <Button icon={Plus}>New Custom Proposal</Button>
            </Link>
          </div>
        }
      />

      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: "custom", label: "My proposals" },
            { value: "sent", label: "Sent (AI-generated)" },
          ]}
        />
        <div className="w-full lg:max-w-xl lg:flex-1">
          {tab === "custom" ? (
            <ListSearchSortBar
              search={customSearch}
              onSearchChange={setCustomSearch}
              sort={customSort}
              onSortChange={setCustomSort}
              searchPlaceholder="Search proposals by title or destination…"
              className="mb-0"
            />
          ) : (
            <ListSearchSortBar
              search={sentSearch}
              onSearchChange={setSentSearch}
              sort={sentSort}
              onSortChange={setSentSort}
              searchPlaceholder="Search sent proposals by title, destination or lead…"
              sortOptions={["recent", "oldest", "price_high", "price_low", "destination"]}
              className="mb-0"
            />
          )}
        </div>
      </div>

      {tab === "custom" ? (
        <CustomProposalsTab search={customSearch} sort={customSort} />
      ) : (
        <SentProposalsTab key={sentReloadKey} search={sentSearch} sort={sentSort} />
      )}

      {generatorOpen && (
        <AiProposalGeneratorModal
          open={generatorOpen}
          onClose={() => setGeneratorOpen(false)}
          onSent={() => setSentReloadKey((k) => k + 1)}
        />
      )}
    </div>
  );
}
