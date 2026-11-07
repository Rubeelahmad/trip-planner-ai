"use client";

import { useState } from "react";
import { AlertTriangle, Check, Loader2, MessageSquarePlus, Plane, Trash2, X } from "lucide-react";
import type { ThreadSummary } from "@/lib/chatApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** "3:15 PM" for today, "Yesterday, 3:15 PM", or "Sep 20, 3:15 PM"
 * otherwise — so at a glance it's clear whether a trip in the list was
 * just searched or is from a while back. */
function formatThreadTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";

  const now = new Date();
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;

  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

function ThreadRow({
  thread,
  active,
  deleting,
  onSelect,
  onDelete,
}: {
  thread: ThreadSummary;
  active: boolean;
  deleting: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  if (confirming) {
    return (
      <div className="flex w-full items-center gap-2 rounded-lg bg-danger/5 px-2.5 py-2.5">
        <span className="min-w-0 flex-1 truncate text-xs text-danger">
          Delete &ldquo;{thread.title}&rdquo;?
        </span>
        <button
          onClick={onDelete}
          disabled={deleting}
          aria-label="Confirm delete"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-danger text-white transition hover:brightness-95 disabled:opacity-60 md:h-6 md:w-6"
        >
          {deleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
        </button>
        <button
          onClick={() => setConfirming(false)}
          disabled={deleting}
          aria-label="Cancel delete"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted transition hover:text-foreground md:h-6 md:w-6"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    );
  }

  return (
    <div
      className={`group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition ${
        active ? "bg-brand/10 text-brand" : "text-foreground hover:bg-background"
      }`}
    >
      <button onClick={onSelect} className="flex min-w-0 flex-1 items-start gap-2.5 text-left">
        <Plane className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium">{thread.title}</span>
            <span className="shrink-0 text-[10px] tabular-nums text-muted">
              {formatThreadTimestamp(thread.updated_at)}
            </span>
          </span>
          {thread.last_message_preview && (
            <span className="block truncate text-xs text-muted">
              {thread.last_message_preview}
            </span>
          )}
        </span>
      </button>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setConfirming(true);
        }}
        aria-label="Delete trip"
        title="Delete trip"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted transition hover:bg-danger/10 hover:text-danger focus:opacity-100 md:h-6 md:w-6 md:opacity-0 md:group-hover:opacity-100"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default function ThreadSidebar({
  threads,
  activeThreadId,
  onSelect,
  onNewTrip,
  onDelete,
  creating,
  deletingId,
  error,
  /** Used inside the mobile drawer (ChatPlanner's MobileThreadDrawer) —
   * that already supplies its own slide-in panel, so this renders as a
   * plain full-width flex column instead of the desktop rail's
   * `hidden ... md:flex`. */
  variant = "rail",
}: {
  threads: ThreadSummary[];
  activeThreadId: string | null;
  onSelect: (id: string) => void;
  onNewTrip: () => void;
  onDelete: (id: string) => void;
  creating: boolean;
  deletingId: string | null;
  error?: string | null;
  variant?: "rail" | "drawer";
}) {
  const { t } = useLanguage();
  // Defensive: always show the most recently active trip first, regardless
  // of what order the caller passed in (the backend already sorts this
  // way, but a locally-prepended new thread or a stale list shouldn't be
  // able to put things out of order in the UI).
  const sortedThreads = [...threads].sort(
    (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
  );

  return (
    <aside
      className={
        variant === "drawer"
          ? "flex min-h-0 w-full flex-col bg-surface/60"
          : "hidden min-h-0 w-72 shrink-0 flex-col border-r border-border bg-surface/60 md:flex"
      }
    >
      <div className="p-3">
        <button
          onClick={onNewTrip}
          disabled={creating}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-brand/40 bg-brand/5 py-2.5 text-sm font-medium text-brand transition hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <MessageSquarePlus className="h-4 w-4" />
          {t("chat.newTrip")}
        </button>
      </div>

      {error && (
        <div className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5 text-xs text-danger">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-3">
        {threads.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted">
            No trips planned yet — start one above.
          </p>
        )}
        {sortedThreads.map((t) => (
          <ThreadRow
            key={t.id}
            thread={t}
            active={t.id === activeThreadId}
            deleting={deletingId === t.id}
            onSelect={() => onSelect(t.id)}
            onDelete={() => onDelete(t.id)}
          />
        ))}
      </div>
    </aside>
  );
}
