"use client";

import Link from "next/link";
import {
  ArrowRight,
  ArrowUp,
  Globe,
  Headset,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Plane,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import Logo, { LogoIcon } from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { useTenant } from "@/components/portal/TenantProvider";
import { useSite } from "@/components/portal/SiteProvider";
import LegalBlock from "@/components/portal/site/LegalBlock";
import { safeHref } from "@/lib/siteTheme";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type { AgencyFeatureKey } from "@/lib/b2bApi";

// The platform's own public contact details. Override with
// NEXT_PUBLIC_CONTACT_EMAIL / NEXT_PUBLIC_CONTACT_PHONE (and rebuild) once the
// company domain mailbox exists — no code change needed.
const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "dev.rubeel@gmail.com";
const CONTACT_PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE ?? "+971 5454406";

interface FooterLink {
  label: string;
  href: string;
}

function LinkColumn({ title, links }: { title: string; links: FooterLink[] }) {
  return (
    <nav aria-label={title}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground/60">{title}</p>
      <ul className="mt-4 space-y-2.5">
        {links.map((l) => (
          <li key={l.label}>
            <Link
              href={l.href}
              className="group inline-flex items-center gap-1 text-sm text-muted transition hover:text-foreground"
            >
              <span className="relative">
                {l.label}
                <span className="absolute -bottom-0.5 start-0 h-px w-0 bg-brand transition-all duration-200 group-hover:w-full" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function ContactItem({ icon: Icon, href, children }: { icon: LucideIcon; href?: string; children: React.ReactNode }) {
  const inner = (
    <>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0 break-words">{children}</span>
    </>
  );
  const cls = "flex items-center gap-3 text-sm text-muted";
  return (
    <li>
      {href ? (
        <a href={href} className={`${cls} transition hover:text-foreground`}>
          {inner}
        </a>
      ) : (
        <span className={cls}>{inner}</span>
      )}
    </li>
  );
}

function BackToTop() {
  const { t } = useLanguage();
  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-semibold text-muted transition hover:border-brand/50 hover:text-brand"
    >
      <ArrowUp className="h-3.5 w-3.5" aria-hidden />
      {t("portal.backToTop")}
    </button>
  );
}

export function PoweredBy() {
  const { t } = useLanguage();
  return (
    <Link
      href="/for-agencies"
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 text-[11px] text-muted transition hover:text-foreground"
    >
      <LogoIcon className="h-4 w-4" />
      {t("portal.poweredByPrefix")} <span className="font-semibold">Plan To Travel</span>
    </Link>
  );
}

const TAB_FEATURES: { href: string; key: string; feature: AgencyFeatureKey }[] = [
  { href: "/", key: "nav.planWithAi", feature: "plan_with_ai" },
  { href: "/flights", key: "nav.flights", feature: "flights" },
  { href: "/hotels", key: "nav.hotels", feature: "hotels" },
  { href: "/packages", key: "nav.packages", feature: "packages" },
  { href: "/popular-searches", key: "nav.popularSearches", feature: "popular_searches" },
];

/** Footer for an agency's own white-labelled planner: their name and contact
 * details first, the same trip tabs (only the ones they've enabled), and a
 * quiet "Powered by" credit. */
function AgencyFooter() {
  const { agency, href } = useTenant();
  const { site, customized } = useSite();
  const { t } = useLanguage();
  if (!agency) return null;
  const cfg = customized ? site?.config ?? null : null;
  const name = cfg?.identity.display_name || agency.name;
  const year = new Date().getFullYear();
  const tabs = TAB_FEATURES.filter((x) => agency.enabled_features[x.feature] ?? true);
  const footerPages = (site?.pages ?? []).filter((p) => p.show_in_footer);
  const showContact = cfg ? cfg.footer.show_contact : true;
  const hasContact = showContact && Boolean(agency.contact_email || agency.contact_phone || agency.website || agency.whatsapp_number);
  const socials = cfg && cfg.footer.show_socials ? Object.entries(cfg.identity.socials).filter(([, url]) => url) : [];
  const linkHref = (u: string) => (u.startsWith("/") ? href(u) : safeHref(u));

  return (
    <footer
      className="border-t border-border bg-surface/50"
      style={cfg ? { background: "var(--site-footer-bg, transparent)", color: "var(--site-footer-text, inherit)" } : undefined}
    >
      <div aria-hidden className="h-px w-full bg-linear-to-r from-transparent via-brand/40 to-transparent" />
      <div className="mx-auto grid max-w-7xl gap-8 px-5 py-10 sm:px-6 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
        <div>
          <div className="flex items-center gap-3">
            {agency.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
              <img src={agency.logo_url} alt="" className="h-10 w-10 rounded-xl border border-border bg-surface object-contain" />
            ) : (
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand text-sm font-bold text-brand-foreground">
                {agency.name.split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("")}
              </span>
            )}
            <p className="font-display text-lg font-semibold tracking-tight">{name}</p>
          </div>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted">{cfg?.footer.intro || t("portal.agencyFooterTagline")}</p>
          {socials.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label={t("site.follow")}>
              {socials.map(([network, url]) => (
                <li key={network}>
                  <a href={safeHref(url)} target="_blank" rel="noopener noreferrer nofollow" className="capitalize text-muted hover:text-foreground">{network}</a>
                </li>
              ))}
            </ul>
          )}
          {cfg && cfg.footer.show_hours && cfg.identity.hours && <p className="mt-3 text-xs text-muted">{t("site.hours")}: {cfg.identity.hours}</p>}
          {cfg && cfg.footer.show_address && cfg.identity.location && <p className="mt-1 text-xs text-muted">{cfg.identity.location}</p>}
          {cfg?.identity.license_note && <p className="mt-2 text-xs text-muted">{cfg.identity.license_note}</p>}
        </div>

        <LinkColumn
          title={t("nav.explore")}
          links={[
            ...tabs.map((x) => ({ label: t(x.key), href: href(x.href === "/" && cfg?.home.enabled ? "/plan" : x.href) })),
            ...footerPages.map((p) => ({ label: p.title, href: href(`/pages/${p.slug}`) })),
          ]}
        />
        {cfg?.footer.columns.filter((c) => c.links.some((l) => l.visible)).map((c) => (
          <LinkColumn key={c.title} title={c.title} links={c.links.filter((l) => l.visible).map((l) => ({ label: l.label, href: linkHref(l.url) }))} />
        ))}

        {hasContact && (
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground/60">{t("portal.footerContact")}</p>
            <ul className="mt-4 space-y-3">
              {agency.whatsapp_number && (
                <ContactItem icon={MessageCircle} href={`https://wa.me/${agency.whatsapp_number}`}>
                  {t("portal.messageOnWhatsapp")}
                </ContactItem>
              )}
              {agency.contact_email && (
                <ContactItem icon={Mail} href={`mailto:${agency.contact_email}`}>
                  {agency.contact_email}
                </ContactItem>
              )}
              {agency.contact_phone && (
                <ContactItem icon={Phone} href={`tel:${agency.contact_phone}`}>
                  {agency.contact_phone}
                </ContactItem>
              )}
              {agency.website && (
                <ContactItem icon={Globe} href={agency.website}>
                  {agency.website.replace(/^https?:\/\//, "")}
                </ContactItem>
              )}
            </ul>
          </div>
        )}
      </div>

      <div className="border-t border-border">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-5 py-4 text-xs text-muted sm:flex-row sm:px-6">
          <span>{cfg?.footer.copyright || `© ${year} ${name}`}</span>
        </div>
      </div>
      <LegalBlock />
    </footer>
  );
}

/** The platform's own footer: a call-to-action band, four link columns, a
 * trust strip and a utility bar. Stacks cleanly down to a phone. */
function PlatformFooter() {
  const { t } = useLanguage();
  const year = new Date().getFullYear();

  const explore: FooterLink[] = [
    { label: t("nav.planWithAi"), href: "/" },
    { label: t("nav.flights"), href: "/flights" },
    { label: t("nav.hotels"), href: "/hotels" },
    { label: t("nav.packages"), href: "/packages" },
    { label: t("nav.popularSearches"), href: "/popular-searches" },
  ];
  const agencies: FooterLink[] = [
    { label: t("portal.linkOverview"), href: "/for-agencies" },
    { label: t("portal.linkPricing"), href: "/for-agencies#pricing" },
    { label: t("portal.linkFaq"), href: "/for-agencies#faq" },
    { label: t("portal.linkCreateAccount"), href: "/signup" },
    { label: t("portal.linkAgencySignIn"), href: "/login" },
  ];
  const legal: FooterLink[] = [
    { label: t("portal.linkPrivacyPolicy"), href: "/privacy" },
    { label: t("portal.linkRefundPolicy"), href: "/refund-policy" },
  ];
  const trust = [
    { icon: ShieldCheck, text: t("portal.trustSecure") },
    { icon: Plane, text: t("portal.trustFares") },
    { icon: Headset, text: t("portal.trustSupport") },
  ];

  return (
    <footer className="relative border-t border-border bg-surface/50">
      <div aria-hidden className="absolute inset-x-0 top-0 h-px bg-linear-to-r from-transparent via-brand/50 to-transparent" />

      <div className="mx-auto max-w-7xl px-5 pt-12 sm:px-6">
        {/* Call to action */}
        <div className="relative overflow-hidden rounded-3xl bg-linear-to-br from-[#d6136c] via-[#e0457b] to-[#ff8a3d] p-7 text-white shadow-xl shadow-brand/20 sm:p-10">
          <div aria-hidden className="pointer-events-none absolute -end-10 -top-16 h-56 w-56 rounded-full bg-white/15 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -bottom-20 start-1/3 h-48 w-48 rounded-full bg-[#ffd9a0]/25 blur-3xl" />
          <div className="relative flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
            <div className="max-w-xl">
              <h2 className="font-display text-2xl font-normal leading-tight tracking-tight sm:text-3xl">{t("portal.ctaTitle")}</h2>
              <p className="mt-2 text-sm leading-relaxed text-white/85">{t("portal.ctaText")}</p>
            </div>
            <div className="flex flex-col gap-2.5 sm:flex-row md:shrink-0">
              <Link
                href="/"
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-white px-5 text-sm font-semibold text-[#1a1424] shadow-md transition hover:bg-white/90"
              >
                {t("portal.ctaPrimary")}
                <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
              </Link>
              <Link
                href="/for-agencies"
                className="inline-flex h-11 items-center justify-center rounded-xl border-2 border-white/60 px-5 text-sm font-semibold text-white transition hover:bg-white hover:text-[#1a1424]"
              >
                {t("portal.ctaSecondary")}
              </Link>
            </div>
          </div>
        </div>

        {/* Link grid */}
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 py-12 lg:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))_minmax(0,1.3fr)]">
          <div className="col-span-2 lg:col-span-1">
            <Logo />
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted">{t("portal.footerTagline")}</p>
          </div>

          <LinkColumn title={t("nav.explore")} links={explore} />
          <LinkColumn title={t("portal.footerForAgencies")} links={agencies} />
          <LinkColumn title={t("portal.footerLegal")} links={legal} />

          <div className="col-span-2 lg:col-span-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground/60">{t("portal.footerContact")}</p>
            <ul className="mt-4 space-y-3">
              <ContactItem icon={Mail} href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </ContactItem>
              <ContactItem icon={Phone} href={`tel:${CONTACT_PHONE.replace(/\s/g, "")}`}>
                <span dir="ltr">{CONTACT_PHONE}</span>
              </ContactItem>
              <ContactItem icon={MapPin}>{t("portal.location")}</ContactItem>
            </ul>
          </div>
        </div>

        {/* Trust strip */}
        <ul className="grid gap-3 border-t border-border py-6 sm:grid-cols-3">
          {trust.map((x) => (
            <li key={x.text} className="flex items-center gap-3 text-sm text-muted">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                <x.icon className="h-[18px] w-[18px]" aria-hidden />
              </span>
              {x.text}
            </li>
          ))}
        </ul>
      </div>

      {/* Utility bar */}
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-7xl flex-col items-center gap-3 px-5 py-4 text-xs text-muted sm:px-6 md:flex-row md:justify-between">
          <div className="flex flex-col items-center gap-1 text-center md:items-start md:text-start">
            <span>{t("portal.copyright").replace("{year}", String(year))}</span>
            <span className="text-muted/80">{t("portal.footerSlogan")}</span>
          </div>
          <div className="flex items-center gap-2">
            <LanguageToggle />
            <ThemeToggle />
            <BackToTop />
          </div>
        </div>
      </div>
    </footer>
  );
}

export default function PortalFooter() {
  const { agency } = useTenant();
  return agency ? <AgencyFooter /> : <PlatformFooter />;
}
