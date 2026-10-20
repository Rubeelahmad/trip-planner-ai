"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { siteApi, type PublicSite } from "@/lib/b2bApi";
import { useTenant } from "@/components/portal/TenantProvider";
import { applyTheme, clearTheme } from "@/lib/siteTheme";

const PREVIEW_KEY = "ptt_site_preview";

export interface SiteState {
  /** Null on the main website and until the agency's site has loaded. */
  site: PublicSite | null;
  /** The agency has published its own site configuration (or is being previewed). */
  customized: boolean;
  previewing: boolean;
  /** Passed to page loads so a custom page in the preview resolves against the draft. */
  previewToken: string | null;
  loading: boolean;
}

const SiteContext = createContext<SiteState>({ site: null, customized: false, previewing: false, previewToken: null, loading: false });

/** Reads the preview token from the URL once (and keeps it for the tab), never from anything an agency stored. */
function readPreviewToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("preview");
    if (fromUrl) {
      window.sessionStorage.setItem(PREVIEW_KEY, fromUrl);
      return fromUrl;
    }
    return window.sessionStorage.getItem(PREVIEW_KEY);
  } catch {
    return null;
  }
}

/**
 * Loads the agency's published site configuration (the draft only with a valid preview token) and applies its theme.
 * Inside the planner route group, below TenantProvider. The main website never fetches or applies anything here.
 */
export function SiteProvider({ children }: { children: ReactNode }) {
  const tenant = useTenant();
  const [state, setState] = useState<SiteState>({ site: null, customized: false, previewing: false, previewToken: null, loading: true });
  const key = tenant.loading ? null : tenant.agency ? tenant.agency.slug : "main";

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    if (key === "main") {
      queueMicrotask(() => !cancelled && setState({ site: null, customized: false, previewing: false, previewToken: null, loading: false }));
      return () => {
        cancelled = true;
      };
    }
    const token = readPreviewToken();
    siteApi
      .public(token)
      .then((site) => {
        if (cancelled) return;
        const on = site.customized && site.config !== null;
        if (on && site.config) applyTheme(site.config);
        setState({ site, customized: on, previewing: site.preview, previewToken: site.preview ? token : null, loading: false });
      })
      .catch(() => {
        // A bad or expired preview link, or an unreachable API: fall back to the agency's normal look.
        try {
          window.sessionStorage.removeItem(PREVIEW_KEY);
        } catch {
          /* ignore */
        }
        if (!cancelled) setState({ site: null, customized: false, previewing: false, previewToken: null, loading: false });
      });
    return () => {
      cancelled = true;
      clearTheme();
    };
  }, [key]);

  return <SiteContext.Provider value={state}>{children}</SiteContext.Provider>;
}

export function useSite(): SiteState {
  return useContext(SiteContext);
}
