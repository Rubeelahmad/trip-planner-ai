"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { getStoredUser, getToken, homeForRole, type Role, type SessionUser } from "@/lib/b2bApi";

const noopSubscribe = () => () => {};

/**
 * Sets the tab title for a client page (these pages can't export
 * `metadata`, and a rendered <title> would sit *after* the root layout's
 * one, which browsers ignore). Restores the previous title on unmount so
 * it doesn't leak into the next route.
 */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

/** `window.location.origin`, hydration-safe: "" during SSR and the
 * hydration pass, the real origin right after. */
export function useOrigin(): string {
  return useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => ""
  );
}

function subscribeStorage(onChange: () => void) {
  // Another tab signing in/out updates this one too.
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/** A string snapshot (compared by value) so useSyncExternalStore doesn't
 * see a "new" object on every read. "" = no session. */
function sessionSnapshot(): string {
  const token = getToken();
  const user = getStoredUser();
  return token && user ? JSON.stringify(user) : "";
}

/**
 * The dashboard session remembered in this browser, if any. `ready` is
 * false during SSR/hydration (storage isn't readable there), so callers
 * can avoid a hydration mismatch.
 */
export function useStoredSession(): { ready: boolean; user: SessionUser | null } {
  const raw = useSyncExternalStore<string | null>(subscribeStorage, sessionSnapshot, () => null);
  const user = useMemo(() => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SessionUser;
    } catch {
      return null;
    }
  }, [raw]);
  return { ready: raw !== null, user };
}

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Platform admin",
  agency_admin: "Agency admin",
  agency_agent: "Agency agent",
};

/**
 * Where to go after signing in: the `?next=` path when it is a safe,
 * same-site path that this role can actually open, else the role's home.
 * Only call from event handlers (reads window.location).
 */
export function postLoginPath(role: Role): string {
  const home = homeForRole(role);
  if (typeof window === "undefined") return home;
  let next: string | null = null;
  try {
    next = new URLSearchParams(window.location.search).get("next");
  } catch {
    return home;
  }
  if (!next) return home;
  // Same-site paths only: "/x" but never "//host" or "/\host" (both are
  // protocol-relative to browsers), and no control characters — browsers
  // strip tabs/newlines, which would turn "/\t/host" into "//host".
  if (!next.startsWith("/") || next.startsWith("//") || /[\u0000-\u001F\u007F\\]/.test(next)) return home;
  if (/^\/(login|signup)(?=$|[/?#])/.test(next)) return home;
  const area = /^\/(admin|agency)(?=$|[/?#])/.exec(next)?.[1];
  if (area === "admin" && role !== "super_admin") return home;
  if (area === "agency" && role === "super_admin") return home;
  return next;
}
