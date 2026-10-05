"use client";

import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowDown,
  ArrowRight,
  Bot,
  CalendarClock,
  ChartLine,
  CircleCheck,
  Clock,
  CodeXml,
  Coins,
  DoorOpen,
  EyeOff,
  FileDown,
  FileSignature,
  Inbox,
  Link2,
  Megaphone,
  MessageCircle,
  Package,
  Palette,
  PhoneOff,
  Plane,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  Target,
  UserPlus,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import type { PublicPlans } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { Button } from "@/components/ui";
import ButtonLink from "./ButtonLink";
import DemoRequestModal from "./DemoRequestModal";
import EmbedSnippet, { EMBED_OPTIONS } from "./EmbedSnippet";
import { useOrigin } from "./hooks";
import Reveal from "./Reveal";
import WhatsAppMock from "./WhatsAppMock";

// --- shared -----------------------------------------------------------------------

export function Section({
  id,
  children,
  className,
  labelledBy,
}: {
  id: string;
  children: ReactNode;
  className?: string;
  labelledBy?: string;
}) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={clsx("scroll-mt-28 px-4 py-20 sm:px-6 sm:py-24", className)}>
      <div className="mx-auto max-w-6xl">{children}</div>
    </section>
  );
}

export function SectionHeading({
  id,
  eyebrow,
  title,
  description,
  align = "center",
}: {
  id: string;
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  align?: "center" | "left";
}) {
  return (
    <Reveal className={clsx("max-w-2xl", align === "center" ? "mx-auto text-center" : "")}>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand">{eyebrow}</p>
      <h2 id={id} className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
        {title}
      </h2>
      {description && <p className="mt-4 text-base leading-relaxed text-muted">{description}</p>}
    </Reveal>
  );
}

export function IconTile({ icon: Icon, tone = "brand", className }: { icon: LucideIcon; tone?: "brand" | "danger" | "success" | "accent"; className?: string }) {
  return (
    <span
      className={clsx(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
        tone === "brand" && "bg-brand/10 text-brand",
        tone === "danger" && "bg-danger/10 text-danger",
        tone === "success" && "bg-success/12 text-success",
        tone === "accent" && "bg-accent/15 text-accent",
        className
      )}
    >
      <Icon className="h-5 w-5" aria-hidden />
    </span>
  );
}

// --- problems ------------------------------------------------------------------------

/** Interactive pain-point explorer: a rail of clickable problems that
 * auto-advances (paused on hover/focus, and skipped entirely for
 * prefers-reduced-motion) so an agency lands here and immediately sees
 * problem → solution pairs cycle past, but can click any one of the six
 * to stop and read it. Replaces a previous static stacked list — same
 * content, far more attention-grabbing for a page whose whole job is to
 * make an agency recognize its own pain points at a glance. */
const PROBLEMS_INTERVAL_MS = 4000;

