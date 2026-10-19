"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Copy, FileText, Globe, Mail, MapPin, MessageCircle, Plus, Send, Sparkles, UserRound } from "lucide-react";
import {
  Badge, Button, Card, EmptyState, ErrorNotice, PageHeader, Skeleton, Tabs, type BadgeTone,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ListSearchSortBar, Pagination, RelativeTime } from "@/components/agency/insights/shared";
import { SendModal } from "@/components/agency/proposals/SendModal";
import { agencyApi, type GeneratedTripPlan, type ListSort, type TripPlanListItem } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate, formatPrice } from "@/lib/format";
import { getSiteUrl } from "@/lib/siteUrl";

const PAGE_SIZE = 5;

const STATUS_TONE: Record<GeneratedTripPlan["status"], BadgeTone> = {
  completed: "success",
  awaiting_human: "warning",
  pending: "neutral",
  failed: "danger",
};

const STATUS_LABEL: Record<GeneratedTripPlan["status"], string> = {
  completed: "Completed",
  awaiting_human: "Awaiting traveler",
  pending: "In progress",
  failed: "Failed",
};

/** How a trip plan was built — shown as a badge on every row so an agency
 * can tell at a glance which were hand-built, which came from the quick
 * one-shot "Generate with AI" form, and which came from a full back-and-
 * forth with the live AI chat planner. */
const SOURCE_META: Record<TripPlanListItem["source"], { label: string; tone: BadgeTone }> = {
  manual: { label: "Custom", tone: "neutral" },
  ai: { label: "AI-drafted", tone: "success" },
  ai_chat: { label: "AI Chat Planner", tone: "brand" },
};

function TripPlanRow({
  plan, onSend,
}: {
  plan: TripPlanListItem;
  onSend: (plan: TripPlanListItem, kind: "email" | "whatsapp") => void;
}) {
  function copyLink(e: React.MouseEvent) {
    e.preventDefault();
    const url = `${getSiteUrl()}/tp/${plan.share_token}`;
    navigator.clipboard.writeText(url).then(
      () => toast.success("Share link copied."),
      () => toast.error("Could not copy the link.")
    );
  }

  return (
    <Card>
      <Link href={`/agency/trip-plans/${plan.id}`} className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {plan.is_template && <Badge tone="brand">Template</Badge>}
            <Badge tone={SOURCE_META[plan.source].tone}>{SOURCE_META[plan.source].label}</Badge>
            <p className="truncate text-sm font-semibold hover:text-brand">{plan.title}</p>
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {plan.origin ? `${plan.origin} → ` : ""}
            {plan.destination || "No destination set"}
            {plan.start_date && <span>· {formatDate(plan.start_date)}</span>}
          </p>
        </div>
        <div className="shrink-0 text-right">
          {plan.total_price != null && (
            <p className="text-base font-bold tabular-nums">{formatPrice(plan.total_price, plan.currency)}</p>
          )}
          <RelativeTime iso={plan.updated_at} className="text-xs text-muted" />
        </div>
      </Link>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
        <span className="flex items-center gap-1.5 text-muted">
          <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {plan.lead_name || "No lead linked"}
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onSend(plan, "email")}
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Email
          </button>
          <button
            type="button"
            onClick={() => onSend(plan, "whatsapp")}
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden />
            WhatsApp
          </button>
          <button type="button" onClick={copyLink} className="flex items-center gap-1.5 font-semibold text-brand hover:underline">
            <Copy className="h-3.5 w-3.5" aria-hidden />
            Copy link
          </button>
          <Link href={`/agency/trip-plans/${plan.id}`} className="flex items-center gap-1.5 font-semibold text-brand hover:underline">
            Open
          </Link>
        </div>
      </div>
    </Card>
  );
}

function FollowUpSummary({ plan }: { plan: GeneratedTripPlan }) {
  if (plan.followups_total === 0) return null;
  const bits = [];
  if (plan.followups_email) bits.push(`${plan.followups_email} email${plan.followups_email !== 1 ? "s" : ""}`);
  if (plan.followups_whatsapp) bits.push(`${plan.followups_whatsapp} WhatsApp`);
  return (
    <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
      <Send className="h-3 w-3 shrink-0" aria-hidden />
      Followed up {plan.followups_total}× ({bits.join(", ")})
      {plan.last_followup_at && (
        <>
          {" · "}
          <RelativeTime iso={plan.last_followup_at} />
        </>
      )}
    </p>
  );
}

