"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import { Badge, Card, EmptyState, ErrorNotice, PageHeader, Skeleton, TD, TH, THead, TR, Table } from "@/components/ui";
import { Pagination, RelativeTime, mailtoHref } from "@/components/agency/insights/shared";
import { adminApi, type ContactMessage } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";

const PAGE_SIZE = 25;
const STATUS_TONE: Record<ContactMessage["email_status"], "success" | "danger" | "neutral" | "warning"> = {
  sent: "success",
  failed: "danger",
  disabled: "neutral",
  pending: "warning",
};

export default function ContactMessagesPage() {
  const [page, setPage] = useState(0);
  const list = useApi(() => adminApi.contactMessages({ limit: PAGE_SIZE, offset: page * PAGE_SIZE }), [page]);
  const rows = list.data?.messages ?? [];
  const total = list.data?.total ?? 0;
  const [open, setOpen] = useState<number | null>(null);

  return (
    <div className="space-y-6">
      <PageHeader title="Contact messages" description="Messages sent from the public Contact Us page. Each is saved even if the notification email fails." />
      {list.error && <ErrorNotice message={list.error} onRetry={list.reload} />}
      <Card>
        {list.loading && !list.data ? (
          <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : rows.length === 0 ? (
          <EmptyState icon={Mail} title="No messages yet" description="New Contact Us messages will appear here." />
        ) : (
          <Table>
            <THead>
              <TH>Received</TH>
              <TH>From</TH>
              <TH>Company</TH>
              <TH>Interest</TH>
              <TH>Email to team</TH>
            </THead>
            <tbody>
              {rows.map((m) => (
                <TR key={m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
                  <TD><RelativeTime iso={m.created_at} /></TD>
                  <TD>
                    <div className="font-semibold">{m.name}</div>
                    <a href={mailtoHref(m.email) ?? undefined} className="text-xs text-brand hover:underline" onClick={(e) => e.stopPropagation()}>{m.email}</a>
                    {open === m.id && <p className="mt-2 max-w-xl whitespace-pre-wrap text-sm text-muted">{m.message}</p>}
                  </TD>
                  <TD>{m.company ?? "-"}</TD>
                  <TD>{(m.interest ?? "-").replace(/_/g, " ")}</TD>
                  <TD><Badge tone={STATUS_TONE[m.email_status]}>{m.email_status}</Badge></TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {total > PAGE_SIZE && <Pagination offset={page * PAGE_SIZE} limit={PAGE_SIZE} total={total} onChange={(o) => setPage(o / PAGE_SIZE)} busy={list.loading} noun={total === 1 ? "message" : "messages"} />}
    </div>
  );
}
