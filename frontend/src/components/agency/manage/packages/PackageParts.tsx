"use client";

import { Fragment } from "react";
import clsx from "clsx";
import {
  ArrowRight,
  CalendarCheck2,
  CalendarClock,
  CalendarX2,
  Clock,
  EyeOff,
  Hourglass,
  MapPin,
  MessageSquareText,
  Pencil,
  Radio,
  Send,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Button, Card, Skeleton } from "@/components/ui";
import { PackageStatusBadge } from "@/components/dashboard/status";
import type { TravelPackage } from "@/lib/b2bApi";
import { formatDate, formatDateTime, formatPrice, timeAgo } from "@/lib/format";
import { ImageWithFallback } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

// --- lifecycle strip -------------------------------------------------------------

export function LifecycleStrip() {
  const { t } = useLanguage();
  const LIFECYCLE: { icon: LucideIcon; label: string; detail: string; tone: string }[] = [
    { icon: Send, label: t("packages.lifecycleSubmitLabel"), detail: t("packages.lifecycleSubmitDetail"), tone: "text-brand" },
    { icon: Hourglass, label: t("packageStatus.pending"), detail: t("packages.lifecycleReviewDetail"), tone: "text-warning" },
    { icon: Radio, label: t("packageStatus.live"), detail: t("packages.lifecycleLiveDetail"), tone: "text-success" },
    { icon: CalendarX2, label: t("packageStatus.expired"), detail: t("packages.lifecycleExpiredDetail"), tone: "text-muted" },
  ];
  return (
    <ol
      aria-label={t("packages.lifecycleAriaLabel")}
      className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-2.5 rounded-2xl border border-border bg-surface px-4 py-3"
    >
      {LIFECYCLE.map((step, i) => (
        <Fragment key={step.label}>
          <li className="flex items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground/5">
              <step.icon className={clsx("h-3.5 w-3.5", step.tone)} />
            </span>
            <span className="leading-tight">
              <span className="block text-xs font-semibold">{step.label}</span>
              <span className="block text-[11px] text-muted">{step.detail}</span>
            </span>
          </li>
          {i < LIFECYCLE.length - 1 && (
            <li aria-hidden className="px-1 text-muted/60">
              <ArrowRight className="h-3.5 w-3.5" />
            </li>
          )}
        </Fragment>
      ))}
    </ol>
  );
}

// --- artwork fallback --------------------------------------------------------------

export function PackageArtwork({ destination, compact = false }: { destination: string; compact?: boolean }) {
  const { t } = useLanguage();
  return (
    <div className="relative flex h-full w-full items-end overflow-hidden bg-linear-to-br from-brand via-brand to-accent">
      <div className="absolute -right-8 -top-10 h-36 w-36 rounded-full bg-white/10" aria-hidden />
      <div className="absolute -bottom-12 right-10 h-28 w-28 rounded-full bg-white/10" aria-hidden />
      <MapPin
        className={clsx("absolute text-white/15", compact ? "right-2 top-2 h-8 w-8" : "right-5 top-5 h-16 w-16")}
        aria-hidden
      />
      {!compact && (
        <div className="relative p-4 text-white">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-white/75">{t("packages.destinationLabel")}</p>
          <p className="mt-0.5 line-clamp-2 text-lg font-bold leading-tight drop-shadow-sm">{destination}</p>
        </div>
      )}
    </div>
  );
}

// --- promotion window ---------------------------------------------------------------

export function promotionWindow(
  t: (key: string) => string,
  pkg: TravelPackage
): { icon: LucideIcon; text: string } | null {
  switch (pkg.effective_status) {
    case "live":
      return {
        icon: CalendarCheck2,
        text: pkg.ends_at
          ? `${t("packages.liveUntil")} ${formatDate(pkg.ends_at)}`
          : `${t("packageStatus.live")} · ${t("packages.noEndDate")}`,
      };
    case "scheduled":
      return {
        icon: CalendarClock,
        text: `${t("packages.starts")} ${formatDate(pkg.starts_at)}${
          pkg.ends_at ? ` · ${t("packages.untilDate")} ${formatDate(pkg.ends_at)}` : ` · ${t("packages.noEndDate")}`
        }`,
      };
    case "expired":
      return {
        icon: CalendarX2,
        text: pkg.ends_at ? `${t("packages.ended")} ${formatDate(pkg.ends_at)}` : t("packages.promotionEnded"),
      };
    case "pending":
      return { icon: Hourglass, text: t("packages.pendingPromotionNote") };
    default:
      return null;
  }
}

// --- card -------------------------------------------------------------------------

