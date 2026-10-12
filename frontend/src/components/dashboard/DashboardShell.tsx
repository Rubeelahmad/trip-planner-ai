"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import clsx from "clsx";
import {
  Building2,
  CalendarClock,
  Code2,
  Coins,
  CreditCard,
  ExternalLink,
  History,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  MessageCircle,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Receipt,
  RotateCcw,
  Settings,
  ShieldCheck,
  Tags,
  UserRoundCheck,
  Users,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import Logo, { LogoIcon } from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { Avatar, Notice, Spinner } from "@/components/ui";
import { Toaster, toast } from "@/components/ui/toast";
import {
  clearSession,
  getMe,
  getToken,
  homeForRole,
  type Agency,
  type SessionUser,
} from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
import { useWhatsAppRealtime } from "@/lib/whatsappRealtime";

type Area = "agency" | "admin";

interface DashboardContextValue {
  user: SessionUser;
  agency: Agency | null;
  /** Re-fetches the signed-in user + agency (e.g. after credits change). */
  refresh: () => Promise<void>;
  /** Optimistically replace the cached agency after a mutation returns it. */
  setAgency: (agency: Agency) => void;
  isAgencyAdmin: boolean;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function useDashboard(): DashboardContextValue {
  const ctx = useContext(DashboardContext);
  if (!ctx) throw new Error("useDashboard must be used inside <DashboardShell>");
  return ctx;
}

interface NavItem {
  href: string;
  label: string;
  /** Agency-area items are translated (see translations.ts's
   * dashboard.nav.*); admin-area items aren't in scope for Arabic yet, so
   * they just use `label` directly. */
  labelKey?: string;
  icon: LucideIcon;
}

const NAV: Record<Area, NavItem[]> = {
  agency: [
    { href: "/agency", label: "Overview", labelKey: "dashboard.nav.overview", icon: LayoutDashboard },
    { href: "/agency/visitors", label: "Visitors", labelKey: "dashboard.nav.visitors", icon: Users },
    { href: "/agency/leads", label: "Leads", labelKey: "dashboard.nav.leads", icon: UserRoundCheck },
    { href: "/agency/packages", label: "Packages", labelKey: "dashboard.nav.packages", icon: Package },
    { href: "/agency/billing", label: "Billing & credits", labelKey: "dashboard.nav.billing", icon: CreditCard },
    { href: "/agency/settings", label: "Embed & branding", labelKey: "dashboard.nav.settings", icon: Code2 },
    { href: "/agency/team", label: "Team", labelKey: "dashboard.nav.team", icon: UsersRound },
  ],
  admin: [
    { href: "/admin", label: "Overview", icon: LayoutDashboard },
    { href: "/admin/agencies", label: "Agencies", icon: Building2 },
    { href: "/admin/leads", label: "Inquiries", icon: MessageCircle },
    { href: "/admin/demo-requests", label: "Demo requests", icon: CalendarClock },
    { href: "/admin/packages", label: "Package requests", icon: Megaphone },
    { href: "/admin/invoices", label: "Sales & invoices", icon: Receipt },
    { href: "/admin/refunds", label: "Refunds", icon: RotateCcw },
    { href: "/admin/plans", label: "Plans & pricing", icon: Tags },
    { href: "/admin/providers", label: "Provider status", icon: Plug },
    { href: "/admin/audit-log", label: "Audit log", icon: History },
    { href: "/admin/account", label: "Settings", icon: Settings },
  ],
};

const ROLE_LABELS: Record<SessionUser["role"], string> = {
  super_admin: "Super admin",
  agency_admin: "Agency admin",
  agency_agent: "Agent",
};

function isActive(pathname: string, href: string, area: Area) {
  const root = `/${area}`;
  return href === root ? pathname === root : pathname === href || pathname.startsWith(`${href}/`);
}

function Sidebar({
  area,
  user,
  agency,
  onNavigate,
  onSignOut,
  collapsed = false,
  onToggleCollapsed,
}: {
  area: Area;
  user: SessionUser;
  agency: Agency | null;
  onNavigate?: () => void;
  onSignOut: () => void;
  /** Icon-only desktop mode — never set for the mobile drawer (that's
   * always full-width, so it defaults to false there). */
  collapsed?: boolean;
  /** Omitted entirely on the mobile drawer's copy of this sidebar — that
   * one closes via its own X button, not a collapse toggle. */
  onToggleCollapsed?: () => void;
}) {
  const pathname = usePathname();
  const { t } = useLanguage();
  const lowCredits = agency && agency.status === "active" && agency.credits_balance < 20;

  return (
    <div className="flex h-full flex-col">
      <div className={clsx("pb-4 pt-5", collapsed ? "px-3" : "px-5")}>
        <div className={clsx("flex items-center", collapsed ? "flex-col gap-2" : "justify-between gap-2")}>
          <Link href={`/${area}`} onClick={onNavigate} className="min-w-0">
            {collapsed ? <LogoIcon className="h-8 w-8" /> : <Logo />}
          </Link>
          {onToggleCollapsed && (
            <button
              onClick={onToggleCollapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="shrink-0 rounded-lg p-1.5 text-muted transition hover:bg-foreground/5 hover:text-foreground"
            >
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </button>
          )}
        </div>
        {!collapsed &&
          (area === "admin" ? (
            // Deliberately NOT the shared `--brand` color (the same bright
            // orange an agency's own dashboard — and their public widget —
            // uses) and deliberately bolder than a plain bordered box: this
            // is the one spot in the sidebar that's always visible, so it's
            // what has to make "this is the platform console, not an
            // agency's own dashboard" obvious at a glance, not just on
            // close reading of the small print underneath it.
            <div className="mt-4 flex items-center gap-2.5 rounded-xl bg-slate-900 px-3 py-2.5 text-white shadow-sm dark:bg-indigo-600">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="truncate text-xs font-bold uppercase tracking-wide">Super Admin</p>
                <p className="truncate text-[10px] text-white/70">Managing every agency</p>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-background px-3 py-2">
              <Building2 className="h-4 w-4 shrink-0 text-brand" />
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">{agency?.name}</p>
                <p className="truncate text-[10px] text-muted">{agency?.plan_name ?? "No plan yet"}</p>
              </div>
            </div>
          ))}
      </div>

      <nav className={clsx("flex-1 space-y-0.5 overflow-y-auto", collapsed ? "px-2" : "px-3")} aria-label="Dashboard">
        {NAV[area].map((item) => {
          const active = isActive(pathname, item.href, area);
          const label = item.labelKey ? t(item.labelKey) : item.label;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              title={collapsed ? label : undefined}
              aria-label={collapsed ? label : undefined}
              className={clsx(
                "flex items-center rounded-xl text-sm font-medium transition",
                collapsed ? "justify-center px-2.5 py-2.5" : "gap-3 px-3 py-2",
                active
                  ? area === "admin"
                    ? "bg-slate-900 text-white shadow-sm dark:bg-indigo-600"
                    : "bg-brand text-brand-foreground shadow-sm"
                  : "text-foreground/70 hover:bg-foreground/5 hover:text-foreground"
              )}
            >
              <item.icon className="h-4 w-4 shrink-0" />
              {!collapsed && label}
            </Link>
          );
        })}
      </nav>

      {area === "agency" && agency && !collapsed && (
        <div className="px-3 pb-3">
          <Link
            href="/agency/billing"
            onClick={onNavigate}
            className={clsx(
              "block rounded-2xl border p-3.5 transition hover:border-brand/40",
              lowCredits ? "border-warning/40 bg-warning/7" : "border-border bg-linear-to-br from-brand/8 to-accent/6"
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-muted">Credits balance</span>
              <Coins className={clsx("h-4 w-4", lowCredits ? "text-warning" : "text-brand")} />
            </div>
            <p className="mt-1 text-xl font-bold tabular-nums">{formatNumber(agency.credits_balance)}</p>
            <p className={clsx("mt-0.5 text-[11px] font-medium", lowCredits ? "text-warning" : "text-brand")}>
              {lowCredits ? "Running low — top up →" : "Buy more credits →"}
            </p>
          </Link>
          <a
            href={`/?agy=${encodeURIComponent(agency.slug)}`}
            target="_blank"
            rel="noreferrer"
            className="mt-2 flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-muted transition hover:text-brand"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open my AI planner
          </a>
        </div>
      )}

      <div className={clsx("border-t border-border py-3", collapsed ? "px-2" : "px-3")}>
        {collapsed ? (
          <div className="flex flex-col items-center gap-2">
            <Avatar name={user.full_name || user.email} src={user.avatar_url} />
            <LanguageToggle />
            <ThemeToggle />
            <button
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="rounded-xl p-2 text-muted transition hover:bg-danger/10 hover:text-danger"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
              <Avatar name={user.full_name || user.email} src={user.avatar_url} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold">{user.full_name || user.email}</p>
                <p className="truncate text-[10px] text-muted">{ROLE_LABELS[user.role]}</p>
              </div>
              <LanguageToggle />
              <ThemeToggle />
            </div>
            <button
              onClick={onSignOut}
              className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-muted transition hover:bg-danger/10 hover:text-danger"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function AgencyStatusBanner({ agency }: { agency: Agency }) {
  if (agency.status === "pending") {
    return (
      <div className="mb-6">
        <Notice tone="warning" icon={ShieldCheck} title="Your agency is awaiting approval">
          Our team reviews every new agency (usually within one business day). You can set up branding,
          packages and your team now — your AI planner goes live, with{" "}
          <strong>free trial credits</strong>, as soon as you&apos;re approved.
        </Notice>
      </div>
    );
  }
  if (agency.status === "suspended") {
    return (
      <div className="mb-6">
        <Notice tone="danger" icon={ShieldCheck} title="Your agency is suspended">
          Your AI planner is currently offline for travellers. Please contact Plan To Travel support to
          reactivate your account.
        </Notice>
      </div>
    );
  }
  return null;
}

/** Shown above every admin page's content — the sidebar badge is enough
 * once you know to look for it, but this is the thing that's impossible
 * to miss even glancing at a screenshot or a second monitor: a strong
 * visual "you are in the platform console" marker, distinct from the
 * agency dashboard's own orange theme, on literally every /admin/* page
 * since this lives in the shared shell rather than any one page. */
function AdminModeBanner() {
  return (
    <div className="mb-6 flex items-center gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-sm dark:bg-indigo-600">
      <ShieldCheck className="h-5 w-5 shrink-0" />
      <div className="min-w-0">
        <p className="text-sm font-bold">Super Admin Console</p>
        <p className="text-xs text-white/70">
          You&apos;re viewing the platform-wide control panel — actions here can affect every agency, not just one.
        </p>
      </div>
    </div>
  );
}

const SIDEBAR_COLLAPSED_KEY = "dashboard-sidebar-collapsed";

/** Animated version of the old hard `{mobileOpen && (...)}` mount/unmount —
 * stays mounted through the close transition (slide-out + backdrop fade)
 * instead of vanishing instantly, then unmounts once the transition ends. */
function MobileSidebarDrawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const [rendered, setRendered] = useState(open);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- mounts the drawer the instant `open` flips true, so the next frame's rAF can kick off the slide-in transition from a real "not entered" paint
      setRendered(true);
      const raf = requestAnimationFrame(() => setEntered(true));
      return () => cancelAnimationFrame(raf);
    }
    setEntered(false);
    const timeout = setTimeout(() => setRendered(false), 300);
    return () => clearTimeout(timeout);
  }, [open]);

  if (!rendered) return null;
  return (
    <div
      className={clsx(
        "fixed inset-0 z-40 bg-black/40 transition-opacity duration-300 ease-in-out lg:hidden",
        entered ? "opacity-100" : "opacity-0"
      )}
      onClick={onClose}
    >
      <aside
        className={clsx(
          "h-full w-72 max-w-[85vw] border-r border-border bg-surface shadow-2xl transition-transform duration-300 ease-in-out",
          entered ? "translate-x-0" : "-translate-x-full"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </aside>
    </div>
  );
}

export default function DashboardShell({ area, children }: { area: Area; children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [agency, setAgencyState] = useState<Agency | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  // Desktop-only icon-only mode. Starts false on both server and client
  // (same hydration-safety reasoning as ThemeToggle/Reveal elsewhere in
  // this app — the stored preference is only readable once mounted) and
  // is restored from localStorage right after mount.
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the stored preference is only safely readable post-mount (SSR has no localStorage), same hydration-safety gate used elsewhere in this app (e.g. ThemeToggle, Reveal)
      if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1") setCollapsed(true);
    } catch {
      // localStorage unavailable (private browsing, etc.) — just stays expanded
    }
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // non-fatal — the preference just won't persist across reloads
      }
      return next;
    });
  }

  const apply = useCallback(
    (me: { user: SessionUser; agency: Agency | null }) => {
      const allowed = area === "admin" ? me.user.role === "super_admin" : me.user.role !== "super_admin";
      if (!allowed) {
        router.replace(homeForRole(me.user.role));
        return;
      }
      setUser(me.user);
      setAgencyState(me.agency);
    },
    [area, router]
  );

  useEffect(() => {
    const next = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    if (!getToken()) {
      router.replace(next);
      return;
    }
    getMe()
      .then(apply)
      .catch(() => {
        // 401s already redirect inside the API client; anything else (API
        // down) falls back to the sign-in page rather than a blank screen.
        router.replace(next);
      });
  }, [apply, router]);

  const refresh = useCallback(async () => {
    try {
      apply(await getMe());
    } catch {
      // keep the current view; the next action will surface any error
    }
  }, [apply]);

  function signOut() {
    clearSession();
    router.replace("/login");
  }

  // Realtime WhatsApp notifications for the agency dashboard — a small
  // toast the instant a traveller messages (or an agent replies), so an
  // agency notices new activity without needing to refresh any page. Any
  // open LeadDrawer for that conversation gets its own live reload too
  // (see LeadDrawer.tsx's own useWhatsAppRealtime call).
  const lastNotifiedAt = useRef(0);
  const onWhatsAppActivity = useCallback(() => {
    const now = Date.now();
    if (now - lastNotifiedAt.current < 4000) return; // avoid a toast burst from a fast back-and-forth
    lastNotifiedAt.current = now;
    toast.info("New WhatsApp activity — check your leads.");
  }, []);
  useWhatsAppRealtime(onWhatsAppActivity, area === "agency" && Boolean(user));

  if (!user) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const ctx: DashboardContextValue = {
    user,
    agency,
    refresh,
    setAgency: setAgencyState,
    isAgencyAdmin: user.role === "agency_admin",
  };

  return (
    <DashboardContext.Provider value={ctx}>
      <div className="flex min-h-dvh">
        <aside
          className={clsx(
            "sticky top-0 hidden h-dvh shrink-0 border-r border-border bg-surface transition-[width] duration-300 ease-in-out lg:block",
            collapsed ? "w-18" : "w-64"
          )}
        >
          <Sidebar
            area={area}
            user={user}
            agency={agency}
            onSignOut={signOut}
            collapsed={collapsed}
            onToggleCollapsed={toggleCollapsed}
          />
        </aside>

        <MobileSidebarDrawer open={mobileOpen} onClose={() => setMobileOpen(false)}>
          <div className="flex justify-end px-3 pt-3">
            <button
              onClick={() => setMobileOpen(false)}
              aria-label="Close menu"
              className="rounded-lg p-1.5 text-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="h-[calc(100%-44px)]">
            <Sidebar
              area={area}
              user={user}
              agency={agency}
              onNavigate={() => setMobileOpen(false)}
              onSignOut={signOut}
            />
          </div>
        </MobileSidebarDrawer>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-surface/90 px-4 py-3 backdrop-blur lg:hidden">
            <button
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
              className="rounded-lg border border-border p-1.5 text-muted hover:text-foreground"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2">
              <Logo />
              {area === "admin" && (
                <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white dark:bg-indigo-600">
                  Admin
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <LanguageToggle />
              <ThemeToggle />
            </div>
          </div>
          <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
            <div className="mx-auto max-w-6xl">
              {area === "admin" && <AdminModeBanner />}
              {area === "agency" && agency && <AgencyStatusBanner agency={agency} />}
              {children}
            </div>
          </main>
        </div>
      </div>
      <Toaster />
    </DashboardContext.Provider>
  );
}
