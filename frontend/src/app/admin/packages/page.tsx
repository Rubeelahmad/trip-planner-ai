"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Megaphone, RotateCcw, Search, SearchX } from "lucide-react";
import { Button, Card, EmptyState, ErrorNotice, Input, PageHeader, Skeleton, Tabs } from "@/components/ui";
import { PACKAGE_STATUS_META } from "@/components/dashboard/status";
import { adminApi, type PackageEffectiveStatus, type TravelPackage } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import PackageReviewCard from "@/components/admin/ops/packages/PackageReviewCard";
import {
  ApprovePackageModal,
  RejectPackageModal,
  RemovePackageModal,
} from "@/components/admin/ops/packages/ReviewModals";
import {
  PACKAGE_TABS,
  SORT_CAPTIONS,
  sortForTab,
  type PackageTab,
  type ReviewKind,
} from "@/components/admin/ops/packages/meta";

const EMPTY_COUNTS: Record<PackageTab, number> = {
  pending: 0,
  live: 0,
  scheduled: 0,
  expired: 0,
  rejected: 0,
  removed: 0,
  all: 0,
};

function ListSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading packages">
      {[0, 1, 2].map((i) => (
        <Card key={i} padded={false} className="overflow-hidden">
          <div className="flex flex-col md:flex-row">
            <Skeleton className="h-44 w-full rounded-none md:h-56 md:w-60 lg:w-64" />
            <div className="flex-1 space-y-3 p-5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-12 w-full" />
              <div className="flex gap-2">
                <Skeleton className="h-6 w-24 rounded-full" />
                <Skeleton className="h-6 w-28 rounded-full" />
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

export default function AdminPackagesPage() {
  const { data, error, loading, reload } = useApi(() => adminApi.packages(), []);
  const [tab, setTab] = useState<PackageTab>("pending");
  const [query, setQuery] = useState("");
  const [review, setReview] = useState<{ kind: ReviewKind; pkg: TravelPackage } | null>(null);

  const packages = data?.packages;

  const counts = useMemo(() => {
    const c = { ...EMPTY_COUNTS };
    for (const p of packages ?? []) {
      c[p.effective_status] += 1;
      c.all += 1;
    }
    return c;
  }, [packages]);

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const inTab = (packages ?? []).filter((p) => tab === "all" || p.effective_status === tab);
    const matched = q
      ? inTab.filter((p) =>
          [p.title, p.agency_name, p.destination].some((s) => s.toLowerCase().includes(q))
        )
      : inTab;
    return sortForTab(matched, tab);
  }, [packages, tab, q]);

  function closeReview() {
    setReview(null);
  }

  function reviewed() {
    setReview(null);
    reload();
  }

  const tabLabel = PACKAGE_TABS.find((t) => t.value === tab)?.label ?? "";

  return (
    <div>
      <PageHeader
        title="Package requests"
        description="Review packages agencies want promoted. Approve them with a promotion window; they leave the marketplace automatically when it ends."
        actions={
          data && (
            <Button variant="secondary" icon={RotateCcw} loading={loading} onClick={reload}>
              Refresh
            </Button>
          )
        }
      />

      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          options={PACKAGE_TABS.map((t) => ({ value: t.value, label: t.label, count: data ? counts[t.value] : undefined }))}
          className="min-w-0"
        />
        <div className="min-w-0 w-full lg:w-72">
          <Input
            icon={Search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title, agency or destination"
            aria-label="Search packages"
          />
        </div>
      </div>

      {error && (
        <div className="mb-4">
          <ErrorNotice message={error} onRetry={reload} />
        </div>
      )}

      {!data ? (
        error ? null : <ListSkeleton />
      ) : visible.length === 0 ? (
        <Card>
          {q ? (
            <EmptyState
              icon={SearchX}
              title={`No ${tab === "all" ? "" : `${tabLabel.toLowerCase()} `}packages match “${query.trim()}”`}
              description="Try a different title, agency name or destination."
              action={
                <Button variant="secondary" onClick={() => setQuery("")}>
                  Clear search
                </Button>
              }
            />
          ) : counts.all === 0 ? (
            <EmptyState
              icon={Megaphone}
              title="No package requests yet"
              description="When agencies submit travel packages from their dashboard, they appear here for review."
            />
          ) : tab === "pending" ? (
            <EmptyState
              icon={CheckCircle2}
              title="You're all caught up"
              description="No packages are waiting for review. New submissions — and packages agencies edit after approval — show up here."
              action={
                counts.live > 0 ? (
                  <Button variant="secondary" onClick={() => setTab("live")}>
                    View live packages ({counts.live})
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <EmptyState
              icon={Megaphone}
              title={tab === "all" ? "No packages" : `No ${tabLabel.toLowerCase()} packages`}
              description={
                tab === "all" ? undefined : PACKAGE_STATUS_META[tab as PackageEffectiveStatus].hint
              }
              action={
                <Button variant="secondary" onClick={() => setTab("all")}>
                  Show all packages
                </Button>
              }
            />
          )}
        </Card>
      ) : (
        <>
          <p className="mb-3 text-xs text-muted">
            <span className="font-semibold text-foreground tabular-nums">{visible.length}</span>{" "}
            {visible.length === 1 ? "package" : "packages"}
            {SORT_CAPTIONS[tab] ? ` · ${SORT_CAPTIONS[tab]}` : ""}
          </p>
          <div className="space-y-4">
            {visible.map((pkg) => (
              <PackageReviewCard key={pkg.id} pkg={pkg} onReview={(kind, p) => setReview({ kind, pkg: p })} />
            ))}
          </div>
        </>
      )}

      {review && (review.kind === "approve" || review.kind === "change" || review.kind === "reapprove") && (
        <ApprovePackageModal
          key={`${review.kind}-${review.pkg.id}`}
          pkg={review.pkg}
          mode={review.kind}
          onClose={closeReview}
          onDone={reviewed}
        />
      )}
      {review?.kind === "reject" && (
        <RejectPackageModal key={review.pkg.id} pkg={review.pkg} onClose={closeReview} onDone={reviewed} />
      )}
      {review?.kind === "remove" && (
        <RemovePackageModal key={review.pkg.id} pkg={review.pkg} onClose={closeReview} onDone={reviewed} />
      )}
    </div>
  );
}
