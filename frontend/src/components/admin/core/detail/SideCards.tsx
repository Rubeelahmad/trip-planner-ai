"use client";

import Link from "next/link";
import { ArrowRight, KeyRound, MapPin, Package } from "lucide-react";
import { Card, CardHeader, CopyField, EmptyState } from "@/components/ui";
import { PackageStatusBadge } from "@/components/dashboard/status";
import type { Agency, TravelPackage } from "@/lib/b2bApi";
import { formatDate, formatPrice } from "@/lib/format";

function promotionWindow(p: TravelPackage): string {
  if (p.status === "pending") return "Awaiting review";
  if (p.status === "rejected" || p.status === "removed") return p.reviewed_at ? `Reviewed ${formatDate(p.reviewed_at)}` : "—";
  if (p.starts_at && p.ends_at) {
    const sameYear = new Date(p.starts_at).getFullYear() === new Date(p.ends_at).getFullYear();
    return `${formatDate(p.starts_at, sameYear ? { year: undefined } : {})} – ${formatDate(p.ends_at)}`;
  }
  if (p.starts_at) return `From ${formatDate(p.starts_at)}`;
  if (p.ends_at) return `Until ${formatDate(p.ends_at)}`;
  return "No end date";
}

export function PackagesCard({ packages, agencyName }: { packages: TravelPackage[]; agencyName: string }) {
  const pending = packages.filter((p) => p.effective_status === "pending").length;
  return (
    <Card>
      <CardHeader
        icon={Package}
        title="Packages"
        description={
          packages.length
            ? `${packages.length} submitted${pending ? ` · ${pending} awaiting review` : ""}`
            : "Travel packages submitted for promotion"
        }
      />
      {packages.length === 0 ? (
        <EmptyState
          icon={Package}
          className="py-8"
          title="No packages submitted"
          description={`When ${agencyName} submits a travel package for promotion, it shows up here for review.`}
        />
      ) : (
        <ul className="-mx-2 space-y-1">
          {packages.map((p) => (
            <li key={p.id} className="rounded-xl px-2 py-2.5">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 text-sm font-semibold leading-snug">{p.title}</p>
                <PackageStatusBadge status={p.effective_status} />
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3 w-3" aria-hidden />
                  {p.destination}
                </span>
                <span aria-hidden>·</span>
                <span className="tabular-nums">
                  {p.duration_days} {p.duration_days === 1 ? "day" : "days"} · {formatPrice(p.price, p.currency)}
                </span>
              </p>
              <p className="mt-0.5 text-[11px] text-muted">{promotionWindow(p)}</p>
            </li>
          ))}
        </ul>
      )}
      <Link
        href="/admin/packages"
        className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
      >
        {pending ? "Review in Package requests" : "Open Package requests"}
        <ArrowRight className="h-3.5 w-3.5" aria-hidden />
      </Link>
    </Card>
  );
}

export function PublicKeyCard({ agency }: { agency: Agency }) {
  const directLink = `${window.location.origin}/?agency=${encodeURIComponent(agency.public_key)}`;
  return (
    <Card>
      <CardHeader
        icon={KeyRound}
        title="Planner key"
        description="Identifies this agency's embedded planner and direct links"
      />
      <div className="space-y-3">
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Publishable key</p>
          <CopyField value={agency.public_key} />
        </div>
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Direct link</p>
          <CopyField value={directLink} />
        </div>
        <p className="text-[11px] text-muted">
          Safe to share publicly. The agency can rotate it from their Embed &amp; branding settings, which breaks
          old embeds.
        </p>
      </div>
    </Card>
  );
}
