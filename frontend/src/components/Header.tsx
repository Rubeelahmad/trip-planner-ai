"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { BedDouble, Briefcase, ChevronRight, FileText, Flame, LogIn, Menu, Package, Plane, X, type LucideIcon } from "lucide-react";
import PlannerMark from "@/components/chat/PlannerMark";
import Logo from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { useTenant } from "@/components/portal/TenantProvider";
import { useSite } from "@/components/portal/SiteProvider";
import { safeHref } from "@/lib/siteTheme";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type { AgencyFeatureKey, SiteConfig } from "@/lib/b2bApi";

interface NavItem {
  href: string;
  labelKey: string;
  /** The agency's own wording (Brand Studio); wins over the translated label. */
  label?: string;
  external?: boolean;
  /** Null = the planner's own mark instead of a glyph. */
  icon: LucideIcon | null;
  /** Gradient behind the glyph tile in the mobile menu. */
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

/** The logo variant an agency chose for the header, falling back through the others. */
function logoFor(cfg: SiteConfig): string {
  const a = cfg.assets;
  const by: Record<string, string> = { primary: a.logo_primary, alt: a.logo_alt, light: a.logo_light, dark: a.logo_dark, icon: a.logo_icon };
  return by[a.logo_variant] || a.logo_primary || a.logo_alt || a.logo_icon || "";
}

/** The agency's navigation, mapped onto the real routes. Built-in entries keep their feature gating, so a tab a super
 * admin switched off never appears; custom links and pages are plain destinations. Hidden items are dropped. */
function siteNavItems(cfg: SiteConfig, enabled: NavItem[]): NavItem[] {
  const homeIsBuilder = cfg.home.enabled;
  const out: NavItem[] = [];
  for (const n of cfg.header.nav) {
    if (!n.visible) continue;
    if (n.kind === "builtin") {
      const base = enabled.find((e) => e.href === (n.target === "plan" ? "/" : n.target === "popular" ? "/popular-searches" : `/${n.target}`));
      if (base) out.push({ ...base, href: n.target === "plan" && homeIsBuilder ? "/plan" : base.href, label: n.label });
    } else if (n.kind === "page") {
      out.push({ href: `/pages/${n.target}`, labelKey: "", label: n.label, icon: FileText, tone: "from-[#8b8fa8] to-[#4b5063]", feature: "plan_with_ai" });
    } else {
      const href = safeHref(n.target);
      out.push({ href, labelKey: "", label: n.label, external: /^https:/i.test(href), icon: FileText, tone: "from-[#8b8fa8] to-[#4b5063]", feature: "plan_with_ai" });
    }
  }
  return out;
}

/** Gradient glyph tile — used in the mobile menu where there is room for it. */
function NavTile({ item }: { item: NavItem }) {
  if (!item.icon) return <PlannerMark className="h-10 w-10" />;
  return (
    <span aria-hidden className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-linear-to-br ${item.tone} text-white shadow-sm ring-1 ring-white/20`}>
      <item.icon className="h-5 w-5" />
    </span>
  );
}

function AgencyMark({ name, logoUrl, tagline, wideLogo }: { name: string; logoUrl: string | null; tagline?: string; wideLogo?: number }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {logoUrl && wideLogo ? (
        // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
        <img src={safeHref(logoUrl)} alt={name} className="h-9 w-auto shrink-0 object-contain" style={{ maxWidth: wideLogo }} />
      ) : logoUrl ? (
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
        <p className="mt-1 text-xs leading-none text-muted">{tagline || "AI travel planner"}</p>
      </div>
    </div>
  );
}

/** Full-height sheet that replaces the old horizontally-scrolling strip on
 * phones and tablets. Portalled to <body>: the header's backdrop-filter
 * would otherwise become the containing block for `fixed` and clip it. */
function MobileMenu({
  items,
  pathname,
  showAgencyLinks,
  hrefFor,
  onClose,
}: {
  items: NavItem[];
  pathname: string;
  showAgencyLinks: boolean;
  hrefFor: (href: string) => string;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return createPortal(
    <div className="modal-backdrop fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label={t("nav.menu")}>
      <button aria-label={t("nav.closeMenu")} onClick={onClose} className="absolute inset-0 bg-[#0e0a1a]/60 backdrop-blur-sm" />
      <aside className="mobile-sheet absolute inset-y-0 end-0 flex w-[min(86vw,22rem)] flex-col border-s border-border bg-surface shadow-2xl">
        <div aria-hidden className="h-1 w-full shrink-0 bg-gradient-to-r from-brand via-[#ff7a45] to-[#f5b84a]" />
        <div className="flex items-center justify-between px-5 pb-2 pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{t("nav.explore")}</p>
          <button
            onClick={onClose}
            aria-label={t("nav.closeMenu")}
            className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition hover:bg-foreground/8 hover:text-foreground"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
        <nav className="scrollbar-brand flex-1 space-y-1.5 overflow-y-auto px-3 pb-3" aria-label="Primary">
          {items.map((item) => {
            const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href + (item.label ?? item.labelKey)}
                href={hrefFor(item.href)}
                onClick={onClose}
                className={clsx(
                  "flex items-center gap-3.5 rounded-2xl px-3 py-2.5 transition",
                  active ? "bg-brand/10 ring-1 ring-brand/20" : "hover:bg-foreground/5"
                )}
              >
                <NavTile item={item} />
                <span className={clsx("flex-1 text-[15px] font-semibold", active ? "text-brand" : "text-foreground")}>{item.label ?? t(item.labelKey)}</span>
                <ChevronRight className="h-4 w-4 text-muted rtl:rotate-180" />
              </Link>
            );
          })}
        </nav>
        <div className="space-y-2 border-t border-border bg-foreground/[0.025] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {showAgencyLinks && (
            <>
              <Link
                href="/for-agencies"
                onClick={onClose}
                className="flex h-11 items-center justify-center gap-2 rounded-xl border border-border text-sm font-semibold transition hover:border-brand/40 hover:text-brand"
              >
                <Briefcase className="h-4 w-4" />
                {t("nav.forAgencies")}
              </Link>
              <Link
                href="/login"
                onClick={onClose}
                className="flex h-11 items-center justify-center gap-2 rounded-xl bg-brand text-sm font-semibold text-brand-foreground shadow-md shadow-brand/25 transition hover:bg-brand-hover"
              >
                <LogIn className="h-4 w-4" />
                {t("nav.signIn")}
              </Link>
            </>
          )}
          <div className="flex items-center justify-center gap-2 pt-1">
            <LanguageToggle />
            <ThemeToggle />
          </div>
        </div>
      </aside>
    </div>,
    document.body
  );
}

export default function Header({ apiOnline }: { apiOnline?: boolean | null }) {
  const pathname = usePathname();
  const tenant = useTenant();
  const { t } = useLanguage();
  const isAgency = Boolean(tenant.agency);
  // The menu is "open" only on the page it was opened from, so following
  // a link (or browser back) closes it without an effect.
  const [openAt, setOpenAt] = useState<string | null>(null);
  const menuOpen = openAt === pathname;
  // The platform's own marketplace site (no agency) always shows every
  // tab; an agency's widget hides whatever a super admin has turned off
  // for them (see FeaturesCard.tsx, deps.require_feature).
  const { site, customized } = useSite();
  const cfg = customized ? site?.config ?? null : null;
  const enabledNav = NAV.filter((item) => tenant.agency?.enabled_features[item.feature] ?? true);
  const items: NavItem[] = cfg ? siteNavItems(cfg, enabledNav) : enabledNav;
  const hrefFor = (href: string) => (href.startsWith("/") ? tenant.href(href) : href);
  const showAgencyLinks = !isAgency && !tenant.agencyKey;

  return (
    <header
      className={clsx("z-30 border-b border-border/70 backdrop-blur-xl", cfg?.header.sticky === false ? "relative" : "sticky top-0", !cfg && "bg-surface/80")}
      style={cfg ? { background: "var(--site-header-bg, color-mix(in srgb, var(--surface) 80%, transparent))", color: "var(--site-header-text, inherit)" } : undefined}
    >
      {cfg?.header.announcement.enabled && cfg.header.announcement.text && (
        <div className="px-4 py-1.5 text-center text-xs font-medium" style={{ background: cfg.header.announcement.background || "var(--brand)", color: cfg.header.announcement.text_color || "var(--brand-foreground)" }}>
          {cfg.header.announcement.url ? (
            <Link href={hrefFor(safeHref(cfg.header.announcement.url))} className="underline-offset-2 hover:underline">{cfg.header.announcement.text}</Link>
          ) : (
            cfg.header.announcement.text
          )}
        </div>
      )}
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-2.5 sm:px-6" style={cfg ? { minHeight: "var(--site-header-height, 64px)" } : undefined}>
        <Link href={tenant.href("/")} className="min-w-0 shrink-0">
          {tenant.agency ? (
            <AgencyMark
              name={cfg?.identity.display_name || tenant.agency.name}
              logoUrl={cfg ? logoFor(cfg) || tenant.agency.logo_url : tenant.agency.logo_url}
              tagline={cfg?.identity.tagline}
              wideLogo={cfg && logoFor(cfg) ? cfg.assets.logo_width : undefined}
            />
          ) : (
            <Logo tagline="" />
          )}
        </Link>

        {/* Desktop: one calm segmented bar. Inactive tabs are quiet text;
            the active one gets a soft brand tint instead of a solid block. */}
        <nav
          className="hidden items-center gap-0.5 rounded-full border border-border/70 bg-foreground/[0.03] p-1 lg:flex"
          aria-label="Primary"
        >
          {items.map((item) => {
            const active = item.href === "/" ? pathname === "/" : !item.external && pathname.startsWith(item.href);
            return (
              <Link
                key={item.href + (item.label ?? item.labelKey)}
                href={hrefFor(item.href)}
                {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                aria-current={active ? "page" : undefined}
                className={clsx(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium tracking-[0.005em] transition",
                  active
                    ? "bg-surface text-brand shadow-sm ring-1 ring-brand/25"
                    : "text-muted hover:bg-foreground/5 hover:text-foreground"
                )}
              >
                {item.icon ? <item.icon className="h-[15px] w-[15px]" strokeWidth={active ? 2.2 : 1.8} /> : <PlannerMark className="h-[18px] w-[18px]" />}
                {item.label ?? t(item.labelKey)}
              </Link>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {apiOnline === false && (
            <span className="hidden items-center gap-1.5 rounded-full bg-danger/10 px-2.5 py-1 text-[11px] font-semibold text-danger sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-danger" />
              {t("nav.offline")}
            </span>
          )}
          {showAgencyLinks && (
            <>
              <Link
                href="/for-agencies"
                className="hidden items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium text-muted transition hover:text-foreground xl:inline-flex"
              >
                <Briefcase className="h-4 w-4" />
                {t("nav.forAgencies")}
              </Link>
              <Link
                href="/login"
                aria-label={t("nav.signIn")}
                className="hidden items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-[13px] font-semibold transition hover:border-brand/50 hover:text-brand lg:inline-flex"
              >
                <LogIn className="h-4 w-4" />
                {t("nav.signIn")}
              </Link>
            </>
          )}
          {cfg?.header.cta.visible && cfg.header.cta.label && cfg.header.cta.url && (
            <Link
              href={hrefFor(safeHref(cfg.header.cta.url))}
              className="hidden h-9 items-center rounded-[var(--site-radius,12px)] px-4 text-[13px] font-semibold transition hover:opacity-90 lg:inline-flex"
              style={{ background: "var(--site-button-bg, var(--brand))", color: "var(--brand-foreground)" }}
            >
              {cfg.header.cta.label}
            </Link>
          )}
          <div className="hidden items-center gap-2 lg:flex">
            <LanguageToggle />
            <ThemeToggle />
          </div>
          {/* Phones and tablets: a single menu button — everything else
              lives in the sheet instead of a scrolling strip. */}
          <button
            onClick={() => setOpenAt(pathname)}
            aria-label={t("nav.menu")}
            aria-expanded={menuOpen}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface text-foreground transition hover:border-brand/40 hover:text-brand lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </div>

      {menuOpen && (
        <MobileMenu
          items={items}
          pathname={pathname}
          showAgencyLinks={showAgencyLinks}
          hrefFor={hrefFor}
          onClose={() => setOpenAt(null)}
        />
      )}
    </header>
  );
}
