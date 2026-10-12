"use client";

/** Consistent status badges + labels used across the agency and admin dashboards.
 * The *_META label fields stay English (used for non-component contexts like
 * <option> text in filter dropdowns) — the badge components below translate
 * via t("...Status.<key>") instead, since hooks only work inside components. */
import { Badge, type BadgeTone } from "@/components/ui";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type {
  AgencyStatus,
  InvoiceStatus,
  Lead,
  LeadStatus,
  PackageEffectiveStatus,
} from "@/lib/b2bApi";

export const LEAD_STATUSES: LeadStatus[] = ["new", "contacted", "quoted", "booked", "lost"];

export const LEAD_STATUS_META: Record<LeadStatus, { label: string; tone: BadgeTone; color: string }> = {
  new: { label: "New", tone: "brand", color: "var(--brand)" },
  contacted: { label: "Contacted", tone: "info", color: "#0ea5e9" },
  quoted: { label: "Quoted", tone: "warning", color: "var(--warning)" },
  booked: { label: "Booked", tone: "success", color: "var(--success)" },
  lost: { label: "Lost", tone: "neutral", color: "var(--muted)" },
};

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  const { t } = useLanguage();
  const meta = LEAD_STATUS_META[status] ?? LEAD_STATUS_META.new;
  return (
    <Badge tone={meta.tone} dot>
      {t(`leadStatus.${status}`)}
    </Badge>
  );
}

const LEAD_SCORE_META: Record<Lead["score_label"], { label: string; tone: BadgeTone }> = {
  high_intent: { label: "High intent", tone: "danger" },
  qualified: { label: "Qualified", tone: "warning" },
  warm: { label: "Warm", tone: "info" },
  cold: { label: "Cold", tone: "neutral" },
};

/** A 0-100 purchase-intent signal computed on every read — see
 * repo._lead_score. High-intent uses the "danger" tone deliberately: red
 * reads as "act now," which is the point here, not an error state. */
export function LeadScoreBadge({ score, label }: { score: number; label: Lead["score_label"] }) {
  const { t } = useLanguage();
  const meta = LEAD_SCORE_META[label] ?? LEAD_SCORE_META.cold;
  return (
    <Badge tone={meta.tone} dot>
      {t(`leadScore.${label}`)} · {score}
    </Badge>
  );
}

export const PACKAGE_STATUS_META: Record<PackageEffectiveStatus, { label: string; tone: BadgeTone; hint: string }> = {
  pending: { label: "In review", tone: "warning", hint: "Waiting for the Plan To Travel team to review." },
  live: { label: "Live", tone: "success", hint: "Visible to travellers right now." },
  scheduled: { label: "Scheduled", tone: "info", hint: "Approved — goes live at the start of its promotion window." },
  expired: { label: "Expired", tone: "neutral", hint: "Its promotion window has ended." },
  rejected: { label: "Rejected", tone: "danger", hint: "Not approved — see the reviewer's note." },
  removed: { label: "Removed", tone: "neutral", hint: "Taken down from the marketplace." },
};

export function PackageStatusBadge({ status }: { status: PackageEffectiveStatus }) {
  const { t } = useLanguage();
  const meta = PACKAGE_STATUS_META[status] ?? PACKAGE_STATUS_META.pending;
  return (
    <Badge tone={meta.tone} dot>
      {t(`packageStatus.${status}`)}
    </Badge>
  );
}

export const INVOICE_STATUS_META: Record<InvoiceStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Awaiting payment", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  refunded: { label: "Refunded", tone: "info" },
};

export function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  const { t } = useLanguage();
  const meta = INVOICE_STATUS_META[status];
  return (
    <Badge tone={meta.tone} dot>
      {t(`invoiceStatus.${status}`)}
    </Badge>
  );
}

export const AGENCY_STATUS_META: Record<AgencyStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pending approval", tone: "warning" },
  active: { label: "Active", tone: "success" },
  suspended: { label: "Suspended", tone: "danger" },
};

export function AgencyStatusBadge({ status }: { status: AgencyStatus }) {
  const { t } = useLanguage();
  const meta = AGENCY_STATUS_META[status];
  return (
    <Badge tone={meta.tone} dot>
      {t(`agencyStatus.${status}`)}
    </Badge>
  );
}