export function ProblemsSection() {
  const { t } = useLanguage();
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  const PROBLEMS: {
    problemIcon: LucideIcon;
    problem: string;
    problemBody: string;
    solutionIcon: LucideIcon;
    solution: string;
    solutionBody: string;
  }[] = [
    {
      problemIcon: DoorOpen,
      problem: t("forAgencies.problems.item1Problem"),
      problemBody: t("forAgencies.problems.item1ProblemBody"),
      solutionIcon: Bot,
      solution: t("forAgencies.problems.item1Solution"),
      solutionBody: t("forAgencies.problems.item1SolutionBody"),
    },
    {
      problemIcon: Clock,
      problem: t("forAgencies.problems.item2Problem"),
      problemBody: t("forAgencies.problems.item2ProblemBody"),
      solutionIcon: FileDown,
      solution: t("forAgencies.problems.item2Solution"),
      solutionBody: t("forAgencies.problems.item2SolutionBody"),
    },
    {
      problemIcon: EyeOff,
      problem: t("forAgencies.problems.item3Problem"),
      problemBody: t("forAgencies.problems.item3ProblemBody"),
      solutionIcon: ChartLine,
      solution: t("forAgencies.problems.item3Solution"),
      solutionBody: t("forAgencies.problems.item3SolutionBody"),
    },
    {
      problemIcon: Megaphone,
      problem: t("forAgencies.problems.item4Problem"),
      problemBody: t("forAgencies.problems.item4ProblemBody"),
      solutionIcon: Package,
      solution: t("forAgencies.problems.item4Solution"),
      solutionBody: t("forAgencies.problems.item4SolutionBody"),
    },
    {
      problemIcon: PhoneOff,
      problem: t("forAgencies.problems.item5Problem"),
      problemBody: t("forAgencies.problems.item5ProblemBody"),
      solutionIcon: SquareKanban,
      solution: t("forAgencies.problems.item5Solution"),
      solutionBody: t("forAgencies.problems.item5SolutionBody"),
    },
    {
      problemIcon: MessageCircle,
      problem: t("forAgencies.problems.item6Problem"),
      problemBody: t("forAgencies.problems.item6ProblemBody"),
      solutionIcon: Bot,
      solution: t("forAgencies.problems.item6Solution"),
      solutionBody: t("forAgencies.problems.item6SolutionBody"),
    },
  ];

  useEffect(() => {
    if (paused || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setActive((i) => (i + 1) % PROBLEMS.length), PROBLEMS_INTERVAL_MS);
    return () => clearInterval(id);
  }, [paused, PROBLEMS.length]);

  const current = PROBLEMS[active];

  return (
    <Section id="problems" labelledBy="problems-heading" className="relative overflow-hidden bg-surface/50">
      <div
        aria-hidden
        className="animate-blob pointer-events-none absolute -left-32 top-1/3 -z-10 h-96 w-96 rounded-full bg-danger/10 blur-3xl"
      />
      <div
        aria-hidden
        className="animate-blob pointer-events-none absolute -right-32 bottom-0 -z-10 h-96 w-96 rounded-full bg-success/10 blur-3xl"
        style={{ animationDelay: "-8s" }}
      />

      <SectionHeading
        id="problems-heading"
        eyebrow={t("forAgencies.problems.eyebrow")}
        title={t("forAgencies.problems.title")}
        description={t("forAgencies.problems.description")}
      />

      <div
        className="mt-14 grid items-start gap-3 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-6"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        {/* Tab rail */}
        <ol className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {PROBLEMS.map((p, i) => {
            const isActive = i === active;
            return (
              <Reveal as="li" key={p.problem} delay={i * 60} className="shrink-0 lg:shrink">
                <button
                  onClick={() => setActive(i)}
                  aria-pressed={isActive}
                  className={clsx(
                    "group relative w-full overflow-hidden rounded-2xl border px-4 py-3 text-left transition-all duration-300",
                    isActive
                      ? "scale-[1.02] border-brand/40 bg-linear-to-r from-danger/8 via-surface to-success/8 shadow-md"
                      : "border-border bg-surface hover:-translate-y-0.5 hover:border-brand/25 hover:shadow-sm"
                  )}
                >
                  <span className="flex items-center gap-3">
                    <IconTile
                      icon={p.problemIcon}
                      tone={isActive ? "brand" : "danger"}
                      className={clsx("shrink-0 transition-transform duration-300", isActive && "pulse-ring scale-110")}
                    />
                    <span className="min-w-0">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted">
                        {String(i + 1).padStart(2, "0")}
                      </span>
                      <span className="block max-w-55 truncate text-sm font-semibold lg:whitespace-normal">
                        {p.problem}
                      </span>
                    </span>
                  </span>
                  {/* Story-style progress fill — only the active tab has one,
                      recreated (via `key`) each time it becomes active so
                      the fill always restarts from empty. Paused with the
                      autoplay itself on hover/focus. */}
                  {isActive && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-border/60">
                      <span
                        key={`${active}-${paused}`}
                        className="progress-fill block h-full bg-linear-to-r from-brand to-accent"
                        style={{
                          animationDuration: `${PROBLEMS_INTERVAL_MS}ms`,
                          animationPlayState: paused ? "paused" : "running",
                        }}
                      />
                    </span>
                  )}
                </button>
              </Reveal>
            );
          })}
        </ol>

        {/* Detail panel — key on `active` so each swap replays the slide-in. */}
        <div
          key={active}
          className="slide-in-x grid overflow-hidden rounded-2xl border border-border bg-surface shadow-sm sm:grid-cols-2"
        >
          <div className="flex gap-4 bg-danger/4 p-6 sm:p-7">
            <IconTile icon={current.problemIcon} tone="danger" className="pulse-ring" />
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">{t("forAgencies.problems.problemLabel")}</p>
              <h3 className="mt-1 text-base font-semibold">{current.problem}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{current.problemBody}</p>
            </div>
          </div>
          <div className="relative flex gap-4 border-t border-border bg-success/5 p-6 sm:border-l sm:border-t-0 sm:p-7">
            <span
              aria-hidden
              className="absolute left-1/2 top-0 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 animate-bounce items-center justify-center rounded-full border border-border bg-surface text-brand shadow-sm sm:left-0 sm:top-1/2 sm:animate-none sm:motion-safe:animate-pulse"
            >
              <ArrowDown className="h-4 w-4 sm:hidden" />
              <ArrowRight className="hidden h-4 w-4 sm:block" />
            </span>
            <IconTile icon={current.solutionIcon} tone="success" />
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-success">{t("forAgencies.problems.solutionLabel")}</p>
              <h3 className="mt-1 text-base font-semibold">{current.solution}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{current.solutionBody}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Progress dots — also directly clickable, mirroring the tab rail. */}
      <div className="mt-5 flex justify-center gap-1.5 lg:hidden">
        {PROBLEMS.map((p, i) => (
          <button
            key={p.problem}
            onClick={() => setActive(i)}
            aria-label={t("forAgencies.problems.showProblemAria")
              .replace("{num}", String(i + 1))
              .replace("{problem}", p.problem)}
            className={clsx(
              "h-1.5 rounded-full transition-all",
              i === active ? "w-6 bg-brand" : "w-1.5 bg-border"
            )}
          />
        ))}
      </div>
    </Section>
  );
}

