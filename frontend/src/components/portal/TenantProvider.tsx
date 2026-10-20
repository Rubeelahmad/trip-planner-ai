"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { publicApi, type PublicBranding } from "@/lib/b2bApi";
import { applyBrandColor, getAgencyKey, getAgencySlug, setKnownAgencySlug, setResolvedAgencyKey } from "@/lib/tenant";
import { hasStoredLocalePreference, useLanguage } from "@/lib/i18n/LanguageProvider";

export interface TenantState {
  /** The agency whose widget this is; null on the platform's own site. */
  agency: PublicBranding | null;
  agencyKey: string | null;
  available: boolean;
  reason: string | null;
  /** The agency has no credits: the planner is viewable but does no work until it tops up. */
  servicePaused: boolean;
  loading: boolean;
  /** Appends ?agy=<slug> (the human-readable public URL form) so links
   * opened in a new tab stay on this tenant — falls back to the raw key
   * only in the brief window before a slug is known. */
  href: (path: string) => string;
}

const TenantContext = createContext<TenantState | null>(null);

export function TenantProvider({ children }: { children: ReactNode }) {
  const { setLocale } = useLanguage();
  const [state, setState] = useState<Omit<TenantState, "href"> & { agencySlug: string | null }>({
    agency: null,
    agencyKey: null,
    agencySlug: null,
    available: true,
    reason: null,
    servicePaused: false,
    loading: true,
  });

  useEffect(() => {
    let cancelled = false;
    const existingKey = getAgencyKey();
    // A slug-only bootstrap (?agy=sunshine, no key resolved yet this
    // session) sends the slug as a query param instead of the usual
    // X-Agency-Key header — every request after this one goes back to
    // the header, once the real key below is cached.
    const slugForBootstrap = existingKey ? null : getAgencySlug();

    publicApi
      .context(slugForBootstrap)
      .then((ctx) => {
        if (cancelled) return;
        applyBrandColor(ctx.agency?.brand_color);
        // Whichever form this request arrived by (key or slug), cache
        // BOTH resolved forms — this is what makes tenant.href() emit
        // ?agy=<slug> links from here on even for a visit that started
        // on an old ?agency=<key> link, and what makes every later
        // request authenticate with X-Agency-Key even for a visit that
        // started on ?agy=<slug>.
        setResolvedAgencyKey(ctx.public_key);
        setKnownAgencySlug(ctx.agency?.slug ?? null);
        // Apply the agency's own configured default language — but ONLY
        // when this visitor has never made an explicit choice themselves
        // (the toggle). LANG_INIT_SCRIPT already started the page in
        // English (the product's universal, region-independent default);
        // this is what lets an agency that set its widget to default to
        // Arabic actually show Arabic on a first-ever visit, one moment
        // later once the agency itself is known.
        const defaultLanguage = ctx.agency?.default_language;
        if (defaultLanguage && !hasStoredLocalePreference()) {
          setLocale(defaultLanguage, { persist: false });
        }
        setState({
          agency: ctx.agency,
          agencyKey: ctx.public_key,
          agencySlug: ctx.agency?.slug ?? null,
          available: ctx.available,
          reason: ctx.reason,
          servicePaused: Boolean(ctx.service_paused),
          loading: false,
        });
      })
      .catch(() => {
        // API unreachable — don't block the page; each tab shows its own
        // connection error when it tries to load data.
        if (!cancelled) {
          setState({ agency: null, agencyKey: existingKey, agencySlug: getAgencySlug(), available: true, reason: null, servicePaused: false, loading: false });
        }
      });
    return () => {
      cancelled = true;
      applyBrandColor(null);
    };
    // Deliberately once-per-mount only (see app/(planner)/layout.tsx —
    // this provider itself stays mounted across client-side navigation,
    // so "once per visit" is the right granularity, not "once per
    // render"); `setLocale` is read fresh via the closure each time this
    // DOES run, so omitting it here doesn't risk it going stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const href = (path: string) => {
    const alias = state.agencySlug ? { param: "agy", value: state.agencySlug } : state.agencyKey ? { param: "agency", value: state.agencyKey } : null;
    if (!alias) return path;
    const sep = path.includes("?") ? "&" : "?";
    return `${path}${sep}${alias.param}=${encodeURIComponent(alias.value)}`;
  };

  return <TenantContext.Provider value={{ ...state, href }}>{children}</TenantContext.Provider>;
}

export function useTenant(): TenantState {
  const ctx = useContext(TenantContext);
  if (!ctx) {
    return { agency: null, agencyKey: null, available: true, reason: null, servicePaused: false, loading: false, href: (p) => p };
  }
  return ctx;
}
