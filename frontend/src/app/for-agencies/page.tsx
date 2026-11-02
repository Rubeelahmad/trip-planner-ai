"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, CalendarClock, CircleCheck, LogIn, Sparkles } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import HeroScene from "@/components/portal/HeroScene";
import { useTenant } from "@/components/portal/TenantProvider";
import { LeadStatusBadge, LEAD_STATUSES } from "@/components/dashboard/status";
import { Button } from "@/components/ui";
import ButtonLink from "@/components/portal/marketing/ButtonLink";
import DemoRequestModal from "@/components/portal/marketing/DemoRequestModal";
import AboutSection from "@/components/portal/marketing/AboutSection";
import AudienceSection from "@/components/portal/marketing/AudienceSection";
import ContactSection from "@/components/portal/marketing/ContactSection";
import ExploreMore from "@/components/portal/marketing/ExploreMore";
import Faq, { type FaqItem } from "@/components/portal/marketing/Faq";
import {
  FeaturesSection,
  FinalCta,
  HowItWorksSection,
  InstallSection,
  ProblemsSection,
  ProductionSection,
  Section,
  SectionHeading,
  UseCasesSection,
  WhatsAppAutomationSection,
} from "@/components/portal/marketing/LandingSections";
import PricingSection, { creditCost } from "@/components/portal/marketing/PricingSection";
import ProductTourSection from "@/components/portal/marketing/ProductTourSlider";
import Reveal from "@/components/portal/marketing/Reveal";
import ScrollProgressBar from "@/components/portal/marketing/ScrollProgressBar";
import SectionNav from "@/components/portal/marketing/SectionNav";
import StatsSection from "@/components/portal/marketing/StatsSection";
import WidgetMock from "@/components/portal/marketing/WidgetMock";
import { useDocumentTitle } from "@/components/portal/marketing/hooks";
import { publicApi, type PublicPlans } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useApi } from "@/lib/useApi";

export default function ForAgenciesPage() {
  useDocumentTitle("For travel agencies — Plan To Travel");
  return (
    <PortalShell>
      <ForAgencies />
    </PortalShell>
  );
}

function ForAgencies() {
  const { t } = useLanguage();
  const plans = useApi(() => publicApi.plans(), []);
  const trialCredits = plans.data?.trial_credits ?? null;

  return (
    <>
      <ScrollProgressBar />
      <Hero trialCredits={trialCredits} />
      <StatsSection />
      <SectionNav />
      <AboutSection />
      <HowItWorksSection trialCredits={trialCredits} />
      <FeaturesSection costs={plans.data?.credit_costs ?? null} />
      <WhatsAppAutomationSection />
      <ProductTourSection />

      <Section id="pricing" labelledBy="pricing-heading" className="bg-surface/50">
        <SectionHeading
          id="pricing-heading"
          eyebrow={t("forAgencies.pricing.eyebrow")}
          title={t("forAgencies.pricing.title")}
          description={t("forAgencies.pricing.description")}
        />
        <div className="mt-12">
          <PricingSection data={plans.data} loading={plans.loading} error={plans.error} onRetry={plans.reload} />
        </div>
      </Section>

      <Section id="faq" labelledBy="faq-heading">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-14">
          <div>
            <SectionHeading
              id="faq-heading"
              align="left"
              eyebrow={t("forAgencies.faq.eyebrow")}
              title={t("forAgencies.faq.title")}
              description={t("forAgencies.faq.description")}
            />
            <Reveal delay={100} className="mt-8 hidden rounded-2xl border border-border bg-surface p-5 lg:block">
              <p className="text-sm font-semibold">{t("forAgencies.faq.alreadyWithUs")}</p>
              <p className="mt-1 text-sm text-muted">{t("forAgencies.faq.signInHint")}</p>
              <Link
                href="/login"
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline hover:underline-offset-4"
              >
                <LogIn className="h-4 w-4" aria-hidden />
                {t("portal.linkAgencySignIn")}
              </Link>
            </Reveal>
          </div>
          <Reveal delay={150}>
            <Faq items={faqItems(plans.data, t)} />
          </Reveal>
        </div>
      </Section>

      <ExploreMore
        items={[
          { id: "audience", title: t("forAgencies.more.audience.title"), hint: t("forAgencies.more.audience.hint"), children: <AudienceSection /> },
          { id: "use-cases", title: t("forAgencies.more.useCases.title"), hint: t("forAgencies.more.useCases.hint"), children: <UseCasesSection /> },
          { id: "problems", title: t("forAgencies.more.problems.title"), hint: t("forAgencies.more.problems.hint"), children: <ProblemsSection /> },
          { id: "production", title: t("forAgencies.more.production.title"), hint: t("forAgencies.more.production.hint"), children: <ProductionSection /> },
          { id: "install", title: t("forAgencies.more.install.title"), hint: t("forAgencies.more.install.hint"), children: <InstallSection /> },
        ]}
      />

      <ContactSection />
      <FinalCta trialCredits={trialCredits} />
    </>
  );
}

// --- hero ----------------------------------------------------------------------------------

