"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, Loader2, Menu, X } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import PageSeo from "@/components/portal/site/PageSeo";
import RequireFeature from "@/components/portal/RequireFeature";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import { useTenant } from "@/components/portal/TenantProvider";
import ThreadSidebar from "@/components/chat/ThreadSidebar";
import ChatWindow from "@/components/chat/ChatWindow";
import { ApiError, checkHealth } from "@/lib/api";
import { createThread, deleteThread, listThreads, type ThreadSummary } from "@/lib/chatApi";
import type { AgencyFeatureKey } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function PlannerHome() {
  const { t } = useLanguage();
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);

  useEffect(() => {
    checkHealth().then(setApiOnline);
  }, []);

  return (
    <PortalShell fullHeight apiOnline={apiOnline}>
      <PageSeo page="plan" />
      <HomeGate>
        <RequireLeadInfo
          title={t("requireLeadInfo.planTitle")}
          description={t("requireLeadInfo.planDescription")}
        >
          <ChatPlanner />
        </RequireLeadInfo>
      </HomeGate>
    </PortalShell>
  );
}

// "/" doubles as this site's home/landing route regardless of which
// features an agency has turned on — unlike the other gated pages (which
// a traveler only reaches by clicking a nav item that's already hidden,
// or an old bookmark), landing HERE is often just "the agency's link",
// with no feature in mind yet. So instead of a plain RequireFeature gate
// (which would make the homepage itself look broken for an agency that
// disabled AI planning but still offers Flights/Hotels), a disabled AI
// planner redirects straight to the first feature that IS enabled. Only
// an agency with every single feature turned off falls through to the
// plain gate below.
const HOME_FALLBACKS: { feature: AgencyFeatureKey; path: string }[] = [
  { feature: "flights", path: "/flights" },
  { feature: "hotels", path: "/hotels" },
  { feature: "packages", path: "/packages" },
  { feature: "popular_searches", path: "/popular-searches" },
];

function HomeGate({ children }: { children: React.ReactNode }) {
  const tenant = useTenant();
  const router = useRouter();
  const enabled = tenant.agency?.enabled_features.plan_with_ai ?? true;
  const fallback = HOME_FALLBACKS.find((f) => tenant.agency?.enabled_features[f.feature]);

  useEffect(() => {
    if (!enabled && fallback) router.replace(tenant.href(fallback.path));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tenant.href is a fresh function every render; re-running this on every render would be harmless but pointless
  }, [enabled, fallback, router]);

  // While redirecting to a feature that IS enabled, render nothing rather
  // than flash the "not available" gate first. If NOTHING is enabled
  // (no fallback either), fall through to that gate — there's genuinely
  // nowhere else to send them.
  if (!enabled && fallback) return null;
  return <RequireFeature feature="plan_with_ai">{children}</RequireFeature>;
}

/** Drops `q` from the address bar (keeping `agency` etc.) so a reload doesn't start another trip. */
function stripPrefillParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("q")) return;
  url.searchParams.delete("q");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

/** The trip-history/new-trip rail (ThreadSidebar) was `hidden md:flex` —
 * below that breakpoint there was no way at all to switch trips, browse
 * history, or even see a "new trip" button; a phone visitor was stuck on
 * whatever thread loaded. This is that functionality's mobile home: the
 * same slide-in/backdrop-fade pattern as DashboardShell's sidebar drawer,
 * staying mounted through the close transition instead of vanishing
 * instantly. */
function MobileThreadDrawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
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
      className={`fixed inset-0 z-40 bg-black/40 transition-opacity duration-300 ease-in-out md:hidden ${
        entered ? "opacity-100" : "opacity-0"
      }`}
      onClick={onClose}
    >
      <aside
        className={`h-full w-80 max-w-[85vw] border-e border-border bg-surface shadow-2xl transition-transform duration-300 ease-in-out ${
          entered ? "translate-x-0" : "-translate-x-full rtl:translate-x-full"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-end px-3 pt-3">
          <button onClick={onClose} aria-label="Close menu" className="rounded-lg p-1.5 text-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="h-[calc(100%-44px)]">{children}</div>
      </aside>
    </div>
  );
}

function ChatPlanner() {
  const { agencyKey } = useTenant();
  const { t } = useLanguage();
  // `?q=<text>` hand-off from the Flights/Hotels/Packages tabs ("Plan this
  // trip with AI") — only pre-fills the message box, never auto-sent, as a
  // search costs the agency a credit. Read via useSearchParams (reactive to
  // client-side navigation) rather than window.location.search in a lazy
  // useState initializer: Next's router cache can reuse an already-mounted
  // "/" instance for a soft navigation (e.g. the traveller visited the
  // homepage earlier this session), in which case a mount-only read would
  // never see the new q at all.
  const rawQ = useSearchParams().get("q");
  const [prefill, setPrefill] = useState<string | null>(() => {
    const q = rawQ?.trim();
    return q ? q.slice(0, 1000) : null;
  });
  useEffect(() => {
    const q = rawQ?.trim();
    if (!q) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing local state to a reactive router-provided value (see comment above `rawQ`), not derivable state
    setPrefill(q.slice(0, 1000));
  }, [rawQ]);
  const [prefillThreadId, setPrefillThreadId] = useState<string | null>(null);
  // Remembered per tenant, so switching between the platform site and an
  // agency's widget in the same browser doesn't point at a thread that
  // belongs to the other one.
  const STORAGE_KEY = `tripPlannerActiveThreadId:${agencyKey ?? "direct"}`;
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false);

  const refreshThreads = useCallback(async (): Promise<ThreadSummary[]> => {
    try {
      const list = await listThreads();
      setThreads(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (prefill) stripPrefillParam();
    (async () => {
      const list = await refreshThreads();
      if (cancelled) return;
      const stored = typeof window !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;

      try {
        if (prefill) {
          // A hand-off gets a fresh trip instead of joining the last-open conversation.
          const created = await createThread();
          if (cancelled) return;
          setThreads([created, ...list]);
          setActiveThreadId(created.id);
          setPrefillThreadId(created.id);
        } else if (stored && list.some((t) => t.id === stored)) {
          setActiveThreadId(stored);
        } else if (list.length > 0) {
          setActiveThreadId(list[0].id);
        } else {
          const created = await createThread();
          if (cancelled) return;
          setThreads([created]);
          setActiveThreadId(created.id);
        }
      } catch {
        setInitError(
          "Could not reach the trip planner API. Make sure the FastAPI backend is running."
        );
      } finally {
        if (!cancelled) setInitializing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshThreads, STORAGE_KEY, prefill]);

  // The draft belongs to the fresh trip only — once the traveller switches
  // away it's dropped, so coming back doesn't re-fill the box.
  if (prefillThreadId && activeThreadId !== prefillThreadId) setPrefillThreadId(null);

  useEffect(() => {
    if (activeThreadId && typeof window !== "undefined") {
      try {
        localStorage.setItem(STORAGE_KEY, activeThreadId);
      } catch {
        // storage blocked — the active trip just won't be remembered
      }
    }
  }, [activeThreadId, STORAGE_KEY]);

  async function handleNewTrip() {
    setCreating(true);
    setSidebarError(null);
    try {
      const created = await createThread();
      setThreads((prev) => [created, ...prev]);
      setActiveThreadId(created.id);
    } catch {
      setSidebarError("Could not start a new trip — is the backend running?");
    } finally {
      setCreating(false);
    }
  }

  async function handleDeleteThread(id: string) {
    setDeletingId(id);
    setSidebarError(null);
    try {
      await deleteThread(id);
      const remaining = threads.filter((t) => t.id !== id);
      setThreads(remaining);
      if (activeThreadId === id) {
        if (remaining.length > 0) {
          setActiveThreadId(remaining[0].id);
        } else {
          const created = await createThread();
          setThreads([created]);
          setActiveThreadId(created.id);
        }
      }
    } catch (e) {
      setSidebarError(e instanceof ApiError ? e.message : "Could not delete that trip.");
    } finally {
      setDeletingId(null);
    }
  }

  const activeThread = threads.find((th) => th.id === activeThreadId);

  return (
    <>
        <ThreadSidebar
          threads={threads}
          activeThreadId={activeThreadId}
          onSelect={setActiveThreadId}
          onNewTrip={handleNewTrip}
          onDelete={handleDeleteThread}
          creating={creating}
          deletingId={deletingId}
          error={sidebarError}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Mobile-only equivalent of the desktop rail above (that's
             `hidden md:flex`) — otherwise a phone visitor has no way to
             switch trips, browse history, or even see a "new trip" button. */}
          <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface/80 px-3 py-2 backdrop-blur md:hidden">
            <button
              onClick={() => setMobileThreadsOpen(true)}
              aria-label="Trip history"
              className="rounded-lg p-2 text-muted transition hover:bg-foreground/5 hover:text-foreground"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">
              {activeThread?.title ?? t("chat.newTrip")}
            </span>
          </div>

          {initializing ? (
            <div className="flex flex-1 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted" />
            </div>
          ) : initError ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="flex max-w-sm items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{initError}</span>
              </div>
            </div>
          ) : (
            // `key` forces a full remount on thread switch: an in-flight
            // stream for the previous thread becomes an orphaned promise
            // whose setState calls are harmlessly dropped by React instead
            // of leaking that thread's messages/interrupt/data onto the
            // newly-selected thread's UI (the backend run itself isn't
            // affected — it's aborted separately, see ChatWindow's cleanup).
            <ChatWindow
              key={activeThreadId}
              threadId={activeThreadId}
              onTurnComplete={refreshThreads}
              // 5 minutes of silence on a used thread starts a fresh one —
              // the traveler may have changed their mind; coming back
              // shouldn't silently resume stale context. The old thread
              // (with its recommendations send-off) stays in the sidebar.
              onIdleTimeout={handleNewTrip}
              onNewTrip={handleNewTrip}
              creatingTrip={creating}
              initialDraft={prefill && prefillThreadId === activeThreadId ? prefill : undefined}
            />
          )}
        </div>

        <MobileThreadDrawer open={mobileThreadsOpen} onClose={() => setMobileThreadsOpen(false)}>
          <ThreadSidebar
            variant="drawer"
            threads={threads}
            activeThreadId={activeThreadId}
            onSelect={(id) => {
              setActiveThreadId(id);
              setMobileThreadsOpen(false);
            }}
            onNewTrip={async () => {
              await handleNewTrip();
              setMobileThreadsOpen(false);
            }}
            onDelete={handleDeleteThread}
            creating={creating}
            deletingId={deletingId}
            error={sidebarError}
          />
        </MobileThreadDrawer>
    </>
  );
}
