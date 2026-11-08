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
  FileText,
  History,
  LayoutDashboard,
  LogOut,
  Map,
  Megaphone,
  Menu,
  MessageCircle,
  Package,
  LifeBuoy,
  Palette,
  Plug,
  Receipt,
  Percent,
  RotateCcw,
  Mail,
  Scale,
  ShieldCheck,
  Star,
  Tags,
  Ticket,
  TicketPlus,
  UserRoundCheck,
  Users,
  UsersRound,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import Logo from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import AdminNotificationBell from "@/components/dashboard/AdminNotificationBell";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { Avatar, Notice, Spinner, Tooltip } from "@/components/ui";
import PaymentResultHost from "@/components/payment/PaymentResultHost";
import { Toaster, toast } from "@/components/ui/toast";
import {
  clearSession,
  isActingSession,
  getMe,
  getToken,
  homeForRole,
  type Agency,
  type SessionUser,
} from "@/lib/b2bApi";
import { formatMoney, formatNumber } from "@/lib/format";
import { useWhatsAppRealtime, type WhatsAppRealtimeEvent } from "@/lib/whatsappRealtime";
import { useOpenMainAgencyDashboard } from "@/components/admin/core/MainAgencyCard";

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
  /** Admin's 9 flat items were getting hard to scan at a glance — groups
   * them under a small heading once there's more than a handful. Agency's
   * 7 stays flat; it doesn't need it yet. */
  section?: string;
  /** Translation key for the section heading (agency area). */
  sectionKey?: string;
  /** Not shown for Plan To Travel's own agency (it has no plan or credits). */
  hideForPlatformAgency?: boolean;
}

