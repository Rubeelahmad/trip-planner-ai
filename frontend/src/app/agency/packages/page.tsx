"use client";

import { useState } from "react";
import { Lock, Package, Plus, Trash2 } from "lucide-react";
import { Button, EmptyState, ErrorNotice, PageHeader, Tabs } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useApi, useMutation } from "@/lib/useApi";
import { agencyApi, type PackageEffectiveStatus, type TravelPackage } from "@/lib/b2bApi";
import { ConfirmModal, ViewOnlyNotice } from "@/components/agency/manage/shared";
import {
  LifecycleStrip,
  PackageCard,
  PackageCardSkeleton,
} from "@/components/agency/manage/packages/PackageParts";
import PackageFormModal from "@/components/agency/manage/packages/PackageFormModal";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

type Filter = "all" | Extract<PackageEffectiveStatus, "pending" | "live" | "scheduled" | "expired" | "rejected">;

function withdrawConsequence(t: (key: string) => string, status: PackageEffectiveStatus): string {
  switch (status) {
    case "live":
      return t("packages.withdrawLive");
    case "scheduled":
      return t("packages.withdrawScheduled");
    case "pending":
      return t("packages.withdrawPending");
    default:
      return t("packages.withdrawDefault");
  }
}

export default function AgencyPackagesPage() {
  const { t } = useLanguage();
  const { agency, isAgencyAdmin } = useDashboard();
  const { data, error, loading, reload, setData } = useApi(() => agencyApi.packages(), []);
  const [filter, setFilter] = useState<Filter>("all");
  const FILTERS: { value: Filter; label: string }[] = [
    { value: "all", label: t("packages.filterAll") },
    { value: "pending", label: t("packageStatus.pending") },
    { value: "live", label: t("packageStatus.live") },
    { value: "scheduled", label: t("packageStatus.scheduled") },
    { value: "expired", label: t("packageStatus.expired") },
    { value: "rejected", label: t("packageStatus.rejected") },
  ];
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
    toast.success(created ? t("packages.toastSubmitted") : t("packages.toastResubmitted"));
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
    toast.success(`“${target.title}” ${t("packages.toastWithdrawn")}`);
  }

  const newButton = isAgencyAdmin ? (
    <Button icon={Plus} onClick={openCreate}>
      {t("packages.newPackage")}
    </Button>
  ) : (
    <Button icon={Lock} disabled title={t("packages.adminOnlyAdd")}>
      {t("packages.newPackage")}
    </Button>
  );

  return (
    <>
      <PageHeader
        title={t("packages.title")}
        description={t("packages.description")}
        actions={newButton}
      />

      {!isAgencyAdmin && (
        <ViewOnlyNotice>{t("packages.viewOnlyNotice")}</ViewOnlyNotice>
      )}

      <LifecycleStrip />

      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label={t("packages.loadingAria")}>
          {Array.from({ length: 3 }, (_, i) => (
            <PackageCardSkeleton key={i} />
          ))}
        </div>
      ) : packages.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface">
          <EmptyState
            icon={Package}
            title={t("packages.emptyTitle")}
            description={t("packages.emptyDescription")}
            action={
              isAgencyAdmin ? (
                <Button icon={Plus} onClick={openCreate}>
                  {t("packages.createFirst")}
                </Button>
              ) : (
                <p className="text-xs text-muted">{t("packages.askAdminFirst")}</p>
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
              <p className="text-xs text-muted">{t(`packages.statusHint.${filter}`)}</p>
            )}
          </div>

          {visible.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-surface">
              <EmptyState
                icon={Package}
                title={`${t("packages.noPrefix")} ${FILTERS.find((f) => f.value === filter)?.label.toLowerCase()} ${t("packages.packagesWord")}`}
                description={t("packages.filteredEmptyDescription")}
                action={
                  <Button variant="secondary" onClick={() => setFilter("all")}>
                    {t("packages.showAll")}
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
        title={t("packages.withdrawTitle")}
        description={withdrawing ? `“${withdrawing.title}”` : undefined}
        confirmLabel={t("packages.withdrawConfirm")}
        confirmVariant="danger"
        confirmIcon={Trash2}
        cancelLabel={t("packages.keepPackage")}
        busy={withdraw.busy}
        error={withdraw.error}
        onConfirm={confirmWithdraw}
      >
        <p>
          {withdrawing && withdrawConsequence(t, withdrawing.effective_status)}
          {t("packages.disappearsSuffix")}
        </p>
        <p className="text-muted">{t("packages.withdrawUndoNote")}</p>
      </ConfirmModal>
    </>
  );
}
