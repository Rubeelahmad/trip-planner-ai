"use client";

import { useMemo, useState } from "react";
import { Pencil, Plus, Tags } from "lucide-react";
import { Button, Card, EmptyState, ErrorNotice, PageHeader, Skeleton, Tabs, Toggle } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, publicApi, type BillingType, type Plan } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatNumber } from "@/lib/format";
import CreditCostsCard from "@/components/admin/ops/plans/CreditCostsCard";
import PlanCard from "@/components/admin/ops/plans/PlanCard";
import PlanFormModal from "@/components/admin/ops/plans/PlanFormModal";

type PlanTab = BillingType | "all";

const TABS: { value: PlanTab; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "annual", label: "Annual" },
  { value: "credits", label: "Credit packs" },
  { value: "all", label: "All" },
];

function PlansSkeleton() {
  return (
    <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading plans">
      {[0, 1, 2].map((i) => (
        <Card key={i} className="space-y-3">
          <Skeleton className="h-5 w-20 rounded-full" />
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-9 w-28" />
          <Skeleton className="h-10 w-full" />
          <div className="space-y-2 pt-2">
            <Skeleton className="h-3.5 w-5/6" />
            <Skeleton className="h-3.5 w-4/6" />
            <Skeleton className="h-3.5 w-3/4" />
          </div>
        </Card>
      ))}
    </div>
  );
}

export default function AdminPlansPage() {
  const plansQ = useApi(() => adminApi.plans(), []);
  const pricingQ = useApi(() => publicApi.plans(), []);
  const [tab, setTab] = useState<PlanTab>("all");
  const [editing, setEditing] = useState<Plan | "new" | null>(null);
  const [toggling, setToggling] = useState<number | null>(null);

  const plans = plansQ.data?.plans;
  const { setData } = plansQ;

  const counts = useMemo(() => {
    const c: Record<PlanTab, number> = { monthly: 0, annual: 0, credits: 0, all: 0 };
    for (const p of plans ?? []) {
      c[p.billing_type] += 1;
      c.all += 1;
    }
    return c;
  }, [plans]);

  const visible = useMemo(
    () => (plans ?? []).filter((p) => tab === "all" || p.billing_type === tab),
    [plans, tab]
  );
  const activeCount = (plans ?? []).filter((p) => p.is_active).length;
  const nextSortOrder = (plans ?? []).reduce((max, p) => Math.max(max, p.sort_order), 0) + 10;

  async function toggleActive(plan: Plan, next: boolean) {
    setToggling(plan.id);
    try {
      const updated = await adminApi.updatePlan(plan.id, { is_active: next });
      setData((prev) => ({ plans: (prev?.plans ?? []).map((p) => (p.id === updated.id ? updated : p)) }));
      toast.success(
        next ? `“${updated.name}” is visible to agencies again.` : `“${updated.name}” is now hidden from agencies.`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update the plan.");
    } finally {
      setToggling(null);
    }
  }

  function saved() {
    setEditing(null);
    plansQ.reload();
  }

  const tabLabel = TABS.find((t) => t.value === tab)?.label ?? "";

  return (
    <div>
      <PageHeader
        title="Plans & pricing"
        description="The subscriptions and credit packs agencies can check out from their billing page. Hidden plans stay available for invoices you raise manually."
        actions={
          <Button icon={Plus} onClick={() => setEditing("new")} disabled={!plans}>
            New plan
          </Button>
        }
      />

      <div className="mb-8">
        <CreditCostsCard data={pricingQ.data} error={pricingQ.error} onRetry={pricingQ.reload} />
      </div>

      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          options={TABS.map((t) => ({ value: t.value, label: t.label, count: plans ? counts[t.value] : undefined }))}
        />
        {plans && plans.length > 0 && (
          <p className="text-xs text-muted">
            <span className="font-semibold text-foreground tabular-nums">{formatNumber(activeCount)}</span> of{" "}
            <span className="tabular-nums">{formatNumber(plans.length)}</span> plans visible to agencies · ordered by
            sort order
          </p>
        )}
      </div>

      {plansQ.error && (
        <div className="mb-4">
          <ErrorNotice message={plansQ.error} onRetry={plansQ.reload} />
        </div>
      )}

      {!plans ? (
        !plansQ.error && <PlansSkeleton />
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState
            icon={Tags}
            title={plans.length === 0 ? "No plans yet" : `No ${tabLabel.toLowerCase()} plans`}
            description={
              plans.length === 0
                ? "Create your first plan so agencies can subscribe or buy credit packs from their billing page."
                : `Add ${tab === "credits" ? "a credit pack" : tab === "annual" ? "an annual plan" : "a monthly plan"} to offer it to agencies.`
            }
            action={
              <Button icon={Plus} onClick={() => setEditing("new")}>
                New plan
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((plan) => (
            <PlanCard
              key={plan.id}
              plan={plan}
              topRight={
                <span
                  className="rounded-md bg-foreground/5 px-1.5 py-0.5 text-[10px] font-semibold text-muted tabular-nums"
                  title="Sort order — lower numbers show first"
                >
                  Sort {plan.sort_order}
                </span>
              }
              footer={
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Toggle
                    checked={plan.is_active}
                    disabled={toggling === plan.id}
                    onChange={(next) => toggleActive(plan, next)}
                    label={
                      <span className="text-xs font-semibold">
                        {plan.is_active ? "Visible to agencies" : "Hidden"}
                      </span>
                    }
                  />
                  <div className="flex items-center gap-2">
                    <code className="hidden max-w-32 truncate font-mono text-[10px] text-muted sm:inline" title={plan.code}>
                      {plan.code}
                    </code>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Pencil}
                      onClick={() => setEditing(plan)}
                      aria-label={`Edit ${plan.name}`}
                    >
                      Edit
                    </Button>
                  </div>
                </div>
              }
            />
          ))}
        </div>
      )}

      {editing && (
        <PlanFormModal
          key={editing === "new" ? "new" : editing.id}
          plan={editing === "new" ? null : editing}
          defaultSortOrder={nextSortOrder}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
    </div>
  );
}
