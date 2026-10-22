"use client";

import { useState } from "react";
import Link from "next/link";
import { MessageSquareText, Star, UserRound } from "lucide-react";
import { Card, EmptyState, ErrorNotice, PageHeader, Skeleton } from "@/components/ui";
import { Pagination, RelativeTime } from "@/components/agency/insights/shared";
import { agencyApi, type FeedbackEntry } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { useWhatsAppRealtime } from "@/lib/whatsappRealtime";

const PAGE_SIZE = 20;

function Stars({ rating }: { rating: number | null }) {
  if (rating == null) {
    return <span className="text-xs text-muted">No rating given</span>;
  }
  return (
    <div className="flex items-center gap-0.5" aria-label={`${rating} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star
          key={i}
          className={i < rating ? "h-4 w-4 fill-warning text-warning" : "h-4 w-4 text-border"}
        />
      ))}
    </div>
  );
}

function SummaryCards({ total, ratedCount, average }: { total: number; ratedCount: number; average: number | null }) {
  return (
    <div className="mb-6 grid gap-4 sm:grid-cols-3">
      <Card>
        <p className="text-xs font-semibold text-muted">Average rating</p>
        <div className="mt-2 flex items-baseline gap-2">
          <p className="text-2xl font-bold tabular-nums">{average != null ? average.toFixed(1) : "—"}</p>
          {average != null && <Stars rating={Math.round(average)} />}
        </div>
      </Card>
      <Card>
        <p className="text-xs font-semibold text-muted">Rated responses</p>
        <p className="mt-2 text-2xl font-bold tabular-nums">{ratedCount}</p>
      </Card>
      <Card>
        <p className="text-xs font-semibold text-muted">Total responses</p>
        <p className="mt-2 text-2xl font-bold tabular-nums">{total}</p>
      </Card>
    </div>
  );
}

function FeedbackRow({ entry }: { entry: FeedbackEntry }) {
  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Stars rating={entry.rating} />
          {entry.comment && <p className="mt-2 text-sm leading-relaxed">{entry.comment}</p>}
        </div>
        <RelativeTime iso={entry.created_at} className="shrink-0 text-xs text-muted" />
      </div>
      <div className="mt-3 flex items-center gap-1.5 border-t border-border pt-3 text-xs text-muted">
        <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {entry.lead_id ? (
          <Link href={`/agency/leads?lead=${entry.lead_id}`} className="font-medium hover:text-brand">
            {entry.lead_name || "View lead"}
          </Link>
        ) : (
          <span>{entry.lead_name || "Deleted lead"}</span>
        )}
      </div>
    </Card>
  );
}

export default function AgencyFeedbackPage() {
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useApi(() => agencyApi.feedback({ limit: PAGE_SIZE, offset }), [offset]);
  // A new response arrives live: show it without a manual refresh.
  useWhatsAppRealtime((event) => {
    if (event.type === "whatsapp_feedback") reload();
  });

  return (
    <div>
      <PageHeader
        title="Feedback"
        description="Ratings and comments travelers leave at the end of a WhatsApp conversation."
      />

      {error ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Card key={i}>
                <Skeleton className="h-3 w-24" />
                <Skeleton className="mt-2 h-7 w-16" />
              </Card>
            ))}
          </div>
          {[0, 1, 2].map((i) => (
            <Card key={i}>
              <Skeleton className="h-4 w-32" />
              <Skeleton className="mt-2 h-3 w-full" />
            </Card>
          ))}
        </div>
      ) : (
        <>
          <SummaryCards total={data.total} ratedCount={data.rated_count} average={data.average_rating} />

          {data.feedback.length === 0 ? (
            <EmptyState
              icon={MessageSquareText}
              title="No feedback yet"
              description="Once a WhatsApp conversation wraps up, travelers are asked for a quick rating and comment — it'll show up here."
            />
          ) : (
            <div className="space-y-3">
              {data.feedback.map((entry) => (
                <FeedbackRow key={entry.id} entry={entry} />
              ))}
            </div>
          )}

          <div className="mt-4">
            <Pagination offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} busy={loading} noun="responses" />
          </div>
        </>
      )}
    </div>
  );
}
