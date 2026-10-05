"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import { ArrowLeft, type LucideIcon } from "lucide-react";
import Logo from "@/components/Logo";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { Toaster } from "@/components/ui/toast";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/**
 * Split layout for the dashboard sign-in / sign-up pages: a brand-gradient
 * story panel on the left (collapses to a compact header on phones and
 * tablets) and the form column on the right.
 */
export default function AuthLayout({
  panel,
  compactTagline,
  panelFooter,
  children,
  wide = false,
}: {
  /** Large-screen panel content (headline, value points, next steps). */
  panel: ReactNode;
  /** One short line shown next to the logo in the compact (mobile) header. */
  compactTagline: string;
  panelFooter?: ReactNode;
  children: ReactNode;
  /** Wider form column (the signup form has two-column rows). */
  wide?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className="flex min-h-dvh flex-col bg-background lg:flex-row">
      <aside className="relative isolate overflow-hidden bg-linear-to-br from-brand via-brand to-brand-hover text-brand-foreground lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-[44%] lg:max-w-[620px] lg:flex-col">
        {/* Decoration: warm accent glow + a faint dot grid in the text colour. */}
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-28 -z-10 h-80 w-80 rounded-full bg-accent/40 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-20 -z-10 h-96 w-96 rounded-full bg-brand-foreground/10 blur-3xl" />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 opacity-15 bg-[radial-gradient(circle_at_1px_1px,currentColor_1px,transparent_0)] bg-size-[22px_22px]"
        />

        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-10 lg:pt-9 xl:px-14">
          <Link
            href="/"
            aria-label={t("authPages.layout.homeAriaLabel")}
            className="rounded-2xl bg-surface px-3 py-2 text-foreground shadow-sm transition hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-foreground/70"
          >
            <Logo iconClassName="h-8 w-8" />
          </Link>
          <p className="hidden max-w-[16rem] text-right text-xs font-medium leading-snug opacity-90 sm:block lg:hidden">
            {compactTagline}
          </p>
        </div>

        <div className="hidden flex-1 flex-col justify-center px-10 py-10 lg:flex xl:px-14">{panel}</div>

        {panelFooter && <div className="hidden px-10 pb-9 text-xs lg:block xl:px-14">{panelFooter}</div>}
      </aside>

      <main className="flex flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-muted transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            {t("authPages.layout.backToSite")}
          </Link>
          <div className="flex items-center gap-2">
            <LanguageToggle />
            <ThemeToggle />
          </div>
        </div>
        <div className="flex flex-1 items-start justify-center px-4 pb-14 pt-2 sm:items-center sm:px-8 sm:pt-4">
          <div className={clsx("w-full", wide ? "max-w-xl" : "max-w-md")}>{children}</div>
        </div>
      </main>
      <Toaster />
    </div>
  );
}

/** A value point on the brand panel. */
export function PanelPoint({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3.5">
      <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-foreground/15 ring-1 ring-brand-foreground/20">
        <Icon className="h-4.5 w-4.5" />
      </span>
      <div>
        <p className="text-sm font-semibold">{title}</p>
        {children && <p className="mt-0.5 text-[13px] leading-relaxed opacity-85">{children}</p>}
      </div>
    </li>
  );
}
