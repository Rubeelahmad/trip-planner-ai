import type { PackageEffectiveStatus, TravelPackage } from "@/lib/b2bApi";
import { formatDate } from "@/lib/format";
import { formatDateTimeFull, fromNow } from "@/components/admin/ops/utils";

/** What the reviewer is about to do with a package. */
export type ReviewKind = "approve" | "change" | "reapprove" | "reject" | "remove";

export type PackageTab = PackageEffectiveStatus | "all";

export const PACKAGE_TABS: { value: PackageTab; label: string }[] = [
  { value: "pending", label: "In review" },
  { value: "live", label: "Live" },
  { value: "scheduled", label: "Scheduled" },
  { value: "expired", label: "Expired" },
  { value: "rejected", label: "Rejected" },
  { value: "removed", label: "Removed" },
  { value: "all", label: "All" },
];

const ms = (iso: string | null) => (iso ? new Date(iso).getTime() : NaN);

/**
 * An agency withdrawing its own package sets status "removed" without a
 * review; an admin removal stamps reviewed_at and updated_at in the same
 * statement, so the two timestamps match exactly.
 */
export function withdrawnByAgency(pkg: TravelPackage): boolean {
  if (pkg.status !== "removed") return false;
  if (!pkg.reviewed_at) return true;
  return Math.abs(ms(pkg.updated_at) - ms(pkg.reviewed_at)) > 2000;
}

/** An agency edit after submission sends the package back to review. */
export function resubmitted(pkg: TravelPackage): boolean {
  return pkg.status === "pending" && ms(pkg.updated_at) - ms(pkg.created_at) > 60_000;
}

/** Sorting that suits each queue: oldest requests first, soonest-ending first, … */
export function sortForTab(list: TravelPackage[], tab: PackageTab): TravelPackage[] {
  const byNum = (fn: (p: TravelPackage) => number, dir: 1 | -1) =>
    [...list].sort((a, b) => {
      const av = fn(a);
      const bv = fn(b);
      if (Number.isNaN(av) && Number.isNaN(bv)) return 0;
      if (Number.isNaN(av)) return 1;
      if (Number.isNaN(bv)) return -1;
      return (av - bv) * dir;
    });
  switch (tab) {
    case "pending":
      return byNum((p) => ms(p.updated_at), 1);
    case "live":
      return byNum((p) => ms(p.ends_at), 1);
    case "scheduled":
      return byNum((p) => ms(p.starts_at), 1);
    case "expired":
      return byNum((p) => ms(p.ends_at), -1);
    case "rejected":
    case "removed":
      return byNum((p) => ms(p.updated_at), -1);
    default:
      return list;
  }
}

export const SORT_CAPTIONS: Partial<Record<PackageTab, string>> = {
  pending: "Longest waiting first",
  live: "Ending soonest first",
  scheduled: "Starting soonest first",
  expired: "Most recently ended first",
  rejected: "Most recent first",
  removed: "Most recent first",
};

/** Human description of a package's promotion window. */
export function describeWindow(pkg: TravelPackage): {
  start: string;
  end: string;
  relative: string | null;
  scheduled: boolean;
} {
  const approved = pkg.status === "approved";
  const start = pkg.starts_at
    ? formatDateTimeFull(pkg.starts_at)
    : approved && pkg.reviewed_at
      ? `On approval (${formatDate(pkg.reviewed_at)})`
      : "Immediately on approval";
  const end = pkg.ends_at ? formatDateTimeFull(pkg.ends_at) : "No end date";
  let relative: string | null = null;
  switch (pkg.effective_status) {
    case "live":
      relative = pkg.ends_at ? `Ends ${fromNow(pkg.ends_at)}` : "Runs until removed";
      break;
    case "scheduled":
      relative = pkg.starts_at ? `Goes live ${fromNow(pkg.starts_at)}` : null;
      break;
    case "expired":
      relative = pkg.ends_at ? `Ended ${fromNow(pkg.ends_at)}` : null;
      break;
  }
  return { start, end, relative, scheduled: approved || !!pkg.starts_at || !!pkg.ends_at };
}
