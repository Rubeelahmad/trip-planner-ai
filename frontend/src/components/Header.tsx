"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { BedDouble, Briefcase, LogIn, Package, Plane, Sparkles, Zap, type LucideIcon } from "lucide-react";
import Logo from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { useTenant } from "@/components/portal/TenantProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type { AgencyFeatureKey } from "@/lib/b2bApi";

interface NavItem {
  href: string;
  labelKey: string;
  icon: LucideIcon;
  /** Super-admin-controlled entitlement (agency.enabled_features) this
   * item is gated behind — hidden whenever the current agency has turned
   * it off. Backend-enforced too (deps.require_feature), so hiding the
   * nav link is a courtesy, not the only thing stopping someone from
   * reaching it. */
  feature: AgencyFeatureKey;
}

// Popular searches is scoped to whichever site it's viewed on (see
// public.py's popular_searches, which reads ctx.agency_id) — an agency's
// widget gets ITS OWN top searches/trending routes/destinations map, not
// the whole marketplace's, backed by the same curated fallback for a
// brand-new agency with no traffic yet (repo.py's _fallback_*_rows). So
// it belongs in every tenant's nav, not just the platform's own site.
const NAV: NavItem[] = [
  { href: "/", labelKey: "nav.planWithAi", icon: Sparkles, feature: "plan_with_ai" },
  { href: "/flights", labelKey: "nav.flights", icon: Plane, feature: "flights" },
  { href: "/hotels", labelKey: "nav.hotels", icon: BedDouble, feature: "hotels" },
  { href: "/packages", labelKey: "nav.packages", icon: Package, feature: "packages" },
  { href: "/popular-searches", labelKey: "nav.popularSearches", icon: Zap, feature: "popular_searches" },
];

function AgencyMark({ name, logoUrl }: { name: string; logoUrl: string | null }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
        <img src={logoUrl} alt="" className="h-9 w-9 shrink-0 rounded-xl border border-border bg-surface object-contain" />
      ) : (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand text-sm font-bold text-brand-foreground">
          {name
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0]?.toUpperCase())
            .join("")}
        </span>
      )}
      <div className="min-w-0">
        <p className="truncate text-[15px] font-semibold leading-none tracking-tight">{name}</p>
        <p className="mt-1 text-xs leading-none text-muted">AI travel planner</p>
      </div>
    </div>
  );
}

export default function Header({ apiOnline }: { apiOnline?: boolean | null }) {
  const pathname = usePathname();
  const tenant = useTenant();
  const { t } = useLanguage();
  const isAgency = Boolean(tenant.agency);
  // The platform's own marketplace site (no agency) always shows every
  // tab; an agency's widget hides whatever a super admin has turned off
  // for them (see FeaturesCard.tsx, deps.require_feature).
  const items = NAV.filter((item) => tenant.agency?.enabled_features[item.feature] ?? true);

  return (
    <header className="sticky top-0 z-30 border-b border-border/80 bg-surface/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link href={tenant.href("/")} className="min-w-0 shrink-0">
          {tenant.agency ? (
            <AgencyMark name={tenant.agency.name} logoUrl={tenant.agency.logo_url} />
          ) : (
            <Logo />
          )}
        </Link>

        <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary">
          {items.map((item) => {
            const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={tenant.href(item.href)}
                className={clsx(
                  "inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold transition",
                  active ? "bg-brand/10 text-brand" : "text-muted hover:bg-foreground/4 hover:text-foreground"
                )}
              >
                <item.icon className="h-4 w-4" />
                {t(item.labelKey)}
              </Link>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-2">
          {apiOnline === false && (
            <span className="hidden items-center gap-1.5 rounded-full bg-danger/10 px-2.5 py-1 text-[11px] font-semibold text-danger sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-danger" />
              {t("nav.offline")}
            </span>
          )}
          {!isAgency && !tenant.agencyKey && (
            <>
              <Link
                href="/for-agencies"
                className="hidden items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold text-muted transition hover:text-foreground md:inline-flex"
              >
                <Briefcase className="h-4 w-4" />
                {t("nav.forAgencies")}
              </Link>
              <Link
                href="/login"
                className="hidden items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-[13px] font-semibold transition hover:border-brand/50 hover:text-brand sm:inline-flex"
              >
                <LogIn className="h-4 w-4" />
                {t("nav.signIn")}
              </Link>
            </>
          )}
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </div>

      {/* Compact tab strip for phones/tablets. */}
      <nav className="h-scroll-visible flex gap-1 overflow-x-auto border-t border-border/70 px-3 py-2 lg:hidden" aria-label="Primary">
        {items.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={tenant.href(item.href)}
              className={clsx(
                "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
                active ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground"
              )}
            >
              <item.icon className="h-3.5 w-3.5" />
              {t(item.labelKey)}
            </Link>
          );
        })}
        {!isAgency && !tenant.agencyKey && (
          <Link href="/for-agencies" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-muted">
            <Briefcase className="h-3.5 w-3.5" />
            {t("nav.forAgencies")}
          </Link>
        )}
      </nav>
    </header>
  );
}
