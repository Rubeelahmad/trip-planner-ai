"use client";

import Link from "next/link";
import { Ban, CircleCheck } from "lucide-react";
import { Badge, Button, Table, TD, TH, THead, TR } from "@/components/ui";
import { InvoiceStatusBadge } from "@/components/dashboard/status";
import type { Invoice } from "@/lib/b2bApi";
import { BILLING_LABELS, formatDate, formatMoney, formatNumber, timeAgo } from "@/lib/format";
import { formatDateTimeFull } from "@/components/admin/ops/utils";

export default function InvoiceTable({
  invoices,
  onMarkPaid,
  onCancel,
}: {
  invoices: Invoice[];
  onMarkPaid: (invoice: Invoice) => void;
  onCancel: (invoice: Invoice) => void;
}) {
  return (
    <Table>
      <THead>
        <TH>Invoice</TH>
        <TH>Agency</TH>
        <TH>Description</TH>
        <TH>Plan</TH>
        <TH className="text-right">Amount</TH>
        <TH className="text-right">Credits</TH>
        <TH>Status</TH>
        <TH>Created</TH>
        <TH>Paid</TH>
        <TH className="text-right">
          <span className="sr-only">Actions</span>
        </TH>
      </THead>
      <tbody>
        {invoices.map((inv) => (
          <TR key={inv.id}>
            <TD className="whitespace-nowrap font-semibold tabular-nums">#{inv.id}</TD>
            <TD className="whitespace-nowrap">
              <Link
                href={`/admin/agencies/${inv.agency_id}`}
                className="font-semibold text-foreground transition hover:text-brand"
              >
                {inv.agency_name}
              </Link>
            </TD>
            <TD className="max-w-[16rem]">
              <span className="block truncate text-foreground/80" title={inv.description}>
                {inv.description}
              </span>
            </TD>
            <TD className="whitespace-nowrap">
              {inv.plan_name ? (
                <div className="flex items-center gap-2">
                  <span className="font-medium">{inv.plan_name}</span>
                  {inv.plan_billing_type && (
                    <Badge tone={inv.plan_billing_type === "credits" ? "info" : "brand"}>
                      {BILLING_LABELS[inv.plan_billing_type]}
                    </Badge>
                  )}
                </div>
              ) : (
                <Badge>Custom</Badge>
              )}
            </TD>
            <TD className="whitespace-nowrap text-right font-semibold tabular-nums">
              {formatMoney(inv.amount_cents, inv.currency)}
            </TD>
            <TD className="whitespace-nowrap text-right tabular-nums">{formatNumber(inv.credits)}</TD>
            <TD>
              <InvoiceStatusBadge status={inv.status} />
            </TD>
            <TD className="whitespace-nowrap text-xs text-muted">
              <span title={formatDateTimeFull(inv.created_at)}>{timeAgo(inv.created_at)}</span>
            </TD>
            <TD className="whitespace-nowrap text-xs text-muted">
              {inv.paid_at ? (
                <span title={formatDateTimeFull(inv.paid_at)} className="tabular-nums">
                  {formatDate(inv.paid_at)}
                </span>
              ) : (
                "—"
              )}
            </TD>
            <TD className="whitespace-nowrap text-right">
              {inv.status === "pending" ? (
                <div className="flex justify-end gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Ban}
                    onClick={() => onCancel(inv)}
                    aria-label={`Cancel invoice #${inv.id}`}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="success"
                    icon={CircleCheck}
                    onClick={() => onMarkPaid(inv)}
                    aria-label={`Mark invoice #${inv.id} as paid`}
                  >
                    Mark paid
                  </Button>
                </div>
              ) : null}
            </TD>
          </TR>
        ))}
      </tbody>
    </Table>
  );
}