function GeneratedTripPlanRow({
  plan, onFollowUp,
}: {
  plan: GeneratedTripPlan;
  onFollowUp: (plan: GeneratedTripPlan, kind: "email" | "whatsapp") => void;
}) {
  const req = plan.trip_request;
  const destination = req?.destination || "No destination yet";
  const dateRange = req?.start_date && req?.end_date ? `${formatDate(req.start_date)} – ${formatDate(req.end_date)}` : null;

  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Badge tone={STATUS_TONE[plan.status]}>{STATUS_LABEL[plan.status]}</Badge>
            <p className="truncate text-sm font-semibold">{plan.thread_title || destination}</p>
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {destination}
            {dateRange && <span>· {dateRange}</span>}
            {req?.adults ? <span>· {req.adults} traveler{req.adults !== 1 ? "s" : ""}</span> : null}
          </p>
          <p className="mt-1 truncate text-xs text-muted" title={plan.query}>
            &ldquo;{plan.query}&rdquo;
          </p>
          <FollowUpSummary plan={plan} />
        </div>
        <div className="shrink-0 text-right">
          <RelativeTime iso={plan.created_at} className="text-xs text-muted" />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
        <span className="flex items-center gap-1.5 text-muted">
          <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {plan.lead_id ? (
            <Link href={`/agency/leads?lead=${plan.lead_id}`} className="font-medium hover:text-brand">
              {plan.lead_name || "View lead"}
            </Link>
          ) : (
            <span>Not linked to a lead yet</span>
          )}
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onFollowUp(plan, "email")}
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Follow up by email
          </button>
          <button
            type="button"
            onClick={() => onFollowUp(plan, "whatsapp")}
            className="flex items-center gap-1.5 font-semibold text-brand hover:underline"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden />
            Follow up on WhatsApp
          </button>
          {plan.pdf_url && (
            <a href={plan.pdf_url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 font-semibold text-brand hover:underline">
              <FileText className="h-3.5 w-3.5" aria-hidden />
              View PDF
            </a>
          )}
        </div>
      </div>
    </Card>
  );
}