// --- how it works -------------------------------------------------------------------

export function HowItWorksSection({ trialCredits }: { trialCredits: number | null }) {
  const { t } = useLanguage();
  const steps: { icon: LucideIcon; title: string; body: ReactNode }[] = [
    {
      icon: UserPlus,
      title: t("forAgencies.howItWorks.step1Title"),
      body: (
        <>
          {t("forAgencies.howItWorks.step1BodyPrefix")}{" "}
          {trialCredits !== null ? (
            <span className="font-semibold text-foreground tabular-nums">
              {formatNumber(trialCredits)} {t("forAgencies.howItWorks.freeTrialCredits")}
            </span>
          ) : (
            t("forAgencies.howItWorks.freeTrialCredits")
          )}{" "}
          {t("forAgencies.howItWorks.step1BodySuffix")}
        </>
      ),
    },
    {
      icon: CodeXml,
      title: t("forAgencies.howItWorks.step2Title"),
      body: t("forAgencies.howItWorks.step2Body").replace("{button}", t("nav.planWithAi")),
    },
    {
      icon: Inbox,
      title: t("forAgencies.howItWorks.step3Title"),
      body: t("forAgencies.howItWorks.step3Body"),
    },
  ];

  return (
    <Section id="how-it-works" labelledBy="how-heading">
      <SectionHeading
        id="how-heading"
        eyebrow={t("forAgencies.howItWorks.eyebrow")}
        title={t("forAgencies.howItWorks.title")}
        description={t("forAgencies.howItWorks.description")}
      />
      <ol className="relative mt-14 grid gap-6 md:grid-cols-3">
        {/* Dashed line joining the three step badges on wide screens. */}
        <span
          aria-hidden
          className="absolute left-[16.66%] right-[16.66%] top-7 hidden border-t-2 border-dashed border-brand/25 md:block"
        />
        {steps.map((step, i) => (
          <Reveal as="li" key={step.title} delay={i * 120} className="relative flex flex-col items-center text-center">
            <span className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-brand text-brand-foreground shadow-lg shadow-brand/25">
              <step.icon className="h-6 w-6" aria-hidden />
              <span className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border-2 border-background bg-foreground text-[11px] font-bold text-background">
                {i + 1}
              </span>
            </span>
            <h3 className="mt-5 text-lg font-semibold">{step.title}</h3>
            <p className="mt-2 max-w-xs text-sm leading-relaxed text-muted">{step.body}</p>
          </Reveal>
        ))}
      </ol>
    </Section>
  );
}

