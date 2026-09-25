"use client";

import Link from "next/link";
import { ArrowRight, CircleCheck, LogIn, Sparkles } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { useTenant } from "@/components/portal/TenantProvider";
import { LeadStatusBadge, LEAD_STATUSES } from "@/components/dashboard/status";
import ButtonLink from "@/components/portal/marketing/ButtonLink";
import Faq, { type FaqItem } from "@/components/portal/marketing/Faq";
import {
  FeaturesSection,
  FinalCta,
  HowItWorksSection,
  InstallSection,
  PartnersSection,
  ProblemsSection,
  Section,
  SectionHeading,
} from "@/components/portal/marketing/LandingSections";
import PricingSection, { creditCost } from "@/components/portal/marketing/PricingSection";
import WidgetMock from "@/components/portal/marketing/WidgetMock";
import { useDocumentTitle } from "@/components/portal/marketing/hooks";
import { publicApi, type PublicPlans } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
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
  const plans = useApi(() => publicApi.plans(), []);
  const trialCredits = plans.data?.trial_credits ?? null;

  return (
    <>
      <Hero trialCredits={trialCredits} />
      <ProblemsSection />
      <HowItWorksSection trialCredits={trialCredits} />
      <FeaturesSection costs={plans.data?.credit_costs ?? null} />
      <InstallSection />
      <PartnersSection />

      <Section id="pricing" labelledBy="pricing-heading" className="bg-surface/50">
        <SectionHeading
          id="pricing-heading"
          eyebrow="Pricing"
          title="Simple plans that grow with your traffic"
          description="Subscribe monthly or yearly, or top up with one-time credit packs. Every plan uses the same credits."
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
              eyebrow="FAQ"
              title="Questions agencies ask"
              description="The essentials about credits, billing, branding and your data."
            />
            <div className="mt-8 hidden rounded-2xl border border-border bg-surface p-5 lg:block">
              <p className="text-sm font-semibold">Already with us?</p>
              <p className="mt-1 text-sm text-muted">Sign in to see your visitors, leads and credit balance.</p>
              <Link
                href="/login"
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline hover:underline-offset-4"
              >
                <LogIn className="h-4 w-4" aria-hidden />
                Agency sign in
              </Link>
            </div>
          </div>
          <Faq items={faqItems(plans.data)} />
        </div>
      </Section>

      <FinalCta trialCredits={trialCredits} />
    </>
  );
}

// --- hero ----------------------------------------------------------------------------------

function Hero({ trialCredits }: { trialCredits: number | null }) {
  const tenant = useTenant();
  return (
    <section aria-labelledby="hero-heading" className="relative isolate overflow-hidden px-4 pb-20 pt-12 sm:px-6 sm:pt-20 lg:pb-28">
      <div aria-hidden className="pointer-events-none absolute -top-48 left-1/2 -z-10 h-[560px] w-[min(1000px,140vw)] -translate-x-1/2 rounded-full bg-brand/10 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -right-24 top-56 -z-10 h-80 w-80 rounded-full bg-accent/15 blur-3xl" />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[640px] bg-[radial-gradient(circle_at_1px_1px,currentColor_1px,transparent_0)] bg-size-[26px_26px] text-foreground opacity-5"
      />

      <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10 xl:gap-16">
        <div className="text-center lg:text-left">
          <span className="inline-flex items-center gap-2 rounded-full border border-brand/20 bg-brand/5 px-3 py-1 text-xs font-semibold text-brand">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            The AI trip planner for travel agencies
          </span>
          <h1
            id="hero-heading"
            className="mt-5 text-4xl font-bold leading-[1.06] tracking-tight sm:text-5xl xl:text-6xl"
          >
            Turn website visitors into{" "}
            <span className="bg-linear-to-r from-brand to-accent bg-clip-text text-transparent">booked trips</span>
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-muted sm:text-lg lg:mx-0">
            Add an AI travel planner to your agency&apos;s website in minutes. Travellers plan flights, hotels and
            day-by-day itineraries in your brand — and you see every visitor, search, download and lead in your
            dashboard.
          </p>

          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row lg:justify-start">
            <ButtonLink href="/signup" size="lg" trailingIcon={ArrowRight}>
              {trialCredits !== null && trialCredits > 0 ? (
                <span>
                  Start free with <span className="tabular-nums">{formatNumber(trialCredits)}</span> credits
                </span>
              ) : (
                "Start your free trial"
              )}
            </ButtonLink>
            <ButtonLink href={tenant.href("/")} size="lg" variant="secondary" icon={Sparkles}>
              Try the live planner
            </ButtonLink>
          </div>

          <ul className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2.5 text-sm text-muted lg:justify-start">
            {["No card needed to sign up", "One line of code to install", "Your brand, your leads"].map((line) => (
              <li key={line} className="inline-flex items-center gap-1.5">
                <CircleCheck className="h-4 w-4 text-success" aria-hidden />
                {line}
              </li>
            ))}
          </ul>
        </div>

        <WidgetMock />
      </div>
    </section>
  );
}

