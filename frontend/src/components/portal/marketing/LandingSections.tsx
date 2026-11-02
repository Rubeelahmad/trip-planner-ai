"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowDown,
  ArrowRight,
  Bot,
  Briefcase,
  CalendarClock,
  ChartLine,
  CircleCheck,
  Clock,
  CodeXml,
  Coins,
  CreditCard,
  Database,
  DoorOpen,
  EyeOff,
  FileDown,
  FileSignature,
  Inbox,
  KeyRound,
  Languages,
  Link2,
  Lock,
  Map as MapIcon,
  Megaphone,
  MessageCircle,
  Network,
  Package,
  Palette,
  PhoneOff,
  Plane,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  Target,
  UserPlus,
  UserRound,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import type { PublicPlans } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { Button, Modal } from "@/components/ui";
import HeroScene from "@/components/portal/HeroScene";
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
    <section id={id} aria-labelledby={labelledBy} className={clsx("scroll-mt-28 px-4 py-12 sm:px-6 sm:py-24", className)}>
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
  onDark = false,
}: {
  id: string;
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  align?: "center" | "left";
  /** Light text and a glass eyebrow, for use on a dark section. */
  onDark?: boolean;
}) {
  return (
    <Reveal className={clsx("max-w-2xl", align === "center" ? "mx-auto text-center" : "")}>
      <p
        className={clsx(
          "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em]",
          onDark ? "border-white/25 bg-white/10 text-[#ffd9a0] backdrop-blur" : "border-brand/20 bg-brand/5 text-brand"
        )}
      >
        <span aria-hidden className={clsx("h-1.5 w-1.5 rounded-full", onDark ? "bg-[#ffd9a0]" : "bg-brand")} />
        {eyebrow}
      </p>
      <h2 id={id} className="font-display mt-4 text-4xl font-normal leading-[1.08] tracking-tight sm:text-5xl">
        {title}
      </h2>
      {description && (
        <p className={clsx("mt-4 text-base leading-relaxed sm:text-lg", onDark ? "text-white/78" : "text-muted")}>{description}</p>
      )}
    </Reveal>
  );
}

