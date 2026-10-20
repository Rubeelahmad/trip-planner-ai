"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { Eye, ExternalLink, FileText, History, Sparkles } from "lucide-react";
import { Badge, Button, CopyButton, EmptyState, ErrorNotice, Skeleton, Tabs } from "@/components/ui";
import { RelativeTime } from "@/components/agency/insights/shared";
import { toast } from "@/components/ui/toast";
import { agencyApi } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { getSiteUrl } from "@/lib/siteUrl";
import { useApi } from "@/lib/useApi";

type Filter = "all" | "ai" | "custom" | "templates";

interface Entry {
  key: string;
  kind: "custom" | "plan";
  id: number;
  title: string;
  destination: string;
  price: number | null;
  currency: string;
  leadName: string | null;
  source: "manual" | "ai" | "ai_chat" | null;
  isTemplate: boolean;
  shareToken: string;
  createdAt: string;
}

/** Everything the agency has created as a proposal or trip plan, newest first, with labels
 * (what it is, who it is for, template or not) and a PDF preview, next to the planner chat. */
export function PlannerHistoryPanel({ refreshKey }: { refreshKey: number }) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState<Filter>("all");
  const [previewing, setPreviewing] = useState<string | null>(null);

  const history = useApi(async () => {
    const [custom, plans] = await Promise.all([
      agencyApi.customProposals.list({ limit: 40 }),
      agencyApi.tripPlans.list({ limit: 40 }),
    ]);
    const entries: Entry[] = [
      ...custom.proposals.map((p): Entry => ({
        key: `c${p.id}`, kind: "custom", id: p.id, title: p.title, destination: p.destination, price: p.price,
        currency: p.currency, leadName: p.lead_name, source: null, isTemplate: p.is_template, shareToken: p.share_token, createdAt: p.created_at,
      })),
      ...plans.trip_plans.map((p): Entry => ({
        key: `p${p.id}`, kind: "plan", id: p.id, title: p.title, destination: p.destination, price: p.total_price,
        currency: p.currency, leadName: p.lead_name, source: p.source, isTemplate: p.is_template, shareToken: p.share_token, createdAt: p.created_at,
      })),
    ];
    return entries.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }, [refreshKey]);

  const entries = (history.data ?? []).filter((e) =>
    filter === "ai" ? e.source === "ai" || e.source === "ai_chat"
    : filter === "custom" ? e.kind === "custom"
    : filter === "templates" ? e.isTemplate
    : true
  );

  const preview = useCallback(async (e: Entry) => {
    setPreviewing(e.key);
    try {
      await (e.kind === "custom" ? agencyApi.customProposals.previewPdf(e.id) : agencyApi.tripPlans.previewPdf(e.id));
    } catch {
      toast.error(t("plannerHistory.previewFailed"));
    } finally {
      setPreviewing(null);
    }
  }, [t]);

  return (
    <aside className="hidden h-full w-[340px] shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-background xl:flex" aria-label={t("plannerHistory.title")}>
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <History className="h-4 w-4 text-brand" aria-hidden />
        <h2 className="text-sm font-bold">{t("plannerHistory.title")}</h2>
        {history.data && <span className="ms-auto text-[11px] text-muted tabular-nums">{history.data.length}</span>}
      </header>
      <div className="border-b border-border px-3 py-2">
        <Tabs<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("plannerHistory.all") },
            { value: "ai", label: t("plannerHistory.ai") },
            { value: "custom", label: t("plannerHistory.custom") },
            { value: "templates", label: t("plannerHistory.templates") },
          ]}
        />
      </div>
      <div className="scrollbar-brand min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {history.error && !history.data ? (
          <ErrorNotice message={history.error} onRetry={history.reload} />
        ) : !history.data ? (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 w-full rounded-xl" />)
        ) : entries.length === 0 ? (
          <EmptyState title={t("plannerHistory.empty")} />
        ) : (
          entries.map((e) => (
            <article key={e.key} className="rounded-xl border border-border bg-surface p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-semibold" title={e.title}>{e.title}</p>
                {e.price != null && (
                  <span className="shrink-0 text-xs font-bold tabular-nums">{e.currency} {e.price.toLocaleString()}</span>
                )}
              </div>
              <p className="mt-0.5 truncate text-xs text-muted">
                {e.destination || "—"} · <RelativeTime iso={e.createdAt} />
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <Badge tone={e.kind === "custom" ? "brand" : "info"}>
                  {e.kind === "custom" ? <FileText className="h-3 w-3" /> : <Sparkles className="h-3 w-3" />}
                  {e.kind === "custom" ? t("plannerHistory.kindCustom") : e.source === "manual" ? t("plannerHistory.kindManual") : t("plannerHistory.kindAi")}
                </Badge>
                {e.isTemplate && <Badge tone="warning">{t("plannerHistory.template")}</Badge>}
                <Badge tone={e.leadName ? "success" : "neutral"}>{e.leadName ?? t("plannerHistory.noLead")}</Badge>
              </div>
              <div className="mt-2.5 flex items-center gap-1.5">
                <Button size="sm" variant="secondary" icon={Eye} loading={previewing === e.key} onClick={() => void preview(e)}>
                  {t("plannerHistory.preview")}
                </Button>
                <Link
                  href={e.kind === "custom" ? `/agency/proposals/custom/${e.id}` : `/agency/trip-plans/${e.id}`}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-brand hover:bg-brand/10"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> {t("plannerHistory.open")}
                </Link>
                <span className="ms-auto">
                  <CopyButton value={`${getSiteUrl()}/${e.kind === "custom" ? "p" : "tp"}/${e.shareToken}`} label={t("plannerHistory.copyLink")} />
                </span>
              </div>
            </article>
          ))
        )}
      </div>
    </aside>
  );
}