function Hero({ trialCredits }: { trialCredits: number | null }) {
  const tenant = useTenant();
  const { t } = useLanguage();
  const [demoOpen, setDemoOpen] = useState(false);
  const heroLines = [t("forAgencies.hero.line1"), t("forAgencies.hero.line2"), t("forAgencies.hero.line3")];
  return (
    <section aria-labelledby="hero-heading" className="relative isolate overflow-hidden bg-[#0f0824] px-4 pb-20 pt-12 text-white sm:px-6 sm:pt-20 lg:pb-28">
      <HeroScene scene="city" shade="left" />

      <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10 xl:gap-16">
        <div className="text-center lg:text-left">
          <Reveal as="div" className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-xs font-semibold text-[#ffd9a0] backdrop-blur">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {t("forAgencies.hero.badge")}
          </Reveal>
          <Reveal delay={80}>
            <h1
              id="hero-heading"
              className="font-display mt-5 text-4xl font-normal leading-[1.04] tracking-tight sm:text-5xl xl:text-7xl"
            >
              {t("forAgencies.hero.titlePrefix")}{" "}
              <span className="italic text-[#ffb3d4]">{t("forAgencies.hero.titleHighlight")}</span>
            </h1>
          </Reveal>
          <Reveal delay={160}>
            <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-white/85 sm:text-lg lg:mx-0">
              {t("forAgencies.hero.description")}
            </p>
          </Reveal>

          <Reveal delay={240} className="mt-8 flex flex-col justify-center gap-3 sm:flex-row lg:justify-start">
            <ButtonLink href="/signup" size="lg" trailingIcon={ArrowRight}>
              {trialCredits !== null && trialCredits > 0 ? (
                <span>
                  {t("forAgencies.hero.startFreeWithCreditsPrefix")}{" "}
                  <span className="tabular-nums">{formatNumber(trialCredits)}</span>{" "}
                  {t("forAgencies.hero.startFreeWithCreditsSuffix")}
                </span>
              ) : (
                t("forAgencies.hero.startFreeTrial")
              )}
            </ButtonLink>
            <ButtonLink href={tenant.href("/")} size="lg" variant="glass" icon={Sparkles}>
              {t("forAgencies.hero.tryLivePlanner")}
            </ButtonLink>
          </Reveal>

          <Reveal delay={280} className="mt-3 flex justify-center lg:justify-start">
            <Button
              size="lg"
              variant="glass"
              icon={CalendarClock}
              onClick={() => setDemoOpen(true)}
              className="pulse-ring"
            >
              {t("forAgencies.hero.requestDemo")}
            </Button>
          </Reveal>

          {demoOpen && <DemoRequestModal onClose={() => setDemoOpen(false)} />}

          <Reveal
            as="ul"
            delay={320}
            className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2.5 text-sm text-white/80 lg:justify-start"
          >
            {heroLines.map((line) => (
              <li key={line} className="inline-flex items-center gap-1.5">
                <CircleCheck className="h-4 w-4 text-[#7ee0b4]" aria-hidden />
                {line}
              </li>
            ))}
          </Reveal>
        </div>

        <Reveal delay={200}>
          <WidgetMock />
        </Reveal>
      </div>
    </section>
  );
}

// --- FAQ content ------------------------------------------------------------------------------

function faqItems(data: PublicPlans | undefined, t: (key: string) => string): FaqItem[] {
  const costs = data?.credit_costs;
  const trial = data?.trial_credits ?? null;
  const tabsFree = costs ? costs.flight_search === 0 && costs.hotel_search === 0 : false;

  return [
    {
      question: t("forAgencies.faq.q1"),
      answer: costs ? (
        <>
          {t("forAgencies.faq.a1Part1")
            .replace("{tripCost}", creditCost(t, costs.trip_search).toLowerCase())
            .replace("{planCost}", creditCost(t, costs.plan_download).toLowerCase())}{" "}
          {tabsFree
            ? t("forAgencies.faq.a1TabsFree")
            : t("forAgencies.faq.a1TabsPaid")
                .replace("{flightCost}", creditCost(t, costs.flight_search).toLowerCase())
                .replace("{hotelCost}", creditCost(t, costs.hotel_search).toLowerCase())}
          {t("forAgencies.faq.a1Suffix")}
        </>
      ) : (
        t("forAgencies.faq.a1Fallback")
      ),
    },
    {
      question: t("forAgencies.faq.q2"),
      answer: t("forAgencies.faq.a2"),
    },
    {
      question: t("forAgencies.faq.q3"),
      answer: t("forAgencies.faq.a3"),
    },
    {
      question: t("forAgencies.faq.q4"),
      answer: t("forAgencies.faq.a4"),
    },
    {
      question: t("forAgencies.faq.q5"),
      answer: t("forAgencies.faq.a5"),
    },
    {
      question: t("forAgencies.faq.q6"),
      answer: (
        <>
          <p>{t("forAgencies.faq.a6")}</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {LEAD_STATUSES.map((s) => (
              <LeadStatusBadge key={s} status={s} />
            ))}
          </div>
        </>
      ),
    },
    {
      question: t("forAgencies.faq.q7"),
      answer: t("forAgencies.faq.a7"),
    },
    {
      question: t("forAgencies.faq.q8"),
      answer: (
        <>
          {t("forAgencies.faq.a8Prefix")}{" "}
          {trial !== null && trial > 0 ? (
            <>
              <span className="font-semibold text-foreground tabular-nums">{formatNumber(trial)}</span>{" "}
              {t("forAgencies.faq.a8WithTrial")}
            </>
          ) : (
            t("forAgencies.faq.a8WithoutTrial")
          )}{" "}
          {t("forAgencies.faq.a8Suffix")}
        </>
      ),
    },
    {
      question: t("forAgencies.faq.q9"),
      answer: t("forAgencies.faq.a9"),
    },
  ];
}
