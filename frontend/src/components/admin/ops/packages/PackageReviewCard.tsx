"use client";

import { useId, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import {
  Building2,
  CalendarClock,
  CalendarDays,
  Check,
  ChevronDown,
  CircleX,
  MapPin,
  MessageSquareText,
  RotateCcw,
  Trash2,
  Undo2,
} from "lucide-react";
import { Button, Card } from "@/components/ui";
import { PackageStatusBadge } from "@/components/dashboard/status";
import type { TravelPackage } from "@/lib/b2bApi";
import { formatDate, formatPrice, timeAgo } from "@/lib/format";
import { formatDateTimeFull } from "@/components/admin/ops/utils";
import PackageImage from "./PackageImage";
import { describeWindow, resubmitted, withdrawnByAgency, type ReviewKind } from "./meta";

const SUMMARY_CLAMP = 220;

function Stamp({ label, iso }: { label: string; iso: string | null }) {
  if (!iso) return null;
  return (
    <span title={formatDateTimeFull(iso)}>
      {label} {timeAgo(iso)}
    </span>
  );
}

export default function PackageReviewCard({
  pkg,
  onReview,
}: {
  pkg: TravelPackage;
  onReview: (kind: ReviewKind, pkg: TravelPackage) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const summaryId = useId();
  const status = pkg.effective_status;
  const win = describeWindow(pkg);
  const withdrawn = withdrawnByAgency(pkg);
  const longSummary = pkg.summary.length > SUMMARY_CLAMP || pkg.summary.split("\n").length > 3;

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex flex-col md:flex-row">
        <PackageImage
          key={pkg.image_url ?? "none"}
          imageUrl={pkg.image_url}
          brandColor={pkg.agency_brand_color}
          destination={pkg.destination}
          className="h-44 w-full shrink-0 md:h-auto md:min-h-56 md:w-60 lg:w-64"
        />

        <div className="flex min-w-0 flex-1 flex-col p-5">
          {/* Heading */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                <PackageStatusBadge status={status} />
                <Stamp label="Submitted" iso={pkg.created_at} />
                {resubmitted(pkg) && (
                  <>
                    <span aria-hidden>·</span>
                    <span className="font-semibold text-warning" title={formatDateTimeFull(pkg.updated_at)}>
                      Edited &amp; resubmitted {timeAgo(pkg.updated_at)}
                    </span>
                  </>
                )}
                {pkg.status !== "pending" && pkg.reviewed_at && !withdrawn && (
                  <>
                    <span aria-hidden>·</span>
                    <Stamp label="Reviewed" iso={pkg.reviewed_at} />
                  </>
                )}
              </div>
              <h3 className="mt-2 text-base font-semibold leading-snug">{pkg.title}</h3>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                <Link
                  href={`/admin/agencies/${pkg.agency_id}`}
                  className="inline-flex items-center gap-1.5 font-semibold text-foreground/80 transition hover:text-brand"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-surface"
                    style={{ background: pkg.agency_brand_color }}
                    aria-hidden
                  />
                  <Building2 className="h-3.5 w-3.5" aria-hidden />
                  {pkg.agency_name}
                </Link>
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" aria-hidden />
                  {pkg.destination}
                </span>
                <span className="inline-flex items-center gap-1">
                  <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                  {pkg.duration_days} {pkg.duration_days === 1 ? "day" : "days"}
                </span>
              </div>
            </div>
            <div className="shrink-0 sm:text-right">
              <p className="text-xl font-bold tracking-tight tabular-nums">{formatPrice(pkg.price, pkg.currency)}</p>
              <p className="text-[11px] text-muted">Package price · {pkg.currency}</p>
            </div>
          </div>

          {/* Summary */}
          <div className="mt-4">
            <p
              id={summaryId}
              className={clsx(
                "whitespace-pre-line text-sm leading-relaxed text-foreground/80",
                !expanded && longSummary && "line-clamp-3"
              )}
            >
              {pkg.summary}
            </p>
            {longSummary && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-expanded={expanded}
                aria-controls={summaryId}
                className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
              >
                {expanded ? "Show less" : "Read full summary"}
                <ChevronDown className={clsx("h-3.5 w-3.5 transition", expanded && "rotate-180")} />
              </button>
            )}
          </div>

          {/* Highlights */}
          {pkg.highlights.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Highlights">
              {pkg.highlights.map((h, i) => (
                <li
                  key={`${i}-${h}`}
                  className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground/80"
                >
                  <Check className="h-3 w-3 shrink-0 text-success" aria-hidden />
                  <span className="truncate">{h}</span>
                </li>
              ))}
            </ul>
          )}

          {/* Window + review note */}
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <div className="rounded-xl border border-border bg-background px-3.5 py-3">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <CalendarClock className="h-3.5 w-3.5" aria-hidden />
                Promotion window
              </p>
              {win.scheduled ? (
                <>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted">Starts</dt>
                    <dd className="font-medium tabular-nums">{win.start}</dd>
                    <dt className="text-muted">Ends</dt>
                    <dd className="font-medium tabular-nums">{win.end}</dd>
                  </dl>
                  {win.relative && (
                    <p
                      className={clsx(
                        "mt-2 text-xs font-semibold",
                        status === "live" && "text-success",
                        status === "scheduled" && "text-sky-600 dark:text-sky-400",
                        status === "expired" && "text-muted"
                      )}
                    >
                      {win.relative}
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-muted">
                  {status === "pending"
                    ? "Set when you approve it."
                    : withdrawn
                      ? `Withdrawn by the agency ${timeAgo(pkg.updated_at)}.`
                      : "Not on the marketplace."}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-border bg-background px-3.5 py-3">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
                {pkg.status === "removed" && !withdrawn ? "Internal note" : "Last note to agency"}
              </p>
              {pkg.review_note ? (
                <>
                  <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-foreground/85">
                    {pkg.review_note}
                  </p>
                  {pkg.reviewed_at && (
                    <p className="mt-1.5 text-[11px] text-muted" title={formatDateTimeFull(pkg.reviewed_at)}>
                      {formatDate(pkg.reviewed_at)}
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-muted">
                  {withdrawn
                    ? "The agency withdrew this package themselves."
                    : status === "pending"
                      ? "Not reviewed yet."
                      : "No note was left."}
                </p>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {status === "pending" && (
              <>
                <Button variant="danger" size="sm" icon={CircleX} onClick={() => onReview("reject", pkg)}>
                  Reject
                </Button>
                <Button variant="success" size="sm" icon={Check} onClick={() => onReview("approve", pkg)}>
                  Approve
                </Button>
              </>
            )}
            {(status === "live" || status === "scheduled") && (
              <>
                <Button variant="ghost" size="sm" icon={Trash2} onClick={() => onReview("remove", pkg)}>
                  Remove
                </Button>
                <Button variant="secondary" size="sm" icon={CalendarClock} onClick={() => onReview("change", pkg)}>
                  Change window
                </Button>
              </>
            )}
            {status === "expired" && (
              <>
                <Button variant="ghost" size="sm" icon={Trash2} onClick={() => onReview("remove", pkg)}>
                  Remove
                </Button>
                <Button variant="primary" size="sm" icon={RotateCcw} onClick={() => onReview("reapprove", pkg)}>
                  Re-approve with a new window
                </Button>
              </>
            )}
            {(status === "rejected" || status === "removed") && (
              <Button variant="secondary" size="sm" icon={Undo2} onClick={() => onReview("approve", pkg)}>
                Approve
              </Button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
