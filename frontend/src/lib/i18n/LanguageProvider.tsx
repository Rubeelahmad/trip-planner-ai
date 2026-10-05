"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { LOCALES, TRANSLATIONS, type Locale } from "./translations";

const STORAGE_KEY = "lang";

function dirFor(locale: Locale): "ltr" | "rtl" {
  return LOCALES.find((l) => l.code === locale)?.dir ?? "ltr";
}

/** Arabic-speaking regions used to guess a first-time visitor's language
 * before they've ever made an explicit choice (see LANG_INIT_SCRIPT). Once
 * someone picks a language via the toggle, that choice is stored and wins
 * over this guess on every later visit — this list only decides the very
 * first impression. */
const ARABIC_TIMEZONES = [
  "Asia/Riyadh", "Asia/Jeddah", "Asia/Qatar", "Asia/Bahrain", "Asia/Kuwait",
  "Asia/Dubai", "Asia/Muscat", "Asia/Baghdad", "Asia/Amman", "Asia/Beirut",
  "Asia/Damascus", "Asia/Gaza", "Asia/Hebron", "Africa/Cairo", "Africa/Casablanca",
  "Africa/Tunis", "Africa/Algiers", "Africa/Tripoli", "Africa/Khartoum",
];

/** Applied before paint (see root layout.tsx) so the page never flashes
 * English/LTR before switching to a stored Arabic/RTL preference — same
 * reasoning and pattern as THEME_INIT_SCRIPT in ThemeToggle.tsx, just for
 * `lang`/`dir` instead of `data-theme`. If the visitor has never picked a
 * language before, guess Arabic for Arabic-speaking regions (by timezone
 * and browser language) instead of defaulting to English outright. */
export const LANG_INIT_SCRIPT = `
try {
  var stored = localStorage.getItem('${STORAGE_KEY}');
  var lang;
  if (stored === 'ar' || stored === 'en') {
    lang = stored;
  } else {
    var tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    var arabicTimezones = ${JSON.stringify(ARABIC_TIMEZONES)};
    var navLang = (navigator.language || (navigator.languages && navigator.languages[0]) || '').toLowerCase();
    lang = (arabicTimezones.indexOf(tz) !== -1 || navLang.indexOf('ar') === 0) ? 'ar' : 'en';
  }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
} catch (e) {}
`;

interface LanguageContextValue {
  locale: Locale;
  dir: "ltr" | "rtl";
  setLocale: (locale: Locale) => void;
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

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing to DOM state LANG_INIT_SCRIPT already applied pre-hydration, not knowable at SSR time
    setLocaleState(document.documentElement.lang === "ar" ? "ar" : "en");
  }, []);

  function setLocale(next: Locale) {
    setLocaleState(next);
    document.documentElement.lang = next;
    document.documentElement.dir = dirFor(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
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
