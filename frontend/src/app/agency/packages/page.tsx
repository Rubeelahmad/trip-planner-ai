"use client";

import { useState } from "react";
import { Lock, Package, Plus, Trash2 } from "lucide-react";
import { Button, EmptyState, ErrorNotice, PageHeader, Tabs } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { PACKAGE_STATUS_META } from "@/components/dashboard/status";
import { useApi, useMutation } from "@/lib/useApi";
import { agencyApi, type PackageEffectiveStatus, type TravelPackage } from "@/lib/b2bApi";
import { ConfirmModal, ViewOnlyNotice } from "@/components/agency/manage/shared";
import {
  LifecycleStrip,
  PackageCard,
  PackageCardSkeleton,
} from "@/components/agency/manage/packages/PackageParts";
import PackageFormModal from "@/components/agency/manage/packages/PackageFormModal";

type Filter = "all" | Extract<PackageEffectiveStatus, "pending" | "live" | "scheduled" | "expired" | "rejected">;

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "pending", label: "In review" },
  { value: "live", label: "Live" },
  { value: "scheduled", label: "Scheduled" },
  { value: "expired", label: "Expired" },
  { value: "rejected", label: "Rejected" },
];

function withdrawConsequence(status: PackageEffectiveStatus): string {
  switch (status) {
    case "live":
      return "It comes off your Packages tab and the Plan To Travel marketplace straight away";
    case "scheduled":
      return "It won't go live on its scheduled start date";
    case "pending":
      return "Its review request is cancelled";
    default:
      return "It's archived";
  }
}

export default function AgencyPackagesPage() {
  const { agency, isAgencyAdmin } = useDashboard();
  const { data, error, loading, reload, setData } = useApi(() => agencyApi.packages(), []);
  const [filter, setFilter] = useState<Filter>("all");
  // undefined = closed, null = creating, a package = editing it.
  const [editing, setEditing] = useState<TravelPackage | null | undefined>(undefined);
  const [withdrawing, setWithdrawing] = useState<TravelPackage | null>(null);
  const withdraw = useMutation(agencyApi.withdrawPackage);

  const packages = data?.packages ?? [];
  const counts = FILTERS.reduce(
    (acc, f) => {
      acc[f.value] = f.value === "all" ? packages.length : packages.filter((p) => p.effective_status === f.value).length;
      return acc;
    },
    {} as Record<Filter, number>
  );
  const visible = filter === "all" ? packages : packages.filter((p) => p.effective_status === filter);

  function openCreate() {
    setEditing(null);
  }

  function handleSaved(saved: TravelPackage, created: boolean) {
    setData((prev) => {
      const list = prev?.packages ?? [];
      return { packages: created ? [saved, ...list] : list.map((p) => (p.id === saved.id ? saved : p)) };
    });
    setEditing(undefined);
    if (filter !== "all" && filter !== saved.effective_status) setFilter("all");
    toast.success(created ? "Package submitted for review" : "Changes saved — the package is back in review");
  }

  function openWithdraw(pkg: TravelPackage) {
    withdraw.setError(null);
    setWithdrawing(pkg);
  }

  async function confirmWithdraw() {
    if (!withdrawing) return;
    const target = withdrawing;
    const res = await withdraw.run(target.id);
    if (!res) return;
    setData((prev) => ({ packages: (prev?.packages ?? []).filter((p) => p.id !== target.id) }));
    setWithdrawing(null);
    toast.success(`“${target.title}” was withdrawn`);
  }

  const newButton = isAgencyAdmin ? (
    <Button icon={Plus} onClick={openCreate}>
      New package
    </Button>
  ) : (
    <Button icon={Lock} disabled title="Only your agency admin can add packages">
      New package
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Travel packages"
        description="Packages appear on your own Packages tab and on the Plan To Travel marketplace. Every new or edited package is reviewed by our team before it goes live."
        actions={newButton}
      />

      {!isAgencyAdmin && (
        <ViewOnlyNotice>Only your agency admin can add, edit or withdraw packages.</ViewOnlyNotice>
      )}

      <LifecycleStrip />

      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading packages">
          {Array.from({ length: 3 }, (_, i) => (
            <PackageCardSkeleton key={i} />
          ))}
        </div>
      ) : packages.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface">
          <EmptyState
            icon={Package}
            title="No packages yet"
            description="Showcase your signature trips — honeymoons, group tours, city breaks. Travellers can enquire straight from your Packages tab, and every enquiry lands in your leads."
            action={
              isAgencyAdmin ? (
                <Button icon={Plus} onClick={openCreate}>
                  Create your first package
                </Button>
              ) : (
                <p className="text-xs text-muted">Ask your agency admin to add your first package.</p>
              )
            }
          />
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4">
              <ErrorNotice message={error} onRetry={reload} />
            </div>
          )}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <Tabs
              value={filter}
              onChange={setFilter}
              options={FILTERS.map((f) => ({ value: f.value, label: f.label, count: counts[f.value] }))}
            />
            {filter !== "all" && (
              <p className="text-xs text-muted">{PACKAGE_STATUS_META[filter].hint}</p>
            )}
          </div>

          {visible.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-surface">
              <EmptyState
                icon={Package}
                title={`No ${FILTERS.find((f) => f.value === filter)?.label.toLowerCase()} packages`}
                description="Packages move between these stages as they're reviewed and as their promotion windows start and end."
                action={
                  <Button variant="secondary" onClick={() => setFilter("all")}>
                    Show all packages
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {visible.map((pkg) => (
                <PackageCard
                  key={pkg.id}
                  pkg={pkg}
                  canManage={isAgencyAdmin}
                  agencyActive={agency?.status === "active"}
                  onEdit={() => setEditing(pkg)}
                  onWithdraw={() => openWithdraw(pkg)}
                />
              ))}
            </div>
          )}
        </>
      )}

      {editing !== undefined && (
        <PackageFormModal
          key={editing?.id ?? "new"}
          pkg={editing}
          onClose={() => setEditing(undefined)}
          onSaved={handleSaved}
        />
      )}

      <ConfirmModal
        open={withdrawing !== null}
        onClose={() => setWithdrawing(null)}
        title="Withdraw this package?"
        description={withdrawing ? `“${withdrawing.title}”` : undefined}
        confirmLabel="Withdraw package"
        confirmVariant="danger"
        confirmIcon={Trash2}
        cancelLabel="Keep package"
        busy={withdraw.busy}
        error={withdraw.error}
        onConfirm={confirmWithdraw}
      >
        <p>{withdrawing && withdrawConsequence(withdrawing.effective_status)}, and it disappears from this list.</p>
        <p className="text-muted">
          This can&apos;t be undone — to promote the trip again you&apos;ll need to submit it as a new package.
        </p>
      </ConfirmModal>
    </>
  );
}
