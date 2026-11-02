"use client";

import type { LucideIcon } from "lucide-react";
import { ArrowRight, LayoutDashboard, Sparkles, Users } from "lucide-react";
import { Section, SectionHeading } from "@/components/portal/marketing/LandingSections";
import Reveal from "@/components/portal/marketing/Reveal";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const WHAT: { key: "a" | "b" | "c"; icon: LucideIcon }[] = [
  { key: "a", icon: Sparkles },
  { key: "b", icon: Users },
  { key: "c", icon: LayoutDashboard },
];
const HOW: ("a" | "b" | "c" | "d")[] = ["a", "b", "c", "d"];

/** "What we do" and "how we do it", in plain words, right under the hero so an agency owner gets the idea before the long page. */
export default function AboutSection() {
  const { t } = useLanguage();
  return (
    <Section id="about" labelledBy="about-heading">
      <SectionHeading id="about-heading" eyebrow={t("forAgencies.about.eyebrow")} title={t("forAgencies.about.title")} description={t("forAgencies.about.description")} />

      <div className="mt-10 grid gap-5 lg:mt-14 lg:grid-cols-2 lg:gap-6">
        <Reveal className="rounded-3xl border border-border bg-surface p-5 shadow-sm sm:p-7">
          <h3 className="text-sm font-bold uppercase tracking-[0.14em] text-brand">{t("forAgencies.about.whatTitle")}</h3>
          <ul className="mt-5 space-y-5">
            {WHAT.map(({ key, icon: Icon }) => (
              <li key={key} className="flex items-start gap-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="font-semibold">{t(`forAgencies.about.what.${key}.title`)}</p>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{t(`forAgencies.about.what.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ul>
        </Reveal>

        <Reveal delay={100} className="rounded-3xl border border-border bg-surface p-5 shadow-sm sm:p-7">
          <h3 className="text-sm font-bold uppercase tracking-[0.14em] text-brand">{t("forAgencies.about.howTitle")}</h3>
          <ol className="mt-5 space-y-5">
            {HOW.map((key, i) => (
              <li key={key} className="flex items-start gap-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand font-display text-xl text-brand-foreground" aria-hidden>
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold">{t(`forAgencies.about.how.${key}.title`)}</p>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{t(`forAgencies.about.how.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ol>
        </Reveal>
      </div>

      <Reveal delay={150} className="mt-8 text-center">
        <a href="#pricing" className="inline-flex h-11 items-center gap-2 rounded-xl border border-border bg-surface px-5 text-sm font-semibold transition hover:border-brand/40 hover:text-brand">
          {t("forAgencies.about.cta")}
          <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
        </a>
      </Reveal>
    </Section>
  );
}
