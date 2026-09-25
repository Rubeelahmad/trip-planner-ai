"use client";

import Link from "next/link";
import { ArrowLeft, CalendarDays, CirclePlay, ExternalLink, Globe, Mail, Phone, ShieldCheck, ShieldOff } from "lucide-react";
import { Badge, Button, PageHeader } from "@/components/ui";
import { AgencyStatusBadge } from "@/components/dashboard/status";
import type { Agency } from "@/lib/b2bApi";
import { BILLING_LABELS, formatDate } from "@/lib/format";
import { AgencyAvatar, LinkButton, type ConfirmSpec } from "../shared";
import { approveSpec, reactivateSpec, suspendSpec } from "../statusActions";
import { externalHref, websiteHost } from "../utils";

export default function AgencyHeader({
  agency,
  onConfirm,
  onChanged,
}: {
  agency: Agency;
  onConfirm: (spec: ConfirmSpec) => void;
  onChanged: () => void;
}) {
  const website = externalHref(agency.website);
  const host = websiteHost(agency.website);

  return (
    <PageHeader
      eyebrow={
        <Link
          href="/admin/agencies"
          className="inline-flex items-center gap-1 rounded-md transition hover:text-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          All agencies
        </Link>
      }
      title={
        <span className="flex items-center gap-4">
          <AgencyAvatar name={agency.name} color={agency.brand_color} logoUrl={agency.logo_url} size="lg" />
          <span className="min-w-0">
            <span className="block break-words">{agency.name}</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-2 text-sm font-normal tracking-normal">
              <AgencyStatusBadge status={agency.status} />
              {agency.plan_name ? (
                <Badge tone="brand">
                  {agency.plan_name}
                  {agency.plan_billing_type ? ` · ${BILLING_LABELS[agency.plan_billing_type]}` : ""}
                </Badge>
              ) : (
                <Badge tone="neutral">No plan</Badge>
              )}
            </span>
          </span>
        </span>
      }
      description={
        <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {website && host && (
            <a
              href={website}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-brand"
            >
              <Globe className="h-3.5 w-3.5" aria-hidden />
              {host}
            </a>
          )}
          <a href={`mailto:${agency.contact_email}`} className="inline-flex items-center gap-1.5 hover:text-brand">
            <Mail className="h-3.5 w-3.5" aria-hidden />
            {agency.contact_email}
          </a>
          {agency.contact_phone && (
            <a href={`tel:${agency.contact_phone.replace(/\s+/g, "")}`} className="inline-flex items-center gap-1.5 hover:text-brand">
              <Phone className="h-3.5 w-3.5" aria-hidden />
              {agency.contact_phone}
            </a>
          )}
          <span className="inline-flex items-center gap-1.5">
            <CalendarDays className="h-3.5 w-3.5" aria-hidden />
            Joined {formatDate(agency.created_at)}
          </span>
        </span>
      }
      actions={
        <>
          {agency.status === "pending" && (
            <Button variant="success" icon={ShieldCheck} onClick={() => onConfirm(approveSpec(agency, onChanged))}>
              Approve
            </Button>
          )}
          {agency.status === "active" && (
            <Button variant="danger" icon={ShieldOff} onClick={() => onConfirm(suspendSpec(agency, onChanged))}>
              Suspend
            </Button>
          )}
          {agency.status === "suspended" && (
            <Button variant="success" icon={CirclePlay} onClick={() => onConfirm(reactivateSpec(agency, onChanged))}>
              Reactivate
            </Button>
          )}
          <LinkButton
            href={`/?agency=${encodeURIComponent(agency.public_key)}`}
            external
            icon={ExternalLink}
            aria-label={`Open ${agency.name}'s planner in a new tab`}
          >
            Open planner
          </LinkButton>
        </>
      }
    />
  );
}