function MyTripPlansTab({ search, sort }: { search: string; sort: ListSort }) {
  const [offset, setOffset] = useState(0);
  const [sendTarget, setSendTarget] = useState<{ plan: TripPlanListItem; kind: "email" | "whatsapp" } | null>(null);

  const leadsQuery = useApi(() => agencyApi.leads({ limit: 100 }), []);
  const { data, error, loading, reload } = useApi(
    () => agencyApi.tripPlans.list({ search: search || undefined, sort, limit: PAGE_SIZE, offset }),
    [search, sort, offset]
  );

  useEffect(() => {
    // Resets to the first page when the search/sort criteria (owned by
    // the parent page, shared with the tab switcher's own row) change —
    // an external-state sync, not state derived from props/state alone.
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
      {!error && data && data.trip_plans.length === 0 && (
        <EmptyState
          icon={Sparkles}
          title={search ? "No trip plans match that search" : "No trip plans yet"}
          description={
            search
              ? "Try a different title, origin or destination."
              : 'Build one by hand, or generate a first draft with AI — click "New trip plan" above to start.'
          }
        />
      )}
      {!error && data && data.trip_plans.length > 0 && (
        <>
          <div className="space-y-3">
            {data.trip_plans.map((plan) => (
              <TripPlanRow
                key={plan.id}
                plan={plan}
                onSend={(p, kind) => setSendTarget({ plan: p, kind })}
              />
            ))}
          </div>
          <div className="mt-4">
            <Pagination offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} busy={loading} noun="trip plans" />
          </div>
        </>
      )}

      {sendTarget && (
        <SendModal
          open
          onClose={() => setSendTarget(null)}
          kind={sendTarget.kind}
          leads={leadsQuery.data?.leads ?? []}
          defaultLeadId={sendTarget.plan.lead_id ?? ""}
          onSend={async (value) => {
            if (sendTarget.kind === "email") {
              const res = await agencyApi.tripPlans.sendEmail(sendTarget.plan.id, { to_email: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            } else {
              const res = await agencyApi.tripPlans.sendWhatsApp(sendTarget.plan.id, { to_phone: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            }
          }}
        />
      )}
    </>
  );
}

function GeneratedTripPlansTab({ search, sort }: { search: string; sort: ListSort }) {
  const [offset, setOffset] = useState(0);
  const [followUpTarget, setFollowUpTarget] = useState<{ plan: GeneratedTripPlan; kind: "email" | "whatsapp" } | null>(null);

  const leadsQuery = useApi(() => agencyApi.leads({ limit: 100 }), []);
  const { data, error, loading, reload } = useApi(
    () => agencyApi.tripPlans.listGenerated({ search: search || undefined, sort, limit: PAGE_SIZE, offset }),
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
      {!error && data && data.generated_plans.length === 0 && (
        <EmptyState
          icon={Globe}
          title={search ? "No generated plans match that search" : "No traveler-generated plans yet"}
          description={
            search
              ? "Try a different destination or phrase."
              : "Every trip a visitor plans with your website's AI chat planner — including ones still mid-conversation — will show up here."
          }
        />
      )}
      {!error && data && data.generated_plans.length > 0 && (
        <>
          <div className="space-y-3">
            {data.generated_plans.map((plan) => (
              <GeneratedTripPlanRow key={plan.id} plan={plan} onFollowUp={(p, kind) => setFollowUpTarget({ plan: p, kind })} />
            ))}
          </div>
          <div className="mt-4">
            <Pagination offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} busy={loading} noun="plans" />
          </div>
        </>
      )}

      {followUpTarget && (
        <SendModal
          open
          onClose={() => setFollowUpTarget(null)}
          kind={followUpTarget.kind}
          leads={leadsQuery.data?.leads ?? []}
          defaultLeadId={followUpTarget.plan.lead_id ?? ""}
          onSend={async (value) => {
            const res = await agencyApi.tripPlans.sendGeneratedFollowUp(followUpTarget.plan.id, {
              channel: followUpTarget.kind,
              to_email: followUpTarget.kind === "email" ? value || null : null,
              to_phone: followUpTarget.kind === "whatsapp" ? value || null : null,
            });
            toast.success(`Sent to ${res.sent_to}.`);
            reload();
          }}
        />
      )}
    </>
  );
}

export default function AgencyTripPlansPage() {
  const [tab, setTab] = useState<"mine" | "generated">("mine");

  // Owned here (not inside each tab) so the search/sort bar can sit on
  // the same row as the tab switcher, right where it visually applies —
  // each tab still keeps its own independent search/sort, just lifted up
  // one level so both can render side by side.
  const [mineSearch, setMineSearch] = useState("");
  const [mineSort, setMineSort] = useState<ListSort>("recent");
  const [generatedSearch, setGeneratedSearch] = useState("");
  const [generatedSort, setGeneratedSort] = useState<ListSort>("recent");

  return (
    <div>
      <PageHeader
        title="Trip plans"
        description="Structured itineraries your team has built or drafted with AI, plus every plan a traveler has generated on your own website."
        actions={
          <Link href="/agency/trip-plans/new">
            <Button icon={Plus}>New trip plan</Button>
          </Link>
        }
      />

      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: "mine", label: "My trip plans" },
            { value: "generated", label: "Generated via website" },
          ]}
        />
        <div className="w-full lg:max-w-xl lg:flex-1">
          {tab === "mine" ? (
            <ListSearchSortBar
              search={mineSearch}
              onSearchChange={setMineSearch}
              sort={mineSort}
              onSortChange={setMineSort}
              searchPlaceholder="Search trip plans by title, origin or destination…"
              className="mb-0"
            />
          ) : (
            <ListSearchSortBar
              search={generatedSearch}
              onSearchChange={setGeneratedSearch}
              sort={generatedSort}
              onSortChange={setGeneratedSort}
              searchPlaceholder="Search by what the traveler typed, or destination…"
              sortOptions={["recent", "oldest"]}
              className="mb-0"
            />
          )}
        </div>
      </div>

      {tab === "mine" ? (
        <MyTripPlansTab search={mineSearch} sort={mineSort} />
      ) : (
        <GeneratedTripPlansTab search={generatedSearch} sort={generatedSort} />
      )}
    </div>
  );
}