// --- features ---------------------------------------------------------------------------

export function FeaturesSection({ costs }: { costs: PublicPlans["credit_costs"] | null }) {
  const { t } = useLanguage();
  const credits = (n: number) =>
    n === 0
      ? t("forAgencies.features.free")
      : `${formatNumber(n)} ${n === 1 ? t("forAgencies.features.creditSingular") : t("forAgencies.features.creditPlural")}`;
  const freeTabs = costs && costs.flight_search === 0 && costs.hotel_search === 0;

  const features: { icon: LucideIcon; title: string; body: string }[] = [
    {
      icon: Sparkles,
      title: t("forAgencies.features.item1Title"),
      body: t("forAgencies.features.item1Body"),
    },
    {
      icon: Plane,
      title: t("forAgencies.features.item2Title"),
      body: t("forAgencies.features.item2Body"),
    },
    {
      icon: Package,
      title: t("forAgencies.features.item3Title"),
      body: t("forAgencies.features.item3Body"),
    },
    {
      icon: FileDown,
      title: t("forAgencies.features.item4Title"),
      body: t("forAgencies.features.item4Body"),
    },
    {
      icon: MessageCircle,
      title: t("forAgencies.features.item5Title"),
      body: t("forAgencies.features.item5Body"),
    },
    {
      icon: Target,
      title: t("forAgencies.features.item6Title"),
      body: t("forAgencies.features.item6Body"),
    },
    {
      icon: FileSignature,
      title: t("forAgencies.features.item7Title"),
      body: t("forAgencies.features.item7Body"),
    },
    {
      icon: ChartLine,
      title: t("forAgencies.features.item8Title"),
      body: t("forAgencies.features.item8Body"),
    },
    {
      icon: Users,
      title: t("forAgencies.features.item9Title"),
      body: t("forAgencies.features.item9Body"),
    },
    {
      icon: UsersRound,
      title: t("forAgencies.features.item10Title"),
      body: t("forAgencies.features.item10Body"),
    },
    {
      icon: Palette,
      title: t("forAgencies.features.item11Title"),
      body: t("forAgencies.features.item11Body"),
    },
    {
      icon: Coins,
      title: t("forAgencies.features.item12Title"),
      body: costs
        ? t("forAgencies.features.creditsBodyWithCosts")
            .replace("{tripCost}", credits(costs.trip_search))
            .replace("{planCost}", credits(costs.plan_download))
            .replace(
              "{tail}",
              freeTabs ? t("forAgencies.features.creditsBodyFreeTail") : t("forAgencies.features.creditsBodyPaidTail")
            )
        : t("forAgencies.features.creditsBodyFallback"),
    },
  ];

  return (
    <Section id="features" labelledBy="features-heading" className="bg-surface/50">
      <SectionHeading
        id="features-heading"
        eyebrow={t("forAgencies.features.eyebrow")}
        title={t("forAgencies.features.title")}
        description={t("forAgencies.features.description")}
      />
      <ul className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((f, i) => (
          <Reveal
            as="li"
            key={f.title}
            delay={(i % 3) * 90}
            className="group rounded-2xl border border-border bg-surface p-6 shadow-sm transition hover:-translate-y-0.5 hover:border-brand/30 hover:shadow-md"
          >
            <IconTile icon={f.icon} className="transition group-hover:bg-brand group-hover:text-brand-foreground" />
            <h3 className="mt-4 text-base font-semibold">{f.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">{f.body}</p>
          </Reveal>
        ))}
      </ul>
    </Section>
  );
}

