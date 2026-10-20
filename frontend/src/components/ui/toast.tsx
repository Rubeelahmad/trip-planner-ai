"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

type ToastTone = "success" | "error" | "info";
interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  /** Optional bold first line and a destination the toast opens when clicked. */
  title?: string;
  href?: string;
}

type Listener = (items: ToastItem[]) => void;

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l(items);
}

function push(tone: ToastTone, message: string, extra?: { title?: string; href?: string }) {
  const id = nextId++;
  items = [...items, { id, tone, message, ...extra }].slice(-4);
  emit();
  setTimeout(() => dismiss(id), tone === "error" ? 6000 : 3500);
}

function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/** Fire-and-forget notifications: `toast.success("Saved")`. Render one
 * <Toaster/> per page shell (DashboardShell / PortalShell already do). */
export const toast = {
  success: (message: string) => push("success", message),
  error: (message: string) => push("error", message),
  info: (message: string, extra?: { title?: string; href?: string }) => push("info", message, extra),
};

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>([]);
  useEffect(() => {
    const l: Listener = (next) => setList(next);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(92vw,360px)] flex-col gap-2">
      {list.map((t) => {
        const Icon = t.tone === "success" ? CheckCircle2 : t.tone === "error" ? AlertTriangle : Info;
        return (
          <div
            key={t.id}
            role="status"
            className={clsx(
              "pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-surface px-3.5 py-3 text-sm shadow-lg",
              t.tone === "success" && "border-success/30",
              t.tone === "error" && "border-danger/30",
              t.tone === "info" && "border-border"
            )}
          >
            <Icon
              className={clsx(
                "mt-0.5 h-4 w-4 shrink-0",
                t.tone === "success" && "text-success",
                t.tone === "error" && "text-danger",
                t.tone === "info" && "text-brand"
              )}
            />
            {t.href ? (
              <Link href={t.href} onClick={() => dismiss(t.id)} className="min-w-0 flex-1">
                {t.title && <span className="block truncate font-semibold">{t.title}</span>}
                <span className="line-clamp-2 break-words">{t.message}</span>
              </Link>
            ) : (
              <span className="flex-1">
                {t.title && <span className="block font-semibold">{t.title}</span>}
                {t.message}
              </span>
            )}
            <button onClick={() => dismiss(t.id)} aria-label="Dismiss" className="text-muted hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
