"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BedDouble,
  Ban,
  Bot,
  Check,
  CircleCheck,
  Clock,
  CreditCard,
  FileDown,
  Flame,
  MessageCircle,
  Pencil,
  RotateCcw,
  Search,
  ChartLine,
  FileSignature,
  Plane,
  Lock,
  type LucideIcon,
  MapPin,
  Send,
  SquareKanban,
  TrendingUp,
  Users,
} from "lucide-react";
import { Section, SectionHeading } from "./LandingSections";
import Reveal from "./Reveal";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

interface Slide {
  id: string;
  icon: LucideIcon;
  label: string;
  title: string;
  description: string;
  points: string[];
  traveller: string;
  you: string;
  render: () => React.ReactNode;
}

const TOUR_INTERVAL_MS = 4000;

/** Auto-advancing showcase of dashboard screens an agency doesn't get to
 * see until they've signed up — analytics, the leads CRM, AI proposals.
 * Every "screen" is a code-built, theme-aware illustration (same
 * convention as WidgetMock/WhatsAppMock), not a real screenshot, since
 * none of the underlying data here is real. Autoplay pauses on
 * hover/focus and is skipped entirely for prefers-reduced-motion. */
export default function ProductTourSection() {
  const { t } = useLanguage();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  const pts = (k: string) => [1, 2, 3].map((n) => t(`forAgencies.productTour.${k}${n}`));
  const SLIDES: Slide[] = [
    {
      id: "analytics",
      icon: ChartLine,
      label: t("forAgencies.productTour.analytics.label"),
      title: t("forAgencies.productTour.analytics.title"),
      description: t("forAgencies.productTour.analytics.description"),
      points: pts("a"),
      traveller: t("forAgencies.productTour.aTraveller"),
      you: t("forAgencies.productTour.aYou"),
      render: () => <AnalyticsMock />,
    },
    {
      id: "crm",
      icon: SquareKanban,
      label: t("forAgencies.productTour.crm.label"),
      title: t("forAgencies.productTour.crm.title"),
      description: t("forAgencies.productTour.crm.description"),
      points: pts("c"),
      traveller: t("forAgencies.productTour.cTraveller"),
      you: t("forAgencies.productTour.cYou"),
      render: () => <CrmMock />,
    },
    {
      id: "proposals",
      icon: FileSignature,
      label: t("forAgencies.productTour.proposals.label"),
      title: t("forAgencies.productTour.proposals.title"),
      description: t("forAgencies.productTour.proposals.description"),
      points: pts("p"),
      traveller: t("forAgencies.productTour.pTraveller"),
      you: t("forAgencies.productTour.pYou"),
      render: () => <ProposalsMock />,
    },
    {
      id: "bookings",
      icon: Plane,
      label: t("forAgencies.productTour.bookings.label"),
      title: t("forAgencies.productTour.bookings.title"),
      description: t("forAgencies.productTour.bookings.description"),
      points: pts("b"),
      traveller: t("forAgencies.productTour.bTraveller"),
      you: t("forAgencies.productTour.bYou"),
      render: () => <BookingsMock />,
    },
  ];

  useEffect(() => {
    if (paused || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setTimeout(() => setIndex((i) => (i + 1) % SLIDES.length), TOUR_INTERVAL_MS);
    return () => clearTimeout(id);
  }, [paused, index, SLIDES.length]);

  const slide = SLIDES[index];
  const go = (delta: number) => setIndex((i) => (i + delta + SLIDES.length) % SLIDES.length);

  return (
    <Section id="tour" labelledBy="tour-heading" className="relative isolate overflow-hidden bg-[#140a28] text-white">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(55%_45%_at_80%_30%,rgba(214,19,108,0.28),transparent),radial-gradient(45%_45%_at_5%_80%,rgba(90,26,98,0.55),transparent)]" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 opacity-[0.06] bg-[radial-gradient(circle_at_1px_1px,#fff_1px,transparent_0)] bg-size-[26px_26px]" />

      <SectionHeading
        id="tour-heading"
        onDark
        eyebrow={t("forAgencies.productTour.eyebrow")}
        title={t("forAgencies.productTour.title")}
        description={t("forAgencies.productTour.description")}
      />

      <Reveal
        className="relative mt-14"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
      >
        <div
          role="region"
          aria-roledescription="carousel"
          aria-label={t("forAgencies.productTour.ariaScreens")}
          className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-14"
        >
          <div>
            {/* Screen switcher with autoplay progress */}
            <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2">
              {SLIDES.map((s, i) => {
                const isActive = i === index;
                return (
                  <li key={s.id}>
                    <button
                      onClick={() => setIndex(i)}
                      aria-current={isActive || undefined}
                      className={clsx(
                        "relative flex w-full items-center gap-2.5 overflow-hidden rounded-2xl border px-3 py-2.5 text-start transition",
                        isActive ? "border-white/40 bg-white/14" : "border-white/12 bg-white/5 hover:border-white/30 hover:bg-white/10"
                      )}
                    >
                      <span className={clsx("flex h-8 w-8 shrink-0 items-center justify-center rounded-xl", isActive ? "bg-[#d6136c] text-white" : "bg-white/10 text-white/80")}>
                        <s.icon className="h-4 w-4" aria-hidden />
                      </span>
                      <span className={clsx("text-xs font-semibold leading-tight", isActive ? "text-white" : "text-white/75")}>{s.label}</span>
                      {isActive && (
                        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-white/15">
                          <span
                            key={`${index}-${paused}`}
                            className="progress-fill block h-full bg-linear-to-r from-[#ff7db8] to-[#ffd9a0]"
                            style={{ animationDuration: `${TOUR_INTERVAL_MS}ms`, animationPlayState: paused ? "paused" : "running" }}
                          />
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>

            <div key={slide.id} className="fade-slide-in mt-8">
              <p className="font-display text-6xl leading-none text-white/15">{String(index + 1).padStart(2, "0")}</p>
              <h3 className="font-display -mt-3 text-3xl leading-tight sm:text-4xl">{slide.title}</h3>
              <p className="mt-4 text-base leading-relaxed text-white/78">{slide.description}</p>

              <p className="mt-6 text-[11px] font-bold uppercase tracking-[0.16em] text-[#ffd9a0]">{t("forAgencies.productTour.pointsHeading")}</p>
              <ul className="mt-3 space-y-2.5">
                {slide.points.map((point) => (
                  <li key={point} className="flex items-start gap-2.5 text-sm text-white/90">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#25d366]/20 text-[#7ee0a8]">
                      <Check className="h-3 w-3" aria-hidden />
                    </span>
                    {point}
                  </li>
                ))}
              </ul>

              <div className="mt-6 grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                <div className="rounded-2xl border border-white/12 bg-white/6 p-3.5">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-white/55">{t("forAgencies.productTour.stepTraveller")}</p>
                  <p className="mt-1 text-sm leading-snug text-white/90">{slide.traveller}</p>
                </div>
                <ArrowRight className="mx-auto h-4 w-4 rotate-90 text-[#ffd9a0] sm:rotate-0 rtl:sm:rotate-180" aria-hidden />
                <div className="rounded-2xl border border-[#ff7db8]/40 bg-[#d6136c]/18 p-3.5">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#ffb3d4]">{t("forAgencies.productTour.stepYou")}</p>
                  <p className="mt-1 text-sm leading-snug text-white">{slide.you}</p>
                </div>
              </div>
            </div>

            <div className="mt-7 flex items-center gap-2">
              <button
                onClick={() => go(-1)}
                aria-label={t("forAgencies.productTour.previousScreen")}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/25 text-white/80 transition hover:bg-white hover:text-[#1a1424]"
              >
                <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
              </button>
              <button
                onClick={() => go(1)}
                aria-label={t("forAgencies.productTour.nextScreen")}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/25 text-white/80 transition hover:bg-white hover:text-[#1a1424]"
              >
                <ArrowRight className="h-4 w-4 rtl:rotate-180" />
              </button>
              <span className="ms-2 text-xs text-white/55">{t("forAgencies.productTour.autoplayLabel")}</span>
            </div>
          </div>

          {/* Browser frame */}
          <div className="relative">
            <div aria-hidden className="absolute -inset-6 -z-10 rounded-[3rem] bg-linear-to-br from-[#d6136c]/35 via-[#7a2573]/25 to-transparent blur-3xl" />
            <div className="overflow-hidden rounded-3xl border border-white/20 bg-surface text-foreground shadow-2xl shadow-black/50">
              <div className="flex items-center gap-3 border-b border-border bg-background/80 px-3.5 py-2.5">
                <div className="flex gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-danger/60" />
                  <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
                  <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
                </div>
                <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] text-muted" dir="ltr">
                  <Lock className="h-3 w-3 shrink-0" />
                  <span className="truncate">your-agency.plantotravel.app/{slide.id}</span>
                </div>
                <span className="hidden shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-semibold text-warning sm:inline">
                  {t("forAgencies.productTour.sampleData")}
                </span>
              </div>
              <div key={slide.id} className="fade-slide-in relative h-[480px] overflow-y-auto bg-background p-4 sm:h-[540px] sm:p-5">
                {slide.render()}
              </div>
            </div>
          </div>
        </div>
      </Reveal>
    </Section>
  );
}

// --- mock screens --------------------------------------------------------------------------

function StatCard({ icon: Icon, label, value, trend }: { icon: LucideIcon; label: string; value: string; trend: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-3.5">
      <div className="flex items-center gap-2 text-muted">
        <Icon className="h-3.5 w-3.5" />
        <span className="text-[10px] font-semibold uppercase tracking-wide">{label}</span>
      </div>
      <p className="mt-2 text-xl font-bold tabular-nums">{value}</p>
      <p className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-success">
        <TrendingUp className="h-3 w-3" />
        {trend}
      </p>
    </div>
  );
}

const DESTINATIONS = [
  { name: "Dubai, UAE", pct: 92 },
  { name: "Bali, Indonesia", pct: 76 },
  { name: "Lisbon, Portugal", pct: 58 },
  { name: "Muscat, Oman", pct: 41 },
  { name: "Cairo, Egypt", pct: 29 },
];

function AnalyticsMock() {
  const { t } = useLanguage();
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <StatCard icon={Users} label={t("forAgencies.productTour.mock.visitors7d")} value="1,284" trend="+18%" />
        <StatCard icon={Bot} label={t("forAgencies.productTour.mock.aiSearches")} value="392" trend="+9%" />
        <StatCard icon={BarChart3} label={t("forAgencies.productTour.mock.conversion")} value="12.4%" trend="+2.1pt" />
      </div>
      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
          <MapPin className="h-3.5 w-3.5" />
          {t("forAgencies.productTour.mock.topDestinations")}
        </p>
        <ul className="space-y-2.5">
          {DESTINATIONS.map((d) => (
            <li key={d.name}>
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-medium">{d.name}</span>
                <span className="tabular-nums text-muted">{d.pct}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-border">
                <div className="h-full rounded-full bg-linear-to-r from-brand to-accent" style={{ width: `${d.pct}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

type LeadStage = "new" | "contacted" | "quoted" | "booked";
type LeadSource = "whatsapp" | "pdf" | "enquiry";

const LEADS: { stage: LeadStage; name: string; trip: string; src: LeadSource; score: number; hours: number; stale?: boolean }[] = [
  { stage: "new", name: "Amara K.", trip: "Bali · 5d", src: "whatsapp", score: 86, hours: 2 },
  { stage: "new", name: "Farah S.", trip: "Dubai · 3d", src: "pdf", score: 64, hours: 5 },
  { stage: "contacted", name: "Omar T.", trip: "Muscat · 4d", src: "enquiry", score: 72, hours: 26 },
  { stage: "quoted", name: "Lea M.", trip: "Lisbon · 7d", src: "whatsapp", score: 91, hours: 3 },
  { stage: "quoted", name: "Noor H.", trip: "Istanbul · 4d", src: "pdf", score: 38, hours: 96, stale: true },
  { stage: "booked", name: "Yusuf A.", trip: "Cairo · 6d", src: "enquiry", score: 95, hours: 24 },
];
const STAGES: LeadStage[] = ["new", "contacted", "quoted", "booked"];
const SRC_ICON: Record<LeadSource, LucideIcon> = { whatsapp: MessageCircle, pdf: FileDown, enquiry: Search };

function Avatar({ name, tone = "brand" }: { name: string; tone?: "brand" | "success" }) {
  return (
    <span
      className={clsx(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold",
        tone === "brand" ? "bg-brand/15 text-brand" : "bg-success/15 text-success"
      )}
    >
      {name.split(" ").map((p) => p[0]).join("").slice(0, 2)}
    </span>
  );
}

function ScorePill({ score }: { score: number }) {
  const hot = score >= 80;
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold tabular-nums",
        hot ? "bg-brand/15 text-brand" : score >= 55 ? "bg-warning/15 text-warning" : "bg-foreground/8 text-muted"
      )}
    >
      {hot && <Flame className="h-2.5 w-2.5" aria-hidden />}
      {score}
    </span>
  );
}

function CrmMock() {
  const { t } = useLanguage();
  const srcLabel: Record<LeadSource, string> = {
    whatsapp: t("forAgencies.productTour.demo.srcWhatsapp"),
    pdf: t("forAgencies.productTour.demo.srcPdf"),
    enquiry: t("forAgencies.productTour.demo.srcEnquiry"),
  };
  const ago = (h: number) =>
    h < 24
      ? t("forAgencies.productTour.demo.agoH").replace("{n}", String(h))
      : t("forAgencies.productTour.demo.agoD").replace("{n}", String(Math.round(h / 24)));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[11px] text-muted">
          <Search className="h-3 w-3 shrink-0" aria-hidden />
          {t("forAgencies.productTour.demo.searchLeads")}
        </div>
        {(["all", "hot", "stale"] as const).map((f, i) => (
          <span
            key={f}
            className={clsx(
              "rounded-full border px-2.5 py-1 text-[10px] font-semibold",
              i === 0 ? "border-brand/40 bg-brand/10 text-brand" : "border-border text-muted"
            )}
          >
            {t(`forAgencies.productTour.demo.${f}`)}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {STAGES.map((stage) => {
          const col = LEADS.filter((l) => l.stage === stage);
          return (
            <div key={stage} className="rounded-xl border border-border bg-surface p-2">
              <p className="mb-2 flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                {t(`leadStatus.${stage}`)}
                <span className="rounded-full bg-foreground/8 px-1.5 py-0.5 tabular-nums">{col.length}</span>
              </p>
              <div className="space-y-2">
                {col.map((lead) => {
                  const Icon = SRC_ICON[lead.src];
                  return (
                    <div
                      key={lead.name}
                      className={clsx(
                        "rounded-lg border bg-background p-2",
                        lead.name === "Lea M." ? "border-brand/50 ring-1 ring-brand/20" : "border-border"
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <Avatar name={lead.name} tone={stage === "booked" ? "success" : "brand"} />
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-semibold leading-tight">{lead.name}</p>
                          <p className="truncate text-[10px] leading-tight text-muted">{lead.trip}</p>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-1">
                        <span className="inline-flex min-w-0 items-center gap-1 text-[9px] text-muted">
                          <Icon className="h-2.5 w-2.5 shrink-0" aria-hidden />
                          <span className="truncate">{srcLabel[lead.src]}</span>
                        </span>
                        <ScorePill score={lead.score} />
                      </div>
                      {lead.stale ? (
                        <p className="mt-1.5 flex items-center gap-1 rounded-md bg-danger/10 px-1.5 py-0.5 text-[9px] font-semibold text-danger">
                          <Clock className="h-2.5 w-2.5" aria-hidden />
                          {t("forAgencies.productTour.demo.quiet").replace("{n}", "4")}
                        </p>
                      ) : (
                        <p className="mt-1.5 text-[9px] text-muted">{ago(lead.hours)}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="rounded-xl border border-border bg-surface p-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Avatar name="Lea M." />
            <div>
              <p className="text-xs font-semibold leading-tight">Lea M. · Lisbon · 7d</p>
              <p className="text-[10px] leading-tight text-muted">{t("forAgencies.productTour.demo.journey")}</p>
            </div>
          </div>
          <div className="w-32 shrink-0">
            <div className="mb-1 flex items-center justify-between text-[10px] text-muted">
              <span>{t("forAgencies.productTour.demo.score")}</span>
              <span className="font-bold text-brand tabular-nums">91</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-border">
              <div className="h-full rounded-full bg-linear-to-r from-brand to-accent" style={{ width: "91%" }} />
            </div>
          </div>
        </div>
        <ol className="mt-3 space-y-2 border-s border-border ps-3">
          {[
            { icon: Search, text: t("forAgencies.productTour.demo.j1"), time: "3d" },
            { icon: FileDown, text: t("forAgencies.productTour.demo.j2"), time: "1d" },
            { icon: MessageCircle, text: t("forAgencies.productTour.demo.j3"), time: "3h" },
          ].map((step) => (
            <li key={step.text} className="relative flex items-start gap-2 text-[11px]">
              <span className="absolute -start-[19px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-brand/15 text-brand">
                <step.icon className="h-2.5 w-2.5" aria-hidden />
              </span>
              <span className="flex-1">{step.text}</span>
              <span className="text-[10px] text-muted tabular-nums">{step.time}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

const TIERS: {
  key: "budget" | "comfort" | "premium";
  price: string;
  flight: string;
  hotel: string;
  highlight: boolean;
}[] = [
  { key: "budget", price: "AED 2,450", flight: "TAP · 1 stop", hotel: "3★ Baixa Inn", highlight: false },
  { key: "comfort", price: "AED 3,890", flight: "TAP · nonstop", hotel: "4★ Chiado Suites", highlight: true },
  { key: "premium", price: "AED 6,120", flight: "Emirates · nonstop", hotel: "5★ Palácio Real", highlight: false },
];

function ProposalsMock() {
  const { t } = useLanguage();
  const TIER_LABELS: Record<"budget" | "comfort" | "premium", string> = {
    budget: t("forAgencies.productTour.mock.tierBudget"),
    comfort: t("forAgencies.productTour.mock.tierComfort"),
    premium: t("forAgencies.productTour.mock.tierPremium"),
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3">
        <div className="flex items-center gap-2.5">
          <Avatar name="Lea M." />
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("forAgencies.productTour.demo.traveller")}</p>
            <p className="text-xs font-semibold leading-tight">Lea M. · Lisbon · 7 nights · 2 adults</p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/12 px-2 py-1 text-[10px] font-semibold text-success">
          <CircleCheck className="h-3 w-3" aria-hidden />
          {t("forAgencies.productTour.demo.sentOpened")}
        </span>
      </div>

      <p className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold text-muted">
        <Bot className="h-3.5 w-3.5 text-accent" aria-hidden />
        {t("forAgencies.productTour.mock.draftedFrom")}
      </p>

      <div className="grid grid-cols-3 gap-2.5">
        {TIERS.map((tier) => (
          <div
            key={tier.key}
            className={clsx(
              "relative rounded-xl border bg-surface p-3",
              tier.highlight ? "border-brand/60 shadow-md shadow-brand/15 ring-1 ring-brand/25" : "border-border"
            )}
          >
            {tier.highlight && (
              <span className="absolute -top-2 start-3 rounded-full bg-brand px-2 py-0.5 text-[9px] font-bold text-brand-foreground">
                {t("forAgencies.productTour.demo.suggested")}
              </span>
            )}
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{TIER_LABELS[tier.key]}</p>
            <p className="mt-1 text-sm font-bold tabular-nums">{tier.price}</p>
            <div className="mt-2.5 space-y-1.5 border-t border-border pt-2 text-[10px] text-muted">
              <p className="flex items-center gap-1.5">
                <Plane className="h-3 w-3 shrink-0 text-brand" aria-hidden />
                <span className="truncate">{tier.flight}</span>
              </p>
              <p className="flex items-center gap-1.5">
                <BedDouble className="h-3 w-3 shrink-0 text-brand" aria-hidden />
                <span className="truncate">{tier.hotel}</span>
              </p>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-surface p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-xs font-semibold">{TIER_LABELS.comfort} · AED 3,890</p>
          <span className="text-[10px] text-muted">{t("forAgencies.productTour.demo.suggested")}</span>
        </div>
        <ul className="space-y-1.5 text-[11px] text-muted">
          {["day1", "day2", "day3"].map((d) => (
            <li key={d} className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" aria-hidden />
              {t(`forAgencies.productTour.demo.${d}`)}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex gap-2">
        <span className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-[11px] font-semibold">
          <Pencil className="h-3 w-3" aria-hidden />
          {t("forAgencies.productTour.demo.edit")}
        </span>
        <span className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-[11px] font-semibold">
          <FileDown className="h-3 w-3" aria-hidden />
          {t("forAgencies.productTour.demo.pdf")}
        </span>
        <span className="inline-flex flex-[2] items-center justify-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-[11px] font-semibold text-brand-foreground shadow-sm">
          <Send className="h-3 w-3" aria-hidden />
          {t("forAgencies.productTour.demo.sendWa")}
        </span>
      </div>
    </div>
  );
}

const BOOKINGS: {
  ref: string; name: string; route: string; date: string; via: "Paddle" | "Stripe" | "Agency";
  status: "booked" | "hold"; amount: string; commission: string;
}[] = [
  { ref: "PT-4821", name: "Amara K.", route: "DXB → LHR", date: "Oct 29", via: "Paddle", status: "booked", amount: "AED 3,120", commission: "AED 94" },
  { ref: "PT-4822", name: "Omar T.", route: "DXB → BKK", date: "Nov 03", via: "Stripe", status: "hold", amount: "AED 2,480", commission: "AED 74" },
  { ref: "PT-4823", name: "Farah S.", route: "AUH → CAI", date: "Nov 07", via: "Agency", status: "booked", amount: "AED 1,260", commission: "AED 38" },
  { ref: "PT-4824", name: "Yusuf A.", route: "DXB → MLE", date: "Nov 12", via: "Paddle", status: "booked", amount: "AED 4,090", commission: "AED 123" },
];

function BookingsMock() {
  const { t } = useLanguage();
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard icon={Plane} label={t("forAgencies.productTour.demo.bookings")} value="27" trend="+4" />
        <StatCard icon={BarChart3} label={t("forAgencies.productTour.demo.revenue")} value="61.4k" trend="+14%" />
        <StatCard icon={Users} label={t("forAgencies.productTour.demo.commission")} value="2.1k" trend="+11%" />
        <div className="rounded-xl border border-warning/40 bg-warning/8 p-3.5">
          <div className="flex items-center gap-2 text-warning">
            <Clock className="h-3.5 w-3.5" aria-hidden />
            <span className="text-[10px] font-semibold uppercase tracking-wide">{t("forAgencies.productTour.demo.onHold")}</span>
          </div>
          <p className="mt-2 text-xl font-bold tabular-nums">3</p>
          <p className="mt-0.5 text-[11px] font-medium text-muted">AED 7.4k</p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="grid grid-cols-[1.25fr_1.1fr_0.8fr_0.85fr_0.9fr] gap-2 border-b border-border bg-foreground/3 px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
          <span>{t("forAgencies.productTour.demo.traveller2")}</span>
          <span>{t("forAgencies.productTour.mockRoute")}</span>
          <span>{t("forAgencies.productTour.demo.paidVia")}</span>
          <span>{t("forAgencies.productTour.mockStatus")}</span>
          <span className="text-end">{t("forAgencies.productTour.mockAmount")}</span>
        </div>
        {BOOKINGS.map((b) => (
          <div
            key={b.ref}
            className={clsx(
              "grid grid-cols-[1.25fr_1.1fr_0.8fr_0.85fr_0.9fr] items-center gap-2 border-b border-border/70 px-3 py-2 text-[11px] last:border-0",
              b.status === "hold" && "bg-warning/5"
            )}
          >
            <span className="min-w-0">
              <span className="block truncate font-semibold">{b.name}</span>
              <span className="block font-mono text-[9px] text-muted">{b.ref}</span>
            </span>
            <span dir="ltr" className="min-w-0">
              <span className="block truncate">{b.route}</span>
              <span className="block text-[9px] text-muted">{b.date}</span>
            </span>
            <span className="text-[10px] text-muted">{b.via === "Agency" ? t("forAgencies.productTour.demo.agency") : b.via}</span>
            <span
              className={clsx(
                "w-fit rounded-full px-2 py-0.5 text-[10px] font-semibold",
                b.status === "booked" ? "bg-success/12 text-success" : "bg-warning/15 text-warning"
              )}
            >
              {b.status === "booked" ? t("forAgencies.productTour.statusBooked") : t("forAgencies.productTour.statusHold")}
            </span>
            <span className="text-end">
              <span className="block font-semibold tabular-nums">{b.amount}</span>
              <span className="block text-[9px] tabular-nums text-muted">+{b.commission}</span>
            </span>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-warning/40 bg-surface p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold">PT-4822 · Omar T. · DXB → BKK</p>
          <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-semibold text-warning">
            <Clock className="h-3 w-3" aria-hidden />
            {t("forAgencies.productTour.demo.payBy")}
          </span>
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{t("forAgencies.productTour.demo.holdNote")}</p>
        <div className="mt-2.5 flex items-center gap-2.5 rounded-lg bg-foreground/4 px-2.5 py-2 text-[11px]">
          <RotateCcw className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
          <span className="flex-1 text-muted">{t("forAgencies.productTour.demo.refundQuote")}</span>
          <span className="font-semibold tabular-nums">AED 2,110</span>
        </div>
        <div className="mt-2.5 flex gap-2">
          <span className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-[11px] font-semibold text-brand-foreground shadow-sm">
            <CreditCard className="h-3 w-3" aria-hidden />
            {t("forAgencies.productTour.demo.sendPayLink")}
          </span>
          <span className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-danger/40 bg-danger/8 px-3 py-2 text-[11px] font-semibold text-danger">
            <Ban className="h-3 w-3" aria-hidden />
            {t("forAgencies.productTour.demo.cancelBooking")}
          </span>
        </div>
      </div>
    </div>
  );
}
