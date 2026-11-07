"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Bell, BellOff, CheckCheck, ChevronRight, X } from "lucide-react";
import { dismissAllNotifications, dismissNotification, useAdminNotifications } from "@/lib/adminNotifications";
import { timeAgo } from "@/lib/format";

/** The Super Admin's notification bell: a red count of what is still waiting, and a panel listing it. A notification stays until it is
 * crossed out (opening one takes you to the place that needs action but does not remove it), and the count follows every dismissal. */
export default function AdminNotificationBell() {
  const router = useRouter();
  const { items, count, loaded, error } = useAdminNotifications();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = count === 0 ? "Notifications" : `Notifications, ${count} waiting`;

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-surface text-muted transition hover:border-brand/50 hover:text-brand"
      >
        <Bell className="h-4 w-4" aria-hidden />
        {count > 0 && (
          <span
            aria-hidden
            className="absolute -end-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold leading-none text-white ring-2 ring-surface"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute end-0 top-11 z-50 w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl shadow-black/20"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <p className="text-sm font-bold">
              Notifications{count > 0 && <span className="ms-2 rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-semibold text-danger">{count} waiting</span>}
            </p>
            {items.length > 0 && (
              <button type="button" onClick={() => void dismissAllNotifications()} className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
                <CheckCheck className="h-3.5 w-3.5" aria-hidden />
                Dismiss all
              </button>
            )}
          </div>

          <div className="max-h-[26rem] overflow-y-auto">
            {!loaded ? (
              <p className="px-4 py-8 text-center text-xs text-muted">Loading…</p>
            ) : error && items.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-danger">{error}</p>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                <BellOff className="h-6 w-6 text-muted" aria-hidden />
                <p className="text-sm font-semibold">You are all caught up</p>
                <p className="text-xs text-muted">New requests from agencies and visitors will appear here the moment they arrive.</p>
              </div>
            ) : (
              <ul className="divide-y divide-border/70">
                {items.map((n) => (
                  <li key={n.id} className="group relative flex items-start gap-1 px-2 py-1">
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        if (n.link) router.push(n.link);
                      }}
                      className={clsx("flex min-w-0 flex-1 items-start gap-3 rounded-xl px-2 py-2.5 text-start transition hover:bg-foreground/5", !n.link && "cursor-default")}
                    >
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-danger" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold leading-snug">{n.title}</span>
                        {n.body && <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{n.body}</span>}
                        <span className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                          {timeAgo(n.created_at)}
                          {n.link && <span className="inline-flex items-center font-semibold text-brand">Open<ChevronRight className="h-3 w-3 rtl:rotate-180" aria-hidden /></span>}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void dismissNotification(n.id)}
                      aria-label={`Dismiss: ${n.title}`}
                      title="Dismiss"
                      className="mt-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-danger/10 hover:text-danger"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
