"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { publicApi, type PublicBranding } from "@/lib/b2bApi";
import { applyBrandColor, getAgencyKey } from "@/lib/tenant";

export interface TenantState {
  /** The agency whose widget this is; null on the platform's own site. */
  agency: PublicBranding | null;
  agencyKey: string | null;
  available: boolean;
  reason: string | null;
  loading: boolean;
  /** Appends ?agency=… so links opened in a new tab stay on this tenant. */
  href: (path: string) => string;
}

const TenantContext = createContext<TenantState | null>(null);

export function TenantProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<TenantState, "href">>({
    agency: null,
    agencyKey: null,
    available: true,
    reason: null,
    loading: true,
  });

  useEffect(() => {
    let cancelled = false;
    const agencyKey = getAgencyKey();
    publicApi
      .context()
      .then((ctx) => {
        if (cancelled) return;
        applyBrandColor(ctx.agency?.brand_color);
        setState({ agency: ctx.agency, agencyKey, available: ctx.available, reason: ctx.reason, loading: false });
      })
      .catch(() => {
        // API unreachable — don't block the page; each tab shows its own
        // connection error when it tries to load data.
        if (!cancelled) setState({ agency: null, agencyKey, available: true, reason: null, loading: false });
      });
    return () => {
      cancelled = true;
      applyBrandColor(null);
    };
  }, []);

  const href = (path: string) => {
    if (!state.agencyKey) return path;
    const sep = path.includes("?") ? "&" : "?";
    return `${path}${sep}agency=${encodeURIComponent(state.agencyKey)}`;
  };

  return <TenantContext.Provider value={{ ...state, href }}>{children}</TenantContext.Provider>;
}

export function useTenant(): TenantState {
  const ctx = useContext(TenantContext);
  if (!ctx) {
    return { agency: null, agencyKey: null, available: true, reason: null, loading: false, href: (p) => p };
  }
  return ctx;
}