// --- WhatsApp automation ---------------------------------------------------------------------

export function WhatsAppAutomationSection() {
  const { t } = useLanguage();
  const points = [
    {
      icon: Bot,
      title: t("forAgencies.whatsapp.point1Title"),
      body: t("forAgencies.whatsapp.point1Body"),
    },
    {
      icon: Target,
      title: t("forAgencies.whatsapp.point2Title"),
      body: t("forAgencies.whatsapp.point2Body"),
    },
    {
      icon: FileSignature,
      title: t("forAgencies.whatsapp.point3Title"),
      body: t("forAgencies.whatsapp.point3Body"),
    },
    {
      icon: UsersRound,
      title: t("forAgencies.whatsapp.point4Title"),
      body: t("forAgencies.whatsapp.point4Body"),
    },
  ];
  return (
    <Section id="whatsapp" labelledBy="whatsapp-heading" className="bg-surface/50">
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] lg:gap-16">
        <div>
          <SectionHeading
            id="whatsapp-heading"
            align="left"
            eyebrow={t("forAgencies.whatsapp.eyebrow")}
            title={t("forAgencies.whatsapp.title")}
            description={t("forAgencies.whatsapp.description")}
          />
          <ul className="mt-8 space-y-5">
            {points.map((p, i) => (
              <Reveal as="li" key={p.title} delay={i * 90} className="flex gap-3.5">
                <IconTile icon={p.icon} tone="success" className="mt-0.5" />
                <div>
                  <h3 className="text-sm font-semibold">{p.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{p.body}</p>
                </div>
              </Reveal>
            ))}
          </ul>
        </div>
        <Reveal delay={150}>
          <WhatsAppMock />
        </Reveal>
      </div>
    </Section>
  );
}

// --- install -------------------------------------------------------------------------------

