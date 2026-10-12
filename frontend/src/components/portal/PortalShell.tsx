"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Globe, Mail, MapPin, MessageCircle, Phone, PlaneLanding } from "lucide-react";
import Header from "@/components/Header";
import Logo, { LogoIcon } from "@/components/Logo";
import { Spinner } from "@/components/ui";
import { Toaster } from "@/components/ui/toast";
import { useTenant } from "@/components/portal/TenantProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

function Unavailable() {
  const { agency, reason } = useTenant();
  const { t } = useLanguage();
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-16">
      <div className="w-full max-w-md rounded-3xl border border-border bg-surface p-8 text-center shadow-sm">
        <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand/10 text-brand">
          <PlaneLanding className="h-7 w-7" />
        </span>
        <h1 className="text-lg font-bold">{t("portal.unavailableTitle")}</h1>
        <p className="mt-2 text-sm text-muted">{reason ?? t("portal.unavailableDefaultReason")}</p>
        {agency && (agency.contact_email || agency.contact_phone || agency.website || agency.whatsapp_number) && (
          <div className="mt-5 space-y-2 rounded-2xl bg-background p-4 text-left text-sm">
            {agency.whatsapp_number && (
              <a
                href={`https://wa.me/${agency.whatsapp_number}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-2 hover:text-brand"
              >
                <MessageCircle className="h-4 w-4 text-muted" /> {t("portal.messageOnWhatsapp")}
              </a>
            )}
            {agency.contact_email && (
              <a href={`mailto:${agency.contact_email}`} className="flex items-center gap-2 hover:text-brand">
                <Mail className="h-4 w-4 text-muted" /> {agency.contact_email}
              </a>
            )}
            {agency.contact_phone && (
              <a href={`tel:${agency.contact_phone}`} className="flex items-center gap-2 hover:text-brand">
                <Phone className="h-4 w-4 text-muted" /> {agency.contact_phone}
              </a>
            )}
            {agency.website && (
              <a href={agency.website} target="_blank" rel="noreferrer" className="flex items-center gap-2 hover:text-brand">
                <Globe className="h-4 w-4 text-muted" /> {agency.website.replace(/^https?:\/\//, "")}
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function PoweredBy() {
  const { t } = useLanguage();
  return (
    <Link
      href="/for-agencies?agency="
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 text-[11px] text-muted transition hover:text-foreground"
    >
      <LogoIcon className="h-4 w-4" />
      {t("portal.poweredByPrefix")} <span className="font-semibold">Plan To Travel</span>
    </Link>
  );
}

function PortalFooter() {
  const { agency } = useTenant();
  const { t } = useLanguage();
  if (agency) {
    return (
      <footer className="border-t border-border px-6 py-5">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 text-xs text-muted sm:flex-row">
          <span>
            © {agency.name}
            {agency.contact_email && (
              <>
                {" · "}
                <a href={`mailto:${agency.contact_email}`} className="hover:text-foreground">
                  {agency.contact_email}
                </a>
              </>
            )}
          </span>
          <PoweredBy />
        </div>
      </footer>
    );
  }
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-border bg-surface/40">
      <div className="mx-auto grid max-w-7xl gap-10 px-6 py-12 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))]">
        <div className="sm:col-span-2 lg:col-span-1">
          <Logo />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-muted">{t("portal.footerTagline")}</p>
        </div>

        <FooterColumn
          title={t("portal.footerProduct")}
          links={[
            { label: t("nav.forAgencies"), href: "/for-agencies" },
            { label: t("portal.linkPricing"), href: "/for-agencies#pricing" },
            { label: t("portal.linkFaq"), href: "/for-agencies#faq" },
            { label: t("portal.linkTryPlanner"), href: "/" },
          ]}
        />
        <FooterColumn
          title={t("portal.footerCompany")}
          links={[
            { label: t("portal.linkCreateAccount"), href: "/signup" },
            { label: t("portal.linkAgencySignIn"), href: "/login" },
            { label: t("portal.linkPrivacyPolicy"), href: "/privacy" },
            { label: t("portal.linkRefundPolicy"), href: "/refund-policy" },
          ]}
        />

        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted">{t("portal.footerContact")}</p>
          <ul className="mt-4 space-y-2.5 text-sm">
            <li>
              <a href="mailto:dev.rubeel@gmail.com" className="flex items-center gap-2 text-muted hover:text-foreground">
                <Mail className="h-4 w-4 shrink-0" aria-hidden />
                dev.rubeel@gmail.com
              </a>
            </li>
            <li>
              <a href="tel:+9715454406" className="flex items-center gap-2 text-muted hover:text-foreground">
                <Phone className="h-4 w-4 shrink-0" aria-hidden />
                +971 5454406
              </a>
            </li>
            <li className="flex items-center gap-2 text-muted">
              <MapPin className="h-4 w-4 shrink-0" aria-hidden />
              {t("portal.location")}
            </li>
          </ul>
        </div>
      </div>

      <div className="border-t border-border px-6 py-5">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 text-xs text-muted sm:flex-row">
          <span>{t("portal.copyright").replace("{year}", String(year))}</span>
          <span>{t("portal.footerSlogan")}</span>
        </div>
      </div>
    </footer>
  );
}

function FooterColumn({ title, links }: { title: string; links: { label: string; href: string }[] }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wider text-muted">{title}</p>
      <ul className="mt-4 space-y-2.5 text-sm">
        {links.map((l) => (
          <li key={l.label}>
            <Link href={l.href} className="text-muted hover:text-foreground">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Frame({
  children,
  fullHeight,
  apiOnline,
}: {
  children: ReactNode;
  fullHeight?: boolean;
  apiOnline?: boolean | null;
}) {
  const tenant = useTenant();
  const body = tenant.loading ? (
    <div className="flex flex-1 items-center justify-center py-24">
      <Spinner />
    </div>
  ) : !tenant.available ? (
    <Unavailable />
  ) : (
    children
  );

  if (fullHeight) {
    return (
      <div className="flex h-dvh flex-col">
        <Header apiOnline={apiOnline} />
        <main className="flex min-h-0 flex-1">{body}</main>
        {tenant.agency && (
          <div className="flex justify-center border-t border-border bg-surface/60 py-1.5">
            <PoweredBy />
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="flex min-h-dvh flex-col">
      <Header apiOnline={apiOnline} />
      <main className="flex flex-1 flex-col">{body}</main>
      <PortalFooter />
    </div>
  );
}

/** Wraps a traveler-facing page: tenant branding, portal tabs, and the
 * "planner unavailable" gate for a pending/suspended/invalid agency key.
 * Children only mount once the tenant is known to be available, so their
 * data-loading effects never fire against an unusable widget.
 *
 * Reads tenant state via `useTenant()` rather than instantiating its own
 * `TenantProvider` — the five routes that switch between each other via
 * the header nav (Plan with AI, Flights, Hotels, Packages, Quick plan)
 * share ONE provider from `app/(planner)/layout.tsx`, which stays mounted
 * across client-side navigation between them (a Next.js layout, unlike a
 * page, doesn't unmount on a sibling-route navigation) — that's what
 * stops the agency branding flash-to-generic-then-back that a fresh
 * `TenantProvider` per page used to cause. A page rendered OUTSIDE that
 * route group (for-agencies, privacy) has no such ancestor; `useTenant()`
 * degrades gracefully to its documented default (`agency: null`) in that
 * case rather than throwing, which is the correct behavior there too —
 * those pages were never meant to show per-agency branding anyway.
 *
 * WhatsAppFloatingButton also lives in that same layout rather than here,
 * for the same reason — see the comment there. */
export default function PortalShell({
  children,
  fullHeight = false,
  apiOnline,
}: {
  children: ReactNode;
  fullHeight?: boolean;
  apiOnline?: boolean | null;
}) {
  return (
    <>
      <Frame fullHeight={fullHeight} apiOnline={apiOnline}>
        {children}
      </Frame>
      <Toaster />
    </>
  );
}
