"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import RequireLeadInfo from "@/components/portal/RequireLeadInfo";
import { useTenant } from "@/components/portal/TenantProvider";
import ThreadSidebar from "@/components/chat/ThreadSidebar";
import ChatWindow from "@/components/chat/ChatWindow";
import { ApiError, checkHealth } from "@/lib/api";
import { createThread, deleteThread, listThreads, type ThreadSummary } from "@/lib/chatApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function Home() {
  const { t } = useLanguage();
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);

  useEffect(() => {
    checkHealth().then(setApiOnline);
  }, []);

  return (
    <PortalShell fullHeight apiOnline={apiOnline}>
      <RequireLeadInfo
        title={t("requireLeadInfo.planTitle")}
        description={t("requireLeadInfo.planDescription")}
      >
        <ChatPlanner />
      </RequireLeadInfo>
    </PortalShell>
  );
}

/** `?q=<text>` hand-off from the Flights/Hotels/Packages tabs ("Plan this
 * trip with AI"). It only pre-fills the message box — never auto-sent, as
 * a search costs the agency a credit. */
function readPrefillParam(): string | null {
  if (typeof window === "undefined") return null;
  const q = new URLSearchParams(window.location.search).get("q")?.trim();
  return q ? q.slice(0, 1000) : null;
}

/** Drops `q` from the address bar (keeping `agency` etc.) so a reload doesn't start another trip. */
function stripPrefillParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("q")) return;
  url.searchParams.delete("q");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function ChatPlanner() {
  const { agencyKey } = useTenant();
  // Read once on mount (state, not a ref, so StrictMode's effect re-run still sees it after the URL is cleaned).
  const [prefill] = useState(readPrefillParam);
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
            initialDraft={prefill && prefillThreadId === activeThreadId ? prefill : undefined}
          />
        )}
    </>
  );
}