export function PackageCard({
  pkg,
  canManage,
  agencyActive,
  onEdit,
  onWithdraw,
}: {
  pkg: TravelPackage;
  canManage: boolean;
  agencyActive: boolean;
  onEdit: () => void;
  onWithdraw: () => void;
}) {
  const { t } = useLanguage();
  const promo = promotionWindow(t, pkg);
  const rejected = pkg.effective_status === "rejected";
  const shownHighlights = pkg.highlights.slice(0, 3);
  const moreHighlights = pkg.highlights.length - shownHighlights.length;
  const resubmits = rejected || pkg.effective_status === "expired";

  return (
    <Card padded={false} className="flex flex-col overflow-hidden transition hover:border-brand/30">
      <div className="relative aspect-video overflow-hidden bg-foreground/5">
        <ImageWithFallback
          src={pkg.image_url}
          alt=""
          className="h-full w-full object-cover"
          fallback={<PackageArtwork destination={pkg.destination} />}
        />
        <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
          <Clock className="h-3 w-3" />
          {pkg.duration_days} {pkg.duration_days === 1 ? t("packages.day") : t("packages.days")}
        </span>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <PackageStatusBadge status={pkg.effective_status} />
              <p className="mt-1 text-[11px] leading-snug text-muted">{t(`packages.statusHint.${pkg.effective_status}`)}</p>
            </div>
            <p className="shrink-0 text-right text-lg font-bold tracking-tight tabular-nums">
              {formatPrice(pkg.price, pkg.currency)}
            </p>
          </div>

          <h3 className="mt-3 line-clamp-2 text-[15px] font-semibold leading-snug">{pkg.title}</h3>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <MapPin className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{pkg.destination}</span>
            <span aria-hidden>·</span>
            <span className="shrink-0 tabular-nums">
              {pkg.duration_days} {pkg.duration_days === 1 ? t("packages.day") : t("packages.days")}
            </span>
          </p>

          {shownHighlights.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={t("packages.highlightsAria")}>
              {shownHighlights.map((h, i) => (
                <li
                  key={`${i}-${h}`}
                  className="max-w-full truncate rounded-full bg-brand/8 px-2.5 py-1 text-[11px] font-medium text-brand"
                  title={h}
                >
                  {h}
                </li>
              ))}
              {moreHighlights > 0 && (
                <li className="rounded-full bg-foreground/5 px-2.5 py-1 text-[11px] font-medium text-muted">
                  +{moreHighlights} {t("packages.more")}
                </li>
              )}
            </ul>
          )}

          {promo && (
            <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-foreground/80">
              <promo.icon className="h-3.5 w-3.5 shrink-0 text-muted" />
              {promo.text}
            </p>
          )}

          {!agencyActive && (pkg.effective_status === "live" || pkg.effective_status === "scheduled") && (
            <p className="mt-2 flex items-center gap-1.5 text-[11px] text-warning">
              <EyeOff className="h-3.5 w-3.5 shrink-0" />
              {t("packages.hiddenUntilActive")}
            </p>
          )}

          {pkg.review_note && (
            <div
              className={clsx(
                "mt-3 rounded-xl border p-3 text-xs",
                rejected ? "border-danger/25 bg-danger/5" : "border-border bg-background"
              )}
            >
              <p
                className={clsx(
                  "mb-1 flex items-center gap-1.5 text-[11px] font-semibold",
                  rejected ? "text-danger" : "text-muted"
                )}
              >
                <MessageSquareText className="h-3.5 w-3.5" />
                {t("packages.reviewerNote")}
              </p>
              <p className="whitespace-pre-line leading-relaxed text-foreground/80">{pkg.review_note}</p>
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-[11px] text-muted" title={formatDateTime(pkg.updated_at)}>
            {t("packages.updatedPrefix")} {timeAgo(pkg.updated_at)}
          </span>
          {canManage && (
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="secondary" icon={Pencil} onClick={onEdit}>
                {resubmits ? t("packages.editResubmit") : t("packages.edit")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                icon={Trash2}
                onClick={onWithdraw}
                aria-label={`${t("packages.withdraw")} ${pkg.title}`}
              >
                {t("packages.withdraw")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

export function PackageCardSkeleton() {
  return (
    <Card padded={false} className="overflow-hidden">
      <Skeleton className="aspect-video rounded-none" />
      <div className="space-y-3 p-4">
        <div className="flex justify-between">
          <Skeleton className="h-5 w-20 rounded-full" />
          <Skeleton className="h-5 w-16" />
        </div>
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-3 w-1/2" />
        <div className="flex gap-1.5">
          <Skeleton className="h-6 w-20 rounded-full" />
          <Skeleton className="h-6 w-24 rounded-full" />
        </div>
      </div>
    </Card>
  );
}
