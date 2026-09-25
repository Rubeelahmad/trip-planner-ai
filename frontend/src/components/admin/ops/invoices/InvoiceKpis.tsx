"use client";

import { useState } from "react";
import { Banknote, Calculator, CalendarCheck, Hourglass } from "lucide-react";
import { Skeleton, StatCard, Card } from "@/components/ui";
import type { Invoice } from "@/lib/b2bApi";
import { formatMoney, formatNumber } from "@/lib/format";
import { currentMonth, sumByCurrency } from "@/components/admin/ops/utils";

const plural = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** "$1,200" — or "$1,200 + €300" when invoices span several currencies. */
function totalLabel(list: Invoice[]): string {
  const totals = sumByCurrency(list);
  if (totals.length === 0) return formatMoney(0, "USD");
  return totals.map(([currency, cents]) => formatMoney(cents, currency)).join(" + ");
}

export function InvoiceKpisSkeleton() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <Card key={i}>
          <Skeleton className="h-3 w-28" />
          <Skeleton className="mt-3 h-7 w-32" />
          <Skeleton className="mt-2 h-3 w-24" />
        </Card>
      ))}
    </div>
  );
}

export default function InvoiceKpis({ invoices }: { invoices: Invoice[] }) {
  // The month is fixed for the life of the page — read once, lazily.
  const [month] = useState(currentMonth);

  const pending = invoices.filter((i) => i.status === "pending");
  const paid = invoices.filter((i) => i.status === "paid");
  const paidThisMonth = paid.filter((i) => i.paid_at && new Date(i.paid_at).getTime() >= month.start);

  // Average in the main currency (by revenue) — mixing currencies would be meaningless.
  const [mainCurrency] = sumByCurrency(paid)[0] ?? ["USD", 0];
  const paidMain = paid.filter((i) => i.currency === mainCurrency);
  const mainTotal = paidMain.reduce((s, i) => s + i.amount_cents, 0);
  const multiCurrency = new Set(paid.map((i) => i.currency)).size > 1;

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard
        label="Awaiting payment"
        value={totalLabel(pending)}
        icon={Hourglass}
        tone="warning"
        hint={plural(pending.length, "open invoice", "open invoices")}
      />
      <StatCard
        label="Collected this month"
        value={totalLabel(paidThisMonth)}
        icon={CalendarCheck}
        tone="success"
        hint={`${plural(paidThisMonth.length, "payment", "payments")} in ${month.label}`}
      />
      <StatCard
        label="Collected all time"
        value={totalLabel(paid)}
        icon={Banknote}
        tone="brand"
        hint={plural(paid.length, "paid invoice", "paid invoices")}
      />
      <StatCard
        label="Average paid invoice"
        value={paidMain.length ? formatMoney(Math.round(mainTotal / paidMain.length), mainCurrency) : "—"}
        icon={Calculator}
        tone="info"
        hint={
          paidMain.length
            ? multiCurrency
              ? `Across ${plural(paidMain.length, mainCurrency + " invoice", mainCurrency + " invoices")}`
              : `Across ${plural(paidMain.length, "paid invoice", "paid invoices")}`
            : "No paid invoices yet"
        }
      />
    </div>
  );
}
