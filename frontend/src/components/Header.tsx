"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { BedDouble, Briefcase, Flame, LogIn, Package, Plane, type LucideIcon } from "lucide-react";
import PlannerMark from "@/components/chat/PlannerMark";
import Logo from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { useTenant } from "@/components/portal/TenantProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type { AgencyFeatureKey } from "@/lib/b2bApi";

interface NavItem {
  href: string;
  labelKey: string;
  /** Null = the planner's own mark instead of a glyph tile. */
  icon: LucideIcon | null;
  /** Gradient behind the glyph — each tab gets its own colour. */
  tone: string;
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
  { href: "/", labelKey: "nav.planWithAi", icon: null, tone: "", feature: "plan_with_ai" },
  { href: "/flights", labelKey: "nav.flights", icon: Plane, tone: "from-[#5eb0ff] to-[#3a56d4]", feature: "flights" },
  { href: "/hotels", labelKey: "nav.hotels", icon: BedDouble, tone: "from-[#ffb454] to-[#e0457b]", feature: "hotels" },
  { href: "/packages", labelKey: "nav.packages", icon: Package, tone: "from-[#4fd1a5] to-[#119a78]", feature: "packages" },
  { href: "/popular-searches", labelKey: "nav.popularSearches", icon: Flame, tone: "from-[#ff9a56] to-[#e8412f]", feature: "popular_searches" },
];

/** A small premium icon tile for a nav tab: gradient chip + white glyph
 * (or the planner mark for "Plan with AI"). */
function NavGlyph({ item, small = false }: { item: NavItem; small?: boolean }) {
  const box = small ? "h-5 w-5 rounded-md" : "h-6 w-6 rounded-lg";
  const glyph = small ? "h-3 w-3" : "h-3.5 w-3.5";
  if (!item.icon) return <PlannerMark className={small ? "h-5 w-5" : "h-6 w-6"} />;
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center bg-linear-to-br ${item.tone} text-white shadow-sm ring-1 ring-white/25 ${box}`}>
      <item.icon className={glyph} />
    </span>
  );
}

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
    <header className="sticky top-0 z-30 border-b border-border/70 bg-surface/80 backdrop-blur-xl">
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
                  "inline-flex items-center gap-2 rounded-full py-1.5 pe-3.5 ps-2 text-[13px] font-semibold transition",
                  active ? "bg-foreground text-background shadow-sm" : "text-muted hover:bg-foreground/5 hover:text-foreground"
                )}
              >
                <NavGlyph item={item} />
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
                aria-label={t("nav.signIn")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border px-2.5 py-1.5 text-[13px] font-semibold transition hover:border-brand/50 hover:text-brand sm:px-3"
              >
                <LogIn className="h-4 w-4" />
                {/* Was hidden entirely below `sm` with no mobile equivalent
                   anywhere else — a phone visitor had no way at all to sign
                   in. The link itself now always shows (icon-only on the
                   narrowest screens so it doesn't crowd the logo/toggles). */}
                <span className="hidden sm:inline">{t("nav.signIn")}</span>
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
              <NavGlyph item={item} small />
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
