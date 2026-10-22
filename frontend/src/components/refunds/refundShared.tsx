import { Badge, type BadgeTone } from "@/components/ui";
import type { CustomerRefund, CustomerRefundStatus } from "@/lib/b2bApi";
import { formatMoney } from "@/lib/format";

/** Wording used by the agency and Super Admin screens. "Processing" means the refund has been sent to the payment provider: it is
 * only "Refunded" once the provider confirms it. */
export const REFUND_STATUS: Record<CustomerRefundStatus, { label: string; tone: BadgeTone }> = {
  requested: { label: "Awaiting review", tone: "warning" },
  under_review: { label: "Under review", tone: "info" },
  needs_info: { label: "Information needed", tone: "warning" },
  approved: { label: "Approved", tone: "info" },
  processing: { label: "Processing", tone: "info" },
  succeeded: { label: "Refunded", tone: "success" },
  rejected: { label: "Declined", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export function RefundStatusBadge({ status }: { status: CustomerRefundStatus }) {
  const s = REFUND_STATUS[status] ?? { label: status, tone: "neutral" as BadgeTone };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** The 24-hour promise only applies while the team still owes the customer a decision. */
export function isAwaitingReview(r: Pick<CustomerRefund, "status">) {
  return r.status === "requested" || r.status === "under_review";
}

/** Past the review deadline and still not decided. */
export function isOverdue(r: Pick<CustomerRefund, "status" | "review_due_at">) {
  return isAwaitingReview(r) && !!r.review_due_at && new Date(r.review_due_at).getTime() < Date.now();
}

/** The promised review window in hours, read from the request itself (the platform setting, 24 by default). */
export function reviewHours(r: Pick<CustomerRefund, "requested_at" | "review_due_at">) {
  if (!r.review_due_at) return 24;
  return Math.max(1, Math.round((new Date(r.review_due_at).getTime() - new Date(r.requested_at).getTime()) / 3_600_000));
}

export function money(cents: number | null | undefined, currency: string | null | undefined) {
  return cents == null ? "—" : formatMoney(cents, currency || "USD");
}

export function formatDue(iso: string | null | undefined) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export const SUPPLIER_CANCELLATION: Record<CustomerRefund["supplier_cancellation"], string> = {
  not_required: "Not required",
  required: "Required: the booking is still live with the supplier",
  confirmed: "Cancelled with the supplier",
  failed: "Supplier cancellation failed",
};
