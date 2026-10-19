"use client";

import { useMemo, useState } from "react";
import { CircleCheck, HandCoins, Plus, Receipt, Search, SearchX } from "lucide-react";
import { Button, Card, EmptyState, ErrorNotice, Input, Notice, PageHeader, Skeleton, Tabs } from "@/components/ui";
import { adminApi, type Invoice, type InvoiceStatus } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatNumber } from "@/lib/format";
import InvoiceKpis, { InvoiceKpisSkeleton } from "@/components/admin/ops/invoices/InvoiceKpis";
import InvoiceTable from "@/components/admin/ops/invoices/InvoiceTable";
import NewInvoiceModal from "@/components/admin/ops/invoices/NewInvoiceModal";
import { CancelInvoiceDialog, MarkPaidDialog } from "@/components/admin/ops/invoices/InvoiceActionDialogs";

type InvoiceTab = InvoiceStatus | "all";

const TABS: { value: InvoiceTab; label: string }[] = [
  { value: "pending", label: "Awaiting payment" },
  { value: "paid", label: "Paid" },
  { value: "refunded", label: "Refunded" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "All" },
];

/** The API returns at most this many (newest first). */
const LIST_LIMIT = 200;

function TableSkeleton() {
  return (
    <Card padded={false} className="p-5">
      <div className="space-y-3" aria-busy="true" aria-label="Loading invoices">
        <Skeleton className="h-4 w-full" />
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    </Card>
  );
}

export default function AdminInvoicesPage() {
  const { data, error, loading, reload } = useApi(() => adminApi.invoices(), []);
  // null = not chosen yet: open on "Awaiting payment" when anything is due, otherwise "All".
  const [tab, setTab] = useState<InvoiceTab | null>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState<{ kind: "pay" | "cancel"; invoice: Invoice } | null>(null);

  const invoices = data?.invoices;

  const counts = useMemo(() => {
    const c: Record<InvoiceTab, number> = { pending: 0, paid: 0, cancelled: 0, refunded: 0, all: 0 };
    for (const inv of invoices ?? []) {
      c[inv.status] += 1;
      c.all += 1;
    }
    return c;
  }, [invoices]);

  const activeTab: InvoiceTab = tab ?? (!invoices || counts.pending > 0 ? "pending" : "all");
  const q = query.trim().toLowerCase();

  const visible = useMemo(() => {
    const list = (invoices ?? []).filter((i) => activeTab === "all" || i.status === activeTab);
    if (!q) return list;
    return list.filter(
      (i) =>
        i.agency_name.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q) ||
        (i.plan_name ?? "").toLowerCase().includes(q) ||
        `#${i.id}` === q ||
        String(i.id) === q
    );
  }, [invoices, activeTab, q]);

  function actionDone() {
    setAction(null);
    reload();
  }

  function created() {
    setCreating(false);
    setQuery("");
    setTab("pending");
    reload();
  }

  const tabLabel = TABS.find((t) => t.value === activeTab)?.label ?? "";

  return (
    <>
      <PageHeader
        title="Sales & invoices"
        description="Every invoice across your agencies — from plan checkouts in their billing page and ones you raise yourself."
        actions={
          <Button icon={Plus} onClick={() => setCreating(true)}>
            New invoice
          </Button>
        }
      />

      <div className="mb-6">
        <Notice tone="info" icon={HandCoins} title="Most invoices settle automatically">
          An invoice paid through Stripe or Paddle checkout (see Provider status for which is primary) is marked
          paid the moment payment clears — no action needed here. Only mark one paid manually if it was settled
          outside the platform (bank transfer, etc.); that grants its credits and starts or extends the agency&apos;s
          plan period.
        </Notice>
      </div>

      {error && (
        <div className="mb-4">
          <ErrorNotice message={error} onRetry={reload} />
        </div>
      )}

      <div className="mb-6">{invoices ? <InvoiceKpis invoices={invoices} /> : !error && <InvoiceKpisSkeleton />}</div>

      {invoices && invoices.length >= LIST_LIMIT && (
        <p className="mb-4 text-xs text-muted">
          Showing the {formatNumber(LIST_LIMIT)} most recent invoices — totals above cover these only.
        </p>
      )}

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs
          value={activeTab}
          onChange={setTab}
          options={TABS.map((t) => ({ value: t.value, label: t.label, count: invoices ? counts[t.value] : undefined }))}
          className="min-w-0"
        />
        <div className="min-w-0 w-full lg:w-80">
          <Input
            icon={Search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search agency, description or #id"
            aria-label="Search invoices"
          />
        </div>
      </div>

      {!invoices ? (
        !error && <TableSkeleton />
      ) : visible.length === 0 ? (
        <Card>
          {q ? (
            <EmptyState
              icon={SearchX}
              title={`No invoices match “${query.trim()}”`}
              description={
                activeTab === "all"
                  ? "Try an agency name, part of the description or an invoice number."
                  : `Searching in “${tabLabel}”. Try another term or search all invoices.`
              }
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="secondary" onClick={() => setQuery("")}>
                    Clear search
                  </Button>
                  {activeTab !== "all" && (
                    <Button variant="ghost" onClick={() => setTab("all")}>
                      Search all invoices
                    </Button>
                  )}
                </div>
              }
            />
          ) : counts.all === 0 ? (
            <EmptyState
              icon={Receipt}
              title="No invoices yet"
              description="Invoices appear when an agency checks out a plan from their billing page, or when you raise one yourself."
              action={
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  New invoice
                </Button>
              }
            />
          ) : activeTab === "pending" ? (
            <EmptyState
              icon={CircleCheck}
              title="Nothing awaiting payment"
              description="Every invoice is settled or cancelled."
              action={
                <Button variant="secondary" onClick={() => setTab("all")}>
                  View all invoices
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Receipt}
              title={`No ${tabLabel.toLowerCase()} invoices`}
              action={
                <Button variant="secondary" onClick={() => setTab("all")}>
                  View all invoices
                </Button>
              }
            />
          )}
        </Card>
      ) : (
        <Card padded={false} className={loading ? "opacity-70 transition" : "transition"}>
          <InvoiceTable
            invoices={visible}
            onMarkPaid={(invoice) => setAction({ kind: "pay", invoice })}
            onCancel={(invoice) => setAction({ kind: "cancel", invoice })}
          />
          <p className="border-t border-border px-4 py-3 text-xs text-muted tabular-nums">
            Showing {formatNumber(visible.length)} of {formatNumber(counts.all)} invoices
          </p>
        </Card>
      )}

      {creating && <NewInvoiceModal onClose={() => setCreating(false)} onCreated={created} />}
      {action?.kind === "pay" && (
        <MarkPaidDialog
          key={action.invoice.id}
          invoice={action.invoice}
          onClose={() => setAction(null)}
          onDone={actionDone}
        />
      )}
      {action?.kind === "cancel" && (
        <CancelInvoiceDialog
          key={action.invoice.id}
          invoice={action.invoice}
          onClose={() => setAction(null)}
          onDone={actionDone}
        />
      )}
    </>
  );
}
