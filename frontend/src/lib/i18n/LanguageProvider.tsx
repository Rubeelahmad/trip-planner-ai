"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { LOCALES, TRANSLATIONS, type Locale } from "./translations";

// Two SEPARATE preferences share this one provider/toggle component, and
// must NOT share one storage key: a staff member's own language choice
// while using the super-admin or agency dashboard (neither of which is
// even translated beyond a handful of strings) has nothing to do with
// what a traveler should see on that agency's public widget — yet both
// surfaces render the exact same <LanguageToggle/>, on the exact same
// origin. Before this split, a super admin clicking EN/AR once while
// testing the admin dashboard would silently overwrite the ONE shared
// "lang" key — which TenantProvider.tsx treats as "this visitor already
// made an explicit choice" — permanently masking every agency's own
// configured default_language on that same browser from then on. Only
// `/admin` and `/agency` (the internal dashboards) get their own key;
// everything else — the traveler widget, marketing pages, login/signup —
// keeps sharing the original public one, since an explicit pick ANYWHERE
// on the public-facing site is a legitimate "this visitor prefers X"
// signal with no competing agency-configured default to protect.
const STORAGE_KEY = "lang";
const DASHBOARD_STORAGE_KEY = "lang:dashboard";

function isDashboardPath(pathname: string): boolean {
  return /^\/(admin|agency)(\/|$)/.test(pathname);
}

function storageKeyFor(pathname: string): string {
  return isDashboardPath(pathname) ? DASHBOARD_STORAGE_KEY : STORAGE_KEY;
}

function dirFor(locale: Locale): "ltr" | "rtl" {
  return LOCALES.find((l) => l.code === locale)?.dir ?? "ltr";
}

/** Applied before paint (see root layout.tsx) so the page never flashes
 * one `lang`/`dir` before switching to a stored preference — same
 * reasoning and pattern as THEME_INIT_SCRIPT in ThemeToggle.tsx. A
 * first-time visitor (nothing stored yet) always starts in English,
 * deliberately NOT guessed from region/timezone/browser language — the
 * product's language is English-by-default everywhere, full stop. An
 * agency can still set ITS OWN widget to default to Arabic instead (see
 * TenantProvider.tsx, which applies agency.default_language once the
 * agency is known — necessarily a moment after this script runs, since
 * that requires a network round-trip this synchronous script can't make;
 * an agency defaulting to Arabic sees one brief en->ar flip on a
 * first-ever visit, not a flash of the wrong language forever). Once
 * someone picks a language via the toggle, that explicit choice is
 * stored (under a key that depends on which surface they picked it on —
 * see DASHBOARD_STORAGE_KEY above) and wins over both of these on every
 * later visit to that same surface. */
export const LANG_INIT_SCRIPT = `
try {
  var isDashboard = /^\\/(admin|agency)(\\/|$)/.test(window.location.pathname);
  var key = isDashboard ? '${DASHBOARD_STORAGE_KEY}' : '${STORAGE_KEY}';
  var stored = localStorage.getItem(key);
  var lang = (stored === 'ar' || stored === 'en') ? stored : 'en';
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
} catch (e) {}
`;

/** True once this visitor has made an explicit language choice on the
 * PUBLIC surface (via the toggle) — used by TenantProvider.tsx, which
 * only ever runs on the traveler widget, to decide whether applying an
 * agency's configured default_language would be overriding a deliberate
 * pick (never do that) or just filling in the initial English default
 * (fine to do once, before any explicit choice exists). Deliberately
 * checks the public key only, never the dashboard one — a staff member's
 * own admin/agency-dashboard language choice must never count as a
 * traveler's explicit preference (see DASHBOARD_STORAGE_KEY above). */
export function hasStoredLocalePreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "en" || stored === "ar";
  } catch {
    return false;
  }
}

interface LanguageContextValue {
  locale: Locale;
  dir: "ltr" | "rtl";
  /** `persist: false` (used only by TenantProvider.tsx, to apply an
   * agency's configured default_language) updates the DOM/state for this
   * page view WITHOUT writing to localStorage — several agencies can
   * share this same origin with different defaults, so an auto-applied
   * default must never be mistaken for this visitor's own explicit
   * choice on a later visit to a DIFFERENT agency. The language toggle UI
   * always persists (the default), since picking it IS an explicit choice. */
  setLocale: (locale: Locale, options?: { persist?: boolean }) => void;
  /** Dot-path lookup, e.g. t("nav.flights"). Falls back to the English
   * string (then to the key itself) if a translation is missing, so a
   * partially-translated dictionary never renders blank. */
  t: (key: string) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

function lookup(locale: Locale, key: string): string | undefined {
  const parts = key.split(".");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking a nested dictionary by dot-path key
  let node: any = TRANSLATIONS[locale];
  for (const part of parts) {
    if (node == null || typeof node !== "object") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  // Starts "en" on both server and client (see Reveal.tsx for why this
  // exact pattern matters: branching the initial value on
  // localStorage/window here would mismatch the server-rendered markup
  // against the client's first render and trip a hydration error).
  // LANG_INIT_SCRIPT already applied the real preference to <html> before
  // paint; this effect just syncs React's own state to that a moment
  // later, same two-step approach as ThemeToggle.
  const [locale, setLocaleState] = useState<Locale>("en");
  const pathname = usePathname();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing to DOM state LANG_INIT_SCRIPT already applied pre-hydration, not knowable at SSR time
    setLocaleState(document.documentElement.lang === "ar" ? "ar" : "en");
  }, []);

  function setLocale(next: Locale, options?: { persist?: boolean }) {
    setLocaleState(next);
    document.documentElement.lang = next;
    document.documentElement.dir = dirFor(next);
    if (options?.persist === false) return;
    try {
      localStorage.setItem(storageKeyFor(pathname), next);
    } catch {
      // private browsing / storage disabled — just won't persist
    }
  }

  function t(key: string): string {
    return lookup(locale, key) ?? lookup("en", key) ?? key;
  }

  return (
    <LanguageContext.Provider value={{ locale, dir: dirFor(locale), setLocale, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

/** Graceful fallback (English, no-op setter) for anything rendered outside
 * a LanguageProvider, rather than throwing — same convention as
 * useTenant()'s fallback, so a component can't crash the page just by
 * being reused somewhere the provider hasn't been added yet. */
export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (ctx) return ctx;
  return { locale: "en", dir: "ltr", setLocale: () => {}, t: (key) => lookup("en", key) ?? key };
}