export function InstallSection() {
  const origin = useOrigin();
  const { t } = useLanguage();
  const lines = [
    t("forAgencies.install.line1"),
    t("forAgencies.install.line2"),
    t("forAgencies.install.line3"),
  ];
  return (
    <Section id="install" labelledBy="install-heading">
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div>
          <SectionHeading
            id="install-heading"
            align="left"
            eyebrow={t("forAgencies.install.eyebrow")}
            title={t("forAgencies.install.title")}
            description={t("forAgencies.install.description").replace("{button}", t("nav.planWithAi"))}
          />
          <ul className="mt-8 space-y-3.5 text-sm">
            {lines.map((line, i) => (
              <Reveal as="li" key={line} delay={i * 80} className="flex items-start gap-2.5">
                <CircleCheck className="mt-0.5 h-4.5 w-4.5 shrink-0 text-success" aria-hidden />
                <span>{line}</span>
              </Reveal>
            ))}
            <li className="flex items-start gap-2.5">
              <Link2 className="mt-0.5 h-4.5 w-4.5 shrink-0 text-brand" aria-hidden />
              <span>
                {t("forAgencies.install.linkPrefix")}{" "}
                <code className="rounded-md bg-foreground/5 px-1.5 py-0.5 font-mono text-xs wrap-anywhere">
                  {origin}/?agency=pk_your_key
                </code>{" "}
                {t("forAgencies.install.linkSuffix")}
              </span>
            </li>
          </ul>
        </div>

        <Reveal delay={150}>
          <EmbedSnippet />
          <div className="mt-5 rounded-2xl border border-border bg-surface p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">{t("forAgencies.install.optionalAttributes")}</p>
            <dl className="mt-3 space-y-3">
              {EMBED_OPTIONS.map((o) => (
                <div key={o.name} className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
                  <dt className="shrink-0 sm:w-36">
                    <code className="font-mono text-xs font-semibold text-accent">{o.name}</code>
                  </dt>
                  <dd className="text-sm text-muted">
                    {o.description}{" "}
                    <span className="whitespace-nowrap text-xs">
                      {t("forAgencies.install.eg")} <code className="font-mono text-foreground/80">&quot;{o.value}&quot;</code>
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </Reveal>
      </div>
    </Section>
  );
}

// --- partners --------------------------------------------------------------------------------

export function PartnersSection() {
  const { t } = useLanguage();
  /** Placeholder logo slots — swap PLACEHOLDER_PARTNERS for real partner/client
   * names (and real logo images) before this goes live. */
  const PLACEHOLDER_PARTNERS = [
    t("forAgencies.partners.partnerOne"),
    t("forAgencies.partners.partnerTwo"),
    t("forAgencies.partners.partnerThree"),
    t("forAgencies.partners.partnerFour"),
    t("forAgencies.partners.partnerFive"),
    t("forAgencies.partners.partnerSix"),
  ];
  return (
    <Section id="partners" labelledBy="partners-heading">
      <SectionHeading
        id="partners-heading"
        eyebrow={t("forAgencies.partners.eyebrow")}
        title={t("forAgencies.partners.title")}
        description={t("forAgencies.partners.description")}
      />
      <Reveal className="mt-12 overflow-hidden mask-[linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]">
        <ul className="marquee-track flex w-max gap-4">
          {[...PLACEHOLDER_PARTNERS, ...PLACEHOLDER_PARTNERS].map((name, i) => (
            <li
              key={`${name}-${i}`}
              aria-hidden={i >= PLACEHOLDER_PARTNERS.length || undefined}
              className="flex h-20 w-44 shrink-0 items-center justify-center rounded-2xl border border-dashed border-border bg-surface/50 px-3 text-center text-xs font-medium text-muted"
            >
              {name}
            </li>
          ))}
        </ul>
      </Reveal>
    </Section>
  );
}

// --- final CTA ------------------------------------------------------------------------------

export function FinalCta({ trialCredits }: { trialCredits: number | null }) {
  const { t } = useLanguage();
  const [demoOpen, setDemoOpen] = useState(false);
  return (
    <section aria-labelledby="final-cta-heading" className="px-4 pb-24 pt-4 sm:px-6">
      <div className="relative isolate mx-auto max-w-6xl overflow-hidden rounded-3xl bg-linear-to-br from-brand via-brand to-brand-hover px-6 py-14 text-center text-brand-foreground shadow-2xl shadow-brand/20 sm:px-12 sm:py-16">
        <div aria-hidden className="pointer-events-none absolute -right-20 -top-24 -z-10 h-72 w-72 rounded-full bg-accent/40 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-28 -left-16 -z-10 h-72 w-72 rounded-full bg-brand-foreground/10 blur-3xl" />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(circle_at_1px_1px,currentColor_1px,transparent_0)] bg-size-[22px_22px] opacity-10"
        />
        <ShieldCheck className="mx-auto h-9 w-9 opacity-90" aria-hidden />
        <h2 id="final-cta-heading" className="mx-auto mt-4 max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">
          {t("forAgencies.finalCta.title")}
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed opacity-90">
          {t("forAgencies.finalCta.intro")}{" "}
          {trialCredits !== null && trialCredits > 0
            ? t("forAgencies.finalCta.withCredits").replace("{credits}", formatNumber(trialCredits))
            : t("forAgencies.finalCta.withoutCredits")}
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <ButtonLink href="/signup" size="lg" variant="inverse" trailingIcon={ArrowRight} className="w-full sm:w-auto">
            {t("forAgencies.finalCta.createAccount")}
          </ButtonLink>
          <ButtonLink href="/login" size="lg" variant="outline-inverse" className="w-full sm:w-auto">
            {t("forAgencies.finalCta.haveAccount")}
          </ButtonLink>
        </div>
        <Button
          variant="ghost"
          icon={CalendarClock}
          onClick={() => setDemoOpen(true)}
          className="mx-auto mt-5 text-brand-foreground/85 hover:bg-brand-foreground/10 hover:text-brand-foreground"
        >
          {t("forAgencies.finalCta.requestDemo")}
        </Button>
      </div>
      {demoOpen && <DemoRequestModal onClose={() => setDemoOpen(false)} />}
    </section>
  );
}

