"use client";

import Link from "next/link";
import { Clock } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { useTenant } from "@/components/portal/TenantProvider";
import { ErrorNotice, Spinner } from "@/components/ui";
import { bookingsApi } from "@/lib/bookingsApi";
import { useApi } from "@/lib/useApi";

/** The platform's published refund policy, as served by the API (the same text the invoices and notifications quote). */
export default function RefundPolicyPage() {
  const tenant = useTenant();
  const policy = useApi(() => bookingsApi.refundPolicy(), []);
  const p = policy.data;

  return (
    <PortalShell>
      <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-6">
        <h1 className="font-display text-4xl tracking-tight">Refund policy</h1>
        {policy.error ? (
          <div className="mt-8"><ErrorNotice message={policy.error} onRetry={policy.reload} /></div>
        ) : !p ? (
          <div className="flex justify-center py-24"><Spinner /></div>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted">Version {p.version}</p>
            <p className="mt-6 leading-relaxed">{p.summary}</p>
            <p className="mt-5 flex items-start gap-2 rounded-2xl border border-border bg-surface p-4 text-sm">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
              <span>We aim to update you within <strong>{p.review_hours} hours</strong> of your request. A request is not a refund: nothing is returned until it has been reviewed and approved.</span>
            </p>
            <ol className="mt-10 space-y-8">
              {p.sections.map((s, i) => (
                <li key={s.title}>
                  <h2 className="text-xl font-semibold">{i + 1}. {s.title}</h2>
                  <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-muted">{s.body}</p>
                </li>
              ))}
            </ol>
            <div className="mt-12 border-t border-border pt-8">
              <Link href={tenant.href("/refund")} className="inline-flex items-center justify-center rounded-full bg-brand px-5 py-2.5 text-sm font-semibold text-brand-foreground transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">
                Request a refund
              </Link>
            </div>
          </>
        )}
      </div>
    </PortalShell>
  );
}