const NAV: Record<Area, NavItem[]> = {
  agency: [
    { href: "/agency", label: "Overview", labelKey: "dashboard.nav.overview", icon: LayoutDashboard },
    { href: "/agency/visitors", label: "Visitors", labelKey: "dashboard.nav.visitors", icon: Users, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/leads", label: "Leads", labelKey: "dashboard.nav.leads", icon: UserRoundCheck, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/whatsapp", label: "WhatsApp leads", labelKey: "dashboard.nav.whatsapp", icon: MessageCircle, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/bookings", label: "Bookings", labelKey: "dashboard.nav.bookings", icon: Ticket, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/book-for-customer", label: "Book for a customer", labelKey: "dashboard.nav.bookForCustomer", icon: TicketPlus, hideForPlatformAgency: true, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/refunds", label: "Refunds & payments", labelKey: "dashboard.nav.refunds", icon: RotateCcw, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/platform-fees", label: "Earnings & fees", labelKey: "dashboard.nav.platformFees", icon: Wallet, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/feedback", label: "Feedback", labelKey: "dashboard.nav.feedback", icon: Star, section: "Customers", sectionKey: "dashboard.nav.sectionCustomers" },
    { href: "/agency/proposals", label: "Proposals", labelKey: "dashboard.nav.proposals", icon: FileText, section: "Sell", sectionKey: "dashboard.nav.sectionSell" },
    { href: "/agency/trip-plans", label: "Trip plans", labelKey: "dashboard.nav.tripPlans", icon: Map, section: "Sell", sectionKey: "dashboard.nav.sectionSell" },
    { href: "/agency/packages", label: "Packages", labelKey: "dashboard.nav.packages", icon: Package, section: "Sell", sectionKey: "dashboard.nav.sectionSell" },
    { href: "/agency/website", label: "Website & brand", labelKey: "dashboard.nav.website", icon: Palette, hideForPlatformAgency: true, section: "Website", sectionKey: "dashboard.nav.sectionWebsite" },
    { href: "/agency/settings", label: "Embed & branding", labelKey: "dashboard.nav.settings", icon: Code2, section: "Website", sectionKey: "dashboard.nav.sectionWebsite" },
    { href: "/agency/billing", label: "Billing & credits", labelKey: "dashboard.nav.billing", icon: CreditCard, hideForPlatformAgency: true, section: "Account", sectionKey: "dashboard.nav.sectionAccount" },
    { href: "/agency/team", label: "Team", labelKey: "dashboard.nav.team", icon: UsersRound, section: "Account", sectionKey: "dashboard.nav.sectionAccount" },
  ],
  admin: [
    { href: "/admin", label: "Overview", icon: LayoutDashboard },
    { href: "/admin/agencies", label: "Agencies", icon: Building2, section: "Growth" },
    { href: "/admin/leads", label: "Inquiries", icon: MessageCircle, section: "Growth" },
    { href: "/admin/demo-requests", label: "Demo requests", icon: CalendarClock, section: "Growth" },
    { href: "/admin/contact-messages", label: "Contact messages", icon: Mail, section: "Growth" },
    { href: "/admin/packages", label: "Package requests", icon: Megaphone, section: "Growth" },
    { href: "/admin/bookings", label: "Bookings", icon: Ticket, section: "Billing" },
    { href: "/admin/invoices", label: "Sales & invoices", icon: Receipt, section: "Billing" },
    { href: "/admin/operations", label: "Operations queue", icon: ShieldCheck, section: "Billing" },
    { href: "/admin/booking-refunds", label: "Customer refunds", icon: RotateCcw, section: "Billing" },
    { href: "/admin/refunds", label: "Plan refunds", icon: RotateCcw, section: "Billing" },
    { href: "/admin/finance", label: "Finance", icon: Wallet, section: "Billing" },
    { href: "/admin/commissions", label: "Platform fees", icon: Percent, section: "Billing" },
    { href: "/admin/plans", label: "Plans & pricing", icon: Tags, section: "Billing" },
    { href: "/admin/legal", label: "Legal documents", icon: Scale, section: "Platform" },
    { href: "/admin/providers", label: "Provider status", icon: Plug, section: "Platform" },
    { href: "/admin/audit-log", label: "Audit log", icon: History, section: "Platform" },
  ],
};

const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "admin@plantotravel.co";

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
  agency,
  onNavigate,
  user,
  onSignOut,
}: {
  area: Area;
  agency: Agency | null;
  onNavigate?: () => void;
  /** Identity + sign-out now live in the desktop dashboard header instead
   * of the sidebar — but the mobile drawer has no separate header of its
   * own, so it's the one caller that still passes these, to show them as
   * a footer here (the only place they'd otherwise be reachable at all
   * on a phone). */
  user?: SessionUser;
  onSignOut?: () => void;
}) {
  const pathname = usePathname();
  const { t } = useLanguage();
  const lowCredits = agency && agency.status === "active" && agency.credits_balance < 20;

  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pb-2 pt-3">
        <div className="flex items-center">
          <Link href={`/${area}`} onClick={onNavigate} className="min-w-0 rounded-xl bg-surface px-2.5 py-1.5 text-foreground shadow-sm">
            <Logo size="md" tagline="" />
          </Link>
        </div>
        {/* Identity — who's signed in, the tenant/console marker, sign-out
         * — now lives in the dashboard header above the page content for
         * both areas, instead of here. One real header instead of a card
         * competing with the nav for sidebar space. */}
      </div>

      <nav className="scrollbar-brand min-h-0 flex-1 space-y-px overflow-y-auto px-3 pb-2" aria-label="Dashboard">
        {NAV[area].filter((item) => !(item.hideForPlatformAgency && agency?.is_platform_owned)).map((item, i, visible) => {
          const active = isActive(pathname, item.href, area);
          const label = item.labelKey ? t(item.labelKey) : item.label;
          const newSection = item.section && item.section !== visible[i - 1]?.section;
          return (
            <div key={item.href}>
              {newSection && (
                <p className="px-3 pb-0.5 pt-2.5 text-[10px] font-bold uppercase tracking-wider text-white/45">{item.sectionKey ? t(item.sectionKey) : item.section}</p>
              )}
              <Link
                href={item.href}
                onClick={onNavigate}
                className={clsx(
                  "flex items-center gap-3 rounded-xl px-3 py-1 text-[13px] font-medium transition",
                  active
                    ? "bg-brand text-brand-foreground shadow-sm"
                    : "text-white/75 hover:bg-white/10 hover:text-white"
                )}
              >
                <item.icon className="h-4 w-4 shrink-0" />
                {label}
              </Link>
            </div>
          );
        })}
      </nav>

      {area === "agency" && agency && !agency.is_platform_owned && (
        <div className="shrink-0 space-y-1.5 border-t border-white/10 px-3 pb-3 pt-3">
          <Link
            href="/agency/billing"
            onClick={onNavigate}
            className={clsx(
              "flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition hover:border-brand/50",
              lowCredits ? "border-warning/50 bg-warning/15" : "border-white/15 bg-white/8"
            )}
          >
            <span className="flex items-center gap-2">
              <Coins className={clsx("h-4 w-4 shrink-0", lowCredits ? "text-warning" : "text-brand")} />
              <span className="font-display text-lg leading-none tabular-nums">{formatNumber(agency.credits_balance)}</span>
              <span className="text-[11px] text-white/60">{t("dashboard.nav.credits")}</span>
            </span>
            <span className={clsx("text-[11px] font-semibold", lowCredits ? "text-[#fbbf24]" : "text-[#ff9cc8]")}>
              {lowCredits ? t("dashboard.nav.topUp") : t("dashboard.nav.addCredits")} →
            </span>
          </Link>
          <div className="grid grid-cols-2 gap-1.5">
            <a
              href={`/?agy=${encodeURIComponent(agency.slug)}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-white/70 transition hover:bg-white/10 hover:text-white"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              {t("dashboard.nav.myWebsite")}
            </a>
            <a
              href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`Help: ${agency.name}`)}`}
              className="flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-white/70 transition hover:bg-white/10 hover:text-white"
            >
              <LifeBuoy className="h-3.5 w-3.5 shrink-0" />
              {t("dashboard.nav.help")}
            </a>
          </div>
        </div>
      )}

      {/* Identity + sign-out live in the desktop dashboard header now
          (see DashboardShell's header block) — this only renders at all
          when the mobile drawer passes `user`/`onSignOut` explicitly,
          since that's the one surface with no header of its own. */}
      {user && onSignOut && (
        <div className="border-t border-white/10 px-3 py-3">
          <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
            <Avatar name={user.full_name || user.email} src={user.avatar_url} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold">{user.full_name || user.email}</p>
              <p className="truncate text-[10px] text-white/60">
                {area === "admin" ? "Super admin" : ROLE_LABELS[user.role]}
              </p>
            </div>
          </div>
          <button
            onClick={onSignOut}
            className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-white/70 transition hover:bg-danger/20 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function AgencyStatusBanner({ agency }: { agency: Agency }) {
  if (agency.status === "active" && !agency.is_platform_owned && agency.credits_balance <= 0) {
    const since = agency.credits_zero_since ? new Date(agency.credits_zero_since).getTime() : null;
    const ends = since ? since + 30 * 86_400_000 : null;
    const msLeft = ends ? ends - new Date().getTime() : null;
    if (msLeft !== null && msLeft <= 0) {
      return (
        <div className="mb-4">
          <Notice tone="danger" icon={Coins} title="Your planner is unpublished">
            Your credits ran out more than 30 days ago. Your planner page still opens, but searches, plans, enquiries and
            bookings are off, and customers are sent to Plan To Travel. Any booking they make there belongs to Plan To Travel.{" "}
            <Link href="/agency/billing" className="font-semibold underline">Add credits to republish</Link>
          </Notice>
        </div>
      );
    }
    const days = msLeft === null ? 30 : Math.max(1, Math.ceil(msLeft / 86_400_000));
    return (
      <div className="mb-4">
        <Notice tone="warning" icon={Coins} title={`You're out of credits: your planner stays online for ${days} more day${days === 1 ? "" : "s"}`}>
          Customers can still search, enquire and book while you decide. If no credits are added in time, your planner is
          unpublished and its customers are sent to Plan To Travel.{" "}
          <Link href="/agency/billing" className="font-semibold underline">Add credits</Link>
        </Notice>
      </div>
    );
  }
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
          "h-full w-72 max-w-[85vw] border-r border-white/10 bg-[#140a28] text-white shadow-2xl transition-transform duration-300 ease-in-out",
          entered ? "translate-x-0" : "-translate-x-full"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </aside>
    </div>
  );
}

/** Super admin header: straight into Plan To Travel's own agency dashboard (an explicit acting session). */
function OpenMainDashboardButton({ compact = false }: { compact?: boolean }) {
  const { open, busy } = useOpenMainAgencyDashboard();
  return (
    <button
      onClick={() => void open()}
      disabled={busy}
      className="flex items-center gap-1.5 rounded-xl bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground shadow-sm transition hover:opacity-90 disabled:opacity-60"
      title="Open Plan To Travel's agency dashboard"
    >
      <Building2 className="h-3.5 w-3.5" />
      {!compact && <span>Open agency dashboard</span>}
    </button>
  );
}

/** Inside the main agency's dashboard as Super Admin: one click back to the Super Admin console (ends the acting session, then the console opens). */
function BackToSuperAdminButton({ onClick, compact = false }: { onClick: () => void; compact?: boolean }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-xl border border-brand/40 bg-brand/10 px-3 py-1.5 text-xs font-semibold text-brand transition hover:bg-brand/15"
      title="Back to the Super Admin dashboard"
    >
      <ShieldCheck className="h-3.5 w-3.5" />
      {!compact && <span>Super Admin dashboard</span>}
    </button>
  );
}

export default function DashboardShell({ area, children }: { area: Area; children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [agency, setAgencyState] = useState<Agency | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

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
    const acting = isActingSession();
    clearSession();
    router.replace(acting ? "/admin" : "/login"); // leaving an acting session returns to the admin console
  }

  // Realtime WhatsApp notifications for the agency dashboard — a small
  // toast the instant a traveller messages (or an agent replies), so an
  // agency notices new activity without needing to refresh any page. Any
  // open LeadDrawer for that conversation gets its own live reload too
  // (see LeadDrawer.tsx's own useWhatsAppRealtime call).
  const { t } = useLanguage();
  const seenMessages = useRef<Set<string>>(new Set());
  const onWhatsAppActivity = useCallback((event: WhatsAppRealtimeEvent) => {
    if (event.type === "refund_update") {
      if (window.location.pathname.startsWith("/agency/refunds")) return;
      const amount = formatMoney(event.amount_cents ?? 0, event.currency || "USD");
      toast.info(`${event.name || t("waInbox.customer")} · ${amount} · ${event.public_ref ?? ""}`, {
        title: event.status === "requested" ? t("dashboard.nav.refundRequested") : event.status === "succeeded" ? t("dashboard.nav.refundDone") : t("dashboard.nav.refundUpdate"),
        href: "/agency/refunds",
      });
      return;
    }
    if (event.type === "booking_update") {
      const amount = formatMoney(event.amount_cents ?? 0, event.currency || "USD");
      const who = event.name || t("waInbox.customer");
      const title =
        event.outcome === "failed" ? t("dashboard.nav.bookingFailed") : event.outcome === "awaiting_agent" ? t("dashboard.nav.bookingConfirmHotel") : t("dashboard.nav.bookingPaid");
      toast.info(`${who} · ${amount}`, { title, href: "/agency/bookings" });
      return;
    }
    if (event.type === "whatsapp_feedback") {
      // A customer just rated their chat: tell the agency wherever they are (the Feedback page refreshes itself).
      if (window.location.pathname.startsWith("/agency/feedback")) return;
      const stars = typeof event.rating === "number" ? "★".repeat(event.rating) + "☆".repeat(5 - event.rating) : "";
      toast.info(event.comment || stars, {
        title: `${t("dashboard.nav.feedbackNew")}${stars ? ` ${stars}` : ""} — ${event.name || t("waInbox.customer")}`,
        href: "/agency/feedback",
      });
      return;
    }
    // Only the "customer's message just arrived" event is worth a toast: the
    // follow-up event (after the AI replied) would just repeat it.
    if (event.phase !== "received") return;
    if (event.message_id) {
      if (seenMessages.current.has(event.message_id)) return;
      seenMessages.current.add(event.message_id);
      if (seenMessages.current.size > 200) seenMessages.current.clear();
    }
    if (window.location.pathname.startsWith("/agency/whatsapp")) return; // the inbox itself shows it
    const who = event.name || t("waInbox.customer");
    const contact = [event.phone, event.email].filter(Boolean).join(" · ");
    toast.info(event.preview || "", {
      title: contact ? `${who} — ${contact}` : who,
      href: event.conversation_id ? `/agency/whatsapp?c=${event.conversation_id}` : "/agency/whatsapp",
    });
  }, [t]);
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
        {/* A collapsible/hover-expanding rail used to live here. It went
         * through several redesigns this session (a floating border
         * toggle, a hover-to-peek overlay, a docked bottom toggle) chasing
         * recurring visual glitches — a hover tooltip detaching from the
         * toggle mid-transition, content appearing to jump, and finally a
         * rendering artifact in the browser's own scrollbar gutter during
         * the width transition. A fixed-width sidebar has none of these
         * failure modes, since nothing about it ever animates/transitions. */}
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 self-start border-r border-white/10 bg-[#140a28] text-white lg:block">
          <Sidebar area={area} agency={agency} />
        </aside>

        <MobileSidebarDrawer open={mobileOpen} onClose={() => setMobileOpen(false)}>
          <div className="flex justify-end px-3 pt-3">
            <button
              onClick={() => setMobileOpen(false)}
              aria-label="Close menu"
              className="rounded-lg p-1.5 text-white/70 hover:text-white"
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
              <Logo tagline="" />
              {area === "admin" && (
                <span className="rounded-full bg-brand px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-brand-foreground">
                  Admin
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {area === "admin" && <AdminNotificationBell />}
              {area === "admin" && <OpenMainDashboardButton compact />}
              {area === "agency" && (user.acting_super_admin || isActingSession()) && <BackToSuperAdminButton compact onClick={signOut} />}
              <LanguageToggle />
              <ThemeToggle />
            </div>
          </div>
          {/* Desktop header — `sticky top-0`, so it never moves while the
              page content underneath scrolls (unlike the version before
              this, which just sat once at the top of the column and
              scrolled away with everything else). Its own inner row is
              capped at the same `max-w-[1600px]` as `<main>` below so its
              content lines up with the page instead of stretching the
              full column width while the content beneath stays narrower. */}
          {area === "admin" ? (
            <header className="sticky top-0 z-30 hidden border-b border-border bg-surface/90 px-8 py-3 backdrop-blur lg:block">
              <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-bold">
                    <ShieldCheck className="h-4 w-4 text-brand" />
                    Super Admin Console
                  </p>
                  <p className="truncate text-xs text-muted">
                    Run every agency on the platform from here — approvals, billing, WhatsApp, the works.
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <AdminNotificationBell />
                  <OpenMainDashboardButton />
                  <LanguageToggle />
                  <ThemeToggle />
                  <div className="h-6 w-px bg-border" aria-hidden />
                  <Link
                    href="/admin/account"
                    className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 transition hover:bg-foreground/5"
                  >
                    <Avatar name={user.full_name || user.email} src={user.avatar_url} />
                    <span className="min-w-0 text-left">
                      <span className="block max-w-36 truncate text-xs font-semibold">{user.full_name || "Super Admin"}</span>
                      <span className="block max-w-36 truncate text-[10px] text-muted">{user.email}</span>
                    </span>
                  </Link>
                  <Tooltip label="Sign out" side="top">
                    <button
                      onClick={signOut}
                      aria-label="Sign out"
                      className="shrink-0 rounded-lg p-2 text-muted transition hover:bg-danger/10 hover:text-danger"
                    >
                      <LogOut className="h-4 w-4" />
                    </button>
                  </Tooltip>
                </div>
              </div>
            </header>
          ) : (
            <header className="sticky top-0 z-30 hidden border-b border-border bg-surface/90 px-8 py-2 backdrop-blur lg:block">
              <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4">
                <p className="flex min-w-0 items-center gap-1.5 text-sm font-bold">
                  <Building2 className="h-4 w-4 shrink-0 text-brand" />
                  <span className="truncate">{agency?.name ?? "Agency Dashboard"}</span>
                </p>
                <div className="flex shrink-0 items-center gap-3">
                  {(user.acting_super_admin || isActingSession()) && <BackToSuperAdminButton onClick={signOut} />}
                  {agency && (
                    <>
                      {!agency.is_platform_owned && (
                      <Link
                        href="/agency/billing"
                        title={agency.credits_balance < 20 ? "Running low: top up" : "Buy more credits"}
                        className={clsx(
                          "flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold transition hover:border-brand/50",
                          agency.status === "active" && agency.credits_balance < 20 ? "border-warning/50 bg-warning/10 text-warning" : "border-border bg-background"
                        )}
                      >
                        <Coins className="h-4 w-4 text-brand" />
                        <span className="tabular-nums">{formatNumber(agency.credits_balance)}</span>
                        <span className="text-brand">{agency.status === "active" && agency.credits_balance < 20 ? "Top up" : "Buy credits"}</span>
                      </Link>
                      )}
                      <a
                        href={`/?agy=${encodeURIComponent(agency.slug)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1.5 rounded-xl bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground shadow-sm transition hover:opacity-90"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open AI planner
                      </a>
                      <div className="h-6 w-px bg-border" aria-hidden />
                    </>
                  )}
                  <LanguageToggle />
                  <ThemeToggle />
                  <div className="h-6 w-px bg-border" aria-hidden />
                  <Link
                    href="/agency/account"
                    className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 transition hover:bg-foreground/5"
                  >
                    <Avatar name={user.full_name || user.email} src={user.avatar_url} />
                    <span className="min-w-0 text-left">
                      <span className="block max-w-36 truncate text-xs font-semibold">{user.full_name || user.email}</span>
                      <span className="block max-w-36 truncate text-[10px] text-muted">{ROLE_LABELS[user.role]}</span>
                    </span>
                  </Link>
                  <Tooltip label="Sign out" side="top">
                    <button
                      onClick={signOut}
                      aria-label="Sign out"
                      className="shrink-0 rounded-lg p-2 text-muted transition hover:bg-danger/10 hover:text-danger"
                    >
                      <LogOut className="h-4 w-4" />
                    </button>
                  </Tooltip>
                </div>
              </div>
            </header>
          )}
          {area === "agency" && (user.acting_super_admin || isActingSession()) && (
            <div className="flex items-center justify-between gap-3 bg-brand px-4 py-1.5 text-xs font-semibold text-brand-foreground">
              <span>Working inside {agency?.name ?? "the main agency"} as Super Admin. This is the agency view, not the admin console.</span>
              <button onClick={signOut} className="rounded-lg bg-white/20 px-2.5 py-1 hover:bg-white/30">Back to Super Admin</button>
            </div>
          )}
          <main className="min-w-0 flex-1 px-4 py-4 sm:px-6 sm:py-5">
            {/* Wider than the client-facing portal's own `max-w-6xl` (that
               content is reading-width text/cards, which genuinely
               benefits from staying capped even on an ultra-wide monitor)
               — dashboard pages are mostly data-dense tables, where the
               old 1152px cap meant a wide desktop window had hundreds of
               idle pixels on the right while the SAME table still needed
               horizontal scrolling to see its last column or two. */}
            <div className="mx-auto max-w-[1600px]">
              {area === "agency" && agency && <AgencyStatusBanner agency={agency} />}
              {children}
            </div>
          </main>
        </div>
      </div>
      <Toaster />
      <PaymentResultHost />
    </DashboardContext.Provider>
  );
}
