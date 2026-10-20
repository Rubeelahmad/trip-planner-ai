"use client";

import { ArrowRight, Building2, Palette, UserRound } from "lucide-react";
import BrandAd from "@/components/portal/marketing/BrandAd";
import ButtonLink from "@/components/portal/marketing/ButtonLink";
import { Section, SectionHeading } from "@/components/portal/marketing/LandingSections";
import Reveal from "@/components/portal/marketing/Reveal";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Who the product is for: independent travel advisors and agencies, with the brand ad beside it. */
export default function AudienceSection() {
  const { t } = useLanguage();
  const points = [
    { icon: UserRound, title: t("audience.advisorsTitle"), text: t("audience.advisorsText") },
    { icon: Building2, title: t("audience.agenciesTitle"), text: t("audience.agenciesText") },
    { icon: Palette, title: t("audience.brandTitle"), text: t("audience.brandText") },
  ];
  return (
    <Section id="audience" labelledBy="audience-heading">
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:gap-16">
        <div>
          <SectionHeading id="audience-heading" align="left" eyebrow={t("audience.eyebrow")} title={t("audience.title")} description={t("audience.description")} />
          <ul className="mt-8 space-y-5">
            {points.map((p, i) => (
              <Reveal as="li" key={p.title} delay={80 * i} className="flex gap-4">
                <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                  <p.icon className="h-5 w-5" aria-hidden />
                </span>
                <div>
                  <p className="font-semibold">{p.title}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-muted">{p.text}</p>
                </div>
              </Reveal>
            ))}
          </ul>
          <div className="mt-8">
            <ButtonLink href="/signup" size="lg" trailingIcon={ArrowRight}>
              {t("forAgencies.hero.startFreeTrial")}
            </ButtonLink>
          </div>
        </div>
        <Reveal delay={120} className="flex justify-center lg:justify-end">
          <BrandAd />
        </Reveal>
      </div>
    </Section>
  );
}
