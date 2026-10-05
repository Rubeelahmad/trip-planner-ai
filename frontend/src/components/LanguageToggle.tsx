"use client";

import { Languages } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { LOCALES } from "@/lib/i18n/translations";

/** EN/AR switch — same placement convention as ThemeToggle (Header,
 * DashboardShell, AuthLayout). Toggling flips `dir` on <html> immediately,
 * so RTL layout applies live without a reload. */
export default function LanguageToggle() {
  const { locale, setLocale, t } = useLanguage();
  const next = LOCALES.find((l) => l.code !== locale) ?? LOCALES[0];

  return (
    <button
      onClick={() => setLocale(next.code)}
      aria-label={t("language.switchTo").replace("{lang}", next.label)}
      title={t("language.switchTo").replace("{lang}", next.label)}
      className="flex h-8 items-center gap-1.5 rounded-lg border border-border px-2 text-xs font-semibold text-muted transition hover:border-brand/50 hover:text-brand"
    >
      <Languages className="h-4 w-4" aria-hidden />
      {next.code.toUpperCase()}
    </button>
  );
}