// --- FAQ content ------------------------------------------------------------------------------

function faqItems(data: PublicPlans | undefined): FaqItem[] {
  const costs = data?.credit_costs;
  const trial = data?.trial_credits ?? null;
  const tabsFree = costs ? costs.flight_search === 0 && costs.hotel_search === 0 : false;

  return [
    {
      question: "What is a credit?",
      answer: costs ? (
        <>
          A credit is used each time a traveller runs an AI trip search ({creditCost(costs.trip_search).toLowerCase()})
          or downloads their plan as a PDF ({creditCost(costs.plan_download).toLowerCase()}).{" "}
          {tabsFree
            ? "Searches in the Flights and Hotels tabs are free"
            : `Flight searches cost ${creditCost(costs.flight_search).toLowerCase()} and hotel searches ${creditCost(costs.hotel_search).toLowerCase()}`}
          , and package enquiries never use credits.
        </>
      ) : (
        "A credit is used when a traveller runs an AI trip search or downloads their plan as a PDF. Package enquiries never use credits."
      ),
    },
    {
      question: "Do credits expire?",
      answer: "No — credits don't expire. Anything you don't use stays on your balance until you need it.",
    },
    {
      question: "How does payment work?",
      answer:
        "You choose a plan or credit pack in your dashboard and we send you an invoice. Credits are added to your balance as soon as payment is confirmed — and for monthly or annual plans, your plan period starts or is extended at the same time.",
    },
    {
      question: "Can I use my own brand?",
      answer:
        "Yes. Add your logo and brand colour in your dashboard settings, and the planner — including the Flights, Hotels and Packages tabs — shows your agency's name, logo and colours. You can also set the launcher button's colour and label right on the embed code.",
    },
    {
      question: "Where do leads go?",
      answer: (
        <>
          <p>
            Straight to the Leads page of your dashboard. Every plan download and package enquiry creates a lead with the
            traveller&apos;s contact details and the trip they were planning. Move each lead through your pipeline, add
            notes, and export everything to CSV.
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {LEAD_STATUSES.map((s) => (
              <LeadStatusBadge key={s} status={s} />
            ))}
          </div>
        </>
      ),
    },
    {
      question: "Is my data separate from other agencies?",
      answer:
        "Yes — each agency only ever sees its own visitors and leads. Your team's logins give access to your agency's dashboard and nothing else.",
    },
    {
      question: "How does approval work?",
      answer: (
        <>
          Our team reviews every new agency. While you wait, you can sign in and explore your dashboard. Once
          you&apos;re approved,{" "}
          {trial !== null && trial > 0 ? (
            <>
              <span className="font-semibold text-foreground tabular-nums">{formatNumber(trial)}</span> free trial
              credits are added to your balance
            </>
          ) : (
            "your trial credits are added to your balance"
          )}{" "}
          and your planner goes live on your website.
        </>
      ),
    },
    {
      question: "Do travellers need to create an account?",
      answer:
        "No. Travellers start planning straight away. They're only asked for their name, email and phone when they download their plan as a PDF — which is exactly when they become your lead.",
    },
  ];
}