export function IconTile({ icon: Icon, tone = "brand", className }: { icon: LucideIcon; tone?: "brand" | "danger" | "success" | "accent"; className?: string }) {
  return (
    <span
      className={clsx(
        "flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ring-1 ring-inset ring-foreground/5",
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
        className="mt-14 grid items-stretch gap-3 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-6"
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

        {/* Detail panel — key on `active` so each swap replays the slide-in.
            Stretches to the rail's height: problem on top, the fix below. */}
        <div
          key={active}
          className="slide-in-x relative flex flex-col overflow-hidden rounded-3xl border border-border bg-surface shadow-lg shadow-brand/5"
        >
          <span
            aria-hidden
            className="font-display pointer-events-none absolute -right-3 -top-8 select-none text-[10rem] leading-none text-foreground/5"
          >
            {String(active + 1).padStart(2, "0")}
          </span>
          <div className="relative flex flex-1 gap-4 bg-danger/6 p-6 sm:p-8">
            <IconTile icon={current.problemIcon} tone="danger" className="pulse-ring" />
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-danger">{t("forAgencies.problems.problemLabel")}</p>
              <h3 className="font-display mt-2 text-2xl leading-snug">{current.problem}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted sm:text-base">{current.problemBody}</p>
            </div>
          </div>
          <div aria-hidden className="relative z-10 -my-5 flex justify-center">
            <span className="flex h-10 w-10 animate-bounce items-center justify-center rounded-full border border-border bg-surface text-brand shadow-md">
              <ArrowDown className="h-4 w-4" />
            </span>
          </div>
          <div className="relative flex flex-1 gap-4 bg-success/8 p-6 pt-8 sm:p-8 sm:pt-10">
            <IconTile icon={current.solutionIcon} tone="success" />
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-success">{t("forAgencies.problems.solutionLabel")}</p>
              <h3 className="font-display mt-2 text-2xl leading-snug">{current.solution}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted sm:text-base">{current.solutionBody}</p>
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

const FEATURE_ICONS: LucideIcon[] = [
  Sparkles, Plane, Package, FileDown, MessageCircle, Target, FileSignature, ChartLine, Users, UsersRound, Palette, Coins,
];

interface FeatureItem {
  icon: LucideIcon;
  title: string;
  body: string;
  more: string;
  use: string;
}

function FeatureCard({ feature, hint, onOpen, hidden }: { feature: FeatureItem; hint: string; onOpen: () => void; hidden?: boolean }) {
  return (
    <li aria-hidden={hidden || undefined} className="shrink-0">
      <button
        type="button"
        tabIndex={hidden ? -1 : 0}
        onClick={onOpen}
        className="group relative flex h-full w-80 flex-col rounded-3xl border border-border bg-surface p-6 text-start shadow-sm transition duration-300 hover:-translate-y-1 hover:border-brand/40 hover:shadow-xl hover:shadow-brand/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
      >
        <IconTile icon={feature.icon} className="transition group-hover:bg-brand group-hover:text-brand-foreground" />
        <h3 className="font-display mt-5 text-xl leading-snug">{feature.title}</h3>
        <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted">{feature.body}</p>
        <span className="mt-5 inline-flex items-center gap-1.5 text-xs font-semibold text-brand">
          {hint}
          <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5 rtl:rotate-180" aria-hidden />
        </span>
      </button>
    </li>
  );
}

/** A self-scrolling row the visitor can also drag (mouse), swipe (touch) or
 * scroll (trackpad/wheel). Content is repeated four times and the scroll
 * position is kept inside the second copy, so the loop never shows a seam.
 * Pauses while hovered, focused, touched, dragged or while `paused` is set;
 * with reduced motion it simply doesn't auto-scroll. */
function DragMarquee({
  children, speed = 60, reverse = false, paused = false,
}: {
  children: ReactNode;
  speed?: number;
  reverse?: boolean;
  paused?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const hold = useRef(false);
  const pausedRef = useRef(paused);
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const unit = () => el.scrollWidth / 4;
    let pos = unit();
    el.scrollLeft = pos;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(now - last, 64) / 1000;
      last = now;
      const u = unit();
      if (u > 0) {
        // The visitor moved it (drag, wheel, touch): continue from there.
        if (Math.abs(el.scrollLeft - pos) > 1.5) pos = el.scrollLeft;
        if (!reduced && !hold.current && !drag.current && !pausedRef.current) {
          pos += (reverse ? -1 : 1) * speed * dt;
        }
        if (pos >= u * 2) pos -= u;
        else if (pos < u) pos += u;
        el.scrollLeft = pos;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [speed, reverse]);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType !== "mouse" || e.button !== 0 || !ref.current) return;
    const el = ref.current;
    drag.current = { x: e.clientX, left: el.scrollLeft, moved: false };
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = ev.clientX - d.x;
      if (Math.abs(dx) > 5) d.moved = true;
      el.scrollLeft = d.left - dx;
    };
    const up = () => {
      suppressClick.current = !!drag.current?.moved;
      drag.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  return (
    <div
      ref={ref}
      dir="ltr"
      onPointerDown={onPointerDown}
      onClickCapture={(e) => {
        if (suppressClick.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onMouseEnter={() => (hold.current = true)}
      onMouseLeave={() => (hold.current = false)}
      onFocus={() => (hold.current = true)}
      onBlur={() => (hold.current = false)}
      onTouchStart={() => (hold.current = true)}
      onTouchEnd={() => setTimeout(() => (hold.current = false), 1800)}
      className="no-scrollbar cursor-grab select-none overflow-x-auto mask-[linear-gradient(to_right,transparent,black_6%,black_94%,transparent)] active:cursor-grabbing"
    >
      {children}
    </div>
  );
}

function FeatureRow({
  items, reverse, speed, paused, onOpen, hint, dir,
}: {
  items: FeatureItem[];
  reverse?: boolean;
  speed: number;
  paused: boolean;
  onOpen: (f: FeatureItem) => void;
  hint: string;
  dir: "ltr" | "rtl";
}) {
  const copies = [0, 1, 2, 3];
  return (
    <DragMarquee speed={speed} reverse={reverse} paused={paused}>
      <ul className="flex w-max gap-5 py-3" dir={dir}>
        {copies.flatMap((c) =>
          items.map((f) => (
            <FeatureCard key={`${c}-${f.title}`} feature={f} hint={hint} hidden={c !== 1} onOpen={() => onOpen(f)} />
          ))
        )}
      </ul>
    </DragMarquee>
  );
}

export function FeaturesSection({ costs }: { costs: PublicPlans["credit_costs"] | null }) {
  const { t, dir } = useLanguage();
  const [open, setOpen] = useState<FeatureItem | null>(null);
  const credits = (n: number) =>
    n === 0
      ? t("forAgencies.features.free")
      : `${formatNumber(n)} ${n === 1 ? t("forAgencies.features.creditSingular") : t("forAgencies.features.creditPlural")}`;
  const freeTabs = costs && costs.flight_search === 0 && costs.hotel_search === 0;

  const features: FeatureItem[] = FEATURE_ICONS.map((icon, i) => {
    const n = i + 1;
    const body =
      n === 12
        ? costs
          ? t("forAgencies.features.creditsBodyWithCosts")
              .replace("{tripCost}", credits(costs.trip_search))
              .replace("{planCost}", credits(costs.plan_download))
              .replace(
                "{tail}",
                freeTabs ? t("forAgencies.features.creditsBodyFreeTail") : t("forAgencies.features.creditsBodyPaidTail")
              )
          : t("forAgencies.features.creditsBodyFallback")
        : t(`forAgencies.features.item${n}Body`);
    return {
      icon,
      title: t(`forAgencies.features.item${n}Title`),
      body,
      more: t(`forAgencies.featureDetails.item${n}More`),
      use: t(`forAgencies.featureDetails.item${n}Use`),
    };
  });
  const rowA = features.slice(0, 6);
  const rowB = features.slice(6);
  const hint = t("forAgencies.features.learnMore");

  return (
    <Section id="features" labelledBy="features-heading" className="overflow-hidden bg-surface/50">
      <SectionHeading
        id="features-heading"
        eyebrow={t("forAgencies.features.eyebrow")}
        title={t("forAgencies.features.title")}
        description={t("forAgencies.features.description")}
      />
      <p className="mt-5 text-center text-xs font-medium text-muted">{t("forAgencies.featureDetails.hint")}</p>
      <div className="-mx-4 mt-8 space-y-1 sm:-mx-6">
        <FeatureRow items={rowA} speed={60} paused={open !== null} onOpen={setOpen} hint={hint} dir={dir} />
        <FeatureRow items={rowB} speed={68} reverse paused={open !== null} onOpen={setOpen} hint={hint} dir={dir} />
      </div>

      <Modal
        open={open !== null}
        onClose={() => setOpen(null)}
        title={open?.title ?? ""}
        size="md"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <Button variant="ghost" onClick={() => setOpen(null)}>
              {t("forAgencies.featureDetails.close")}
            </Button>
            <ButtonLink href="/signup" trailingIcon={ArrowRight}>
              {t("forAgencies.featureDetails.cta")}
            </ButtonLink>
          </div>
        }
      >
        {open && (
          <div className="space-y-5">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand/10 text-brand">
              <open.icon className="h-7 w-7" aria-hidden />
            </span>
            <p className="text-sm leading-relaxed text-foreground/85">{open.body}</p>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-brand">{t("forAgencies.featureDetails.whatItDoes")}</p>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{open.more}</p>
            </div>
            <div className="rounded-2xl border border-brand/20 bg-brand/5 p-4">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-brand">{t("forAgencies.featureDetails.bestFor")}</p>
              <p className="mt-1 text-sm font-medium">{open.use}</p>
            </div>
          </div>
        )}
      </Modal>
    </Section>
  );
}

// --- use cases -----------------------------------------------------------------------------

const USE_CASE_ICONS: LucideIcon[] = [Plane, MapIcon, Briefcase, MessageCircle, Network, UserRound];

export function UseCasesSection() {
  const { t } = useLanguage();
  return (
    <Section id="use-cases" labelledBy="use-cases-heading">
      <SectionHeading
        id="use-cases-heading"
        eyebrow={t("forAgencies.useCases.eyebrow")}
        title={t("forAgencies.useCases.title")}
        description={t("forAgencies.useCases.description")}
      />
      <ul className="mt-14 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {USE_CASE_ICONS.map((Icon, i) => {
          const n = i + 1;
          return (
            <Reveal
              as="li"
              key={n}
              delay={(i % 3) * 90}
              className="group relative overflow-hidden rounded-3xl border border-border bg-surface p-7 shadow-sm transition duration-300 hover:-translate-y-1 hover:border-brand/40 hover:shadow-xl hover:shadow-brand/10"
            >
              <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-brand/10 blur-2xl transition group-hover:bg-brand/20" />
              <IconTile icon={Icon} className="relative" />
              <h3 className="font-display relative mt-5 text-2xl leading-tight">{t(`forAgencies.useCases.u${n}Title`)}</h3>
              <p className="relative mt-2 text-sm leading-relaxed text-muted">{t(`forAgencies.useCases.u${n}Body`)}</p>
              <ul className="relative mt-5 space-y-2 border-t border-border pt-4 text-sm">
                {[1, 2].map((k) => (
                  <li key={k} className="flex items-start gap-2">
                    <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                    <span>{t(`forAgencies.useCases.u${n}P${k}`)}</span>
                  </li>
                ))}
              </ul>
            </Reveal>
          );
        })}
      </ul>
    </Section>
  );
}

// --- production readiness ------------------------------------------------------------------------

const PRODUCTION_ICONS: LucideIcon[] = [ShieldCheck, KeyRound, Lock, Plane, CreditCard, Bot, Database, Languages];

export function ProductionSection() {
  const { t } = useLanguage();
  return (
    <section id="production" aria-labelledby="production-heading" className="relative isolate scroll-mt-28 overflow-hidden bg-[#0f0824] px-4 py-14 text-white sm:px-6 sm:py-28">
      <HeroScene scene="night" shade="bottom" />
      <div className="mx-auto max-w-6xl">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] text-[#ffd9a0] backdrop-blur">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#ffd9a0]" />
            {t("forAgencies.production.eyebrow")}
          </p>
          <h2 id="production-heading" className="font-display mt-4 text-4xl font-normal leading-[1.08] tracking-tight sm:text-5xl">
            {t("forAgencies.production.title")}
          </h2>
          <p className="mt-4 text-base leading-relaxed text-white/80 sm:text-lg">{t("forAgencies.production.description")}</p>
        </Reveal>
        <ul className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PRODUCTION_ICONS.map((Icon, i) => {
            const n = i + 1;
            return (
              <Reveal
                as="li"
                key={n}
                delay={(i % 4) * 80}
                className="rounded-3xl border border-white/15 bg-white/8 p-6 backdrop-blur-md transition hover:border-white/30 hover:bg-white/12"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/15 text-[#ffd9a0] ring-1 ring-white/20">
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <h3 className="mt-4 text-base font-semibold">{t(`forAgencies.production.p${n}Title`)}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-white/75">{t(`forAgencies.production.p${n}Body`)}</p>
              </Reveal>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

// --- WhatsApp automation ---------------------------------------------------------------------

export function WhatsAppAutomationSection() {
  const { t } = useLanguage();
  const points = [
    { icon: Bot, title: t("forAgencies.whatsapp.point1Title"), body: t("forAgencies.whatsapp.point1Body") },
    { icon: Target, title: t("forAgencies.whatsapp.point2Title"), body: t("forAgencies.whatsapp.point2Body") },
    { icon: FileSignature, title: t("forAgencies.whatsapp.point3Title"), body: t("forAgencies.whatsapp.point3Body") },
    { icon: UsersRound, title: t("forAgencies.whatsapp.point4Title"), body: t("forAgencies.whatsapp.point4Body") },
  ];
  const timeline = [1, 2, 3].map((n) => ({
    time: t(`forAgencies.whatsapp.t${n}Time`),
    text: t(`forAgencies.whatsapp.t${n}Text`),
  }));
  const chips = [t("forAgencies.whatsapp.chip1"), t("forAgencies.whatsapp.chip2"), t("forAgencies.whatsapp.chip3")];

  return (
    <section
      id="whatsapp"
      aria-labelledby="whatsapp-heading"
      className="relative isolate scroll-mt-28 overflow-hidden bg-[#06130f] px-4 py-14 text-white sm:px-6 sm:py-28"
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_85%_20%,rgba(37,211,102,0.22),transparent),radial-gradient(50%_50%_at_10%_90%,rgba(214,19,108,0.18),transparent)]" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 opacity-[0.07] bg-[radial-gradient(circle_at_1px_1px,#fff_1px,transparent_0)] bg-size-[24px_24px]" />

      <div className="mx-auto max-w-6xl">
        <div className="grid items-center gap-14 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-16">
          <div>
            <Reveal>
              <p className="inline-flex items-center gap-2 rounded-full border border-[#25d366]/40 bg-[#25d366]/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] text-[#7ee0a8]">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#25d366] opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#25d366]" />
                </span>
                {t("forAgencies.whatsapp.eyebrow")}
              </p>
              <div className="mt-6 flex items-end gap-5">
                <span
                  className="font-display bg-linear-to-br from-[#7ee0a8] via-[#25d366] to-[#0f9d58] bg-clip-text text-7xl leading-none tracking-tight text-transparent sm:text-8xl"
                  aria-hidden
                >
                  24/7
                </span>
                <span className="mb-2 max-w-[13rem] text-sm font-semibold uppercase leading-snug tracking-wide text-white/70">
                  {t("forAgencies.whatsapp.alwaysOn")}
                </span>
              </div>
              <h2 id="whatsapp-heading" className="font-display mt-5 text-4xl font-normal leading-[1.08] tracking-tight sm:text-5xl">
                {t("forAgencies.whatsapp.title")}
              </h2>
              <p className="mt-4 max-w-xl text-base leading-relaxed text-white/80 sm:text-lg">{t("forAgencies.whatsapp.description")}</p>
              <p className="mt-3 max-w-xl text-sm font-medium text-[#7ee0a8]">{t("forAgencies.whatsapp.bigCaption")}</p>
            </Reveal>

            <Reveal delay={100} className="mt-7 flex flex-wrap gap-2">
              {chips.map((c) => (
                <span key={c} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/8 px-3.5 py-1.5 text-xs font-semibold backdrop-blur">
                  <CircleCheck className="h-3.5 w-3.5 text-[#25d366]" aria-hidden />
                  {c}
                </span>
              ))}
            </Reveal>

            <Reveal delay={160} className="mt-9 rounded-3xl border border-white/12 bg-white/6 p-5 backdrop-blur sm:p-6">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/60">{t("forAgencies.whatsapp.exampleLabel")}</p>
              <ol className="relative mt-4 space-y-5 ps-6 before:absolute before:bottom-1 before:start-[7px] before:top-1 before:w-px before:bg-linear-to-b before:from-[#25d366] before:to-[#25d366]/10">
                {timeline.map((row) => (
                  <li key={row.time} className="relative">
                    <span aria-hidden className="absolute -start-6 top-1 h-3.5 w-3.5 rounded-full border-2 border-[#06130f] bg-[#25d366] shadow-[0_0_0_3px_rgba(37,211,102,0.25)]" />
                    <p className="font-mono text-xs font-semibold text-[#7ee0a8]">{row.time}</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-white/85">{row.text}</p>
                  </li>
                ))}
              </ol>
            </Reveal>
          </div>

          <Reveal delay={150}>
            <WhatsAppMock />
          </Reveal>
        </div>

        <ul className="-mx-4 mt-10 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:mt-14 sm:grid sm:snap-none sm:grid-cols-2 sm:gap-4 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-4 [&::-webkit-scrollbar]:hidden">
          {points.map((p, i) => (
            <Reveal
              as="li"
              key={p.title}
              delay={i * 80}
              className="w-[78%] shrink-0 snap-center rounded-3xl border border-white/12 bg-white/6 p-6 backdrop-blur transition hover:border-[#25d366]/40 hover:bg-white/10 sm:w-auto"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#25d366]/15 text-[#7ee0a8] ring-1 ring-[#25d366]/30">
                <p.icon className="h-5 w-5" aria-hidden />
              </span>
              <h3 className="mt-4 text-base font-semibold">{p.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-white/72">{p.body}</p>
            </Reveal>
          ))}
        </ul>
      </div>
    </section>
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
                  {origin}/?agy=your-agency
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
      <div className="relative isolate mx-auto max-w-6xl overflow-hidden rounded-[2rem] bg-[#0f0824] px-6 py-16 text-center text-white shadow-2xl shadow-brand/20 sm:px-12 sm:py-20">
        <HeroScene scene="sunset" shade="bottom" />
        <ShieldCheck className="mx-auto h-9 w-9 text-[#ffd9a0]" aria-hidden />
        <h2 id="final-cta-heading" className="font-display mx-auto mt-4 max-w-2xl text-4xl font-normal leading-[1.08] tracking-tight sm:text-5xl">
          {t("forAgencies.finalCta.title")}
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed opacity-90">
          {t("forAgencies.finalCta.intro")}{" "}
          {trialCredits !== null && trialCredits > 0
            ? t("forAgencies.finalCta.withCredits").replace("{credits}", formatNumber(trialCredits))
            : t("forAgencies.finalCta.withoutCredits")}
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <ButtonLink href="/signup" size="lg" variant="light" trailingIcon={ArrowRight} className="w-full sm:w-auto">
            {t("forAgencies.finalCta.createAccount")}
          </ButtonLink>
          <ButtonLink href="/login" size="lg" variant="glass" className="w-full sm:w-auto">
            {t("forAgencies.finalCta.haveAccount")}
          </ButtonLink>
        </div>
        <Button
          size="lg"
          icon={CalendarClock}
          onClick={() => setDemoOpen(true)}
          className="pulse-ring mx-auto mt-5"
        >
          {t("forAgencies.finalCta.requestDemo")}
        </Button>
      </div>
      {demoOpen && <DemoRequestModal onClose={() => setDemoOpen(false)} />}
    </section>
  );
}

