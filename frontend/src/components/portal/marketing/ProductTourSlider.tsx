"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bot,
  ChartLine,
  FileSignature,
  Lock,
  type LucideIcon,
  MapPin,
  Send,
  SquareKanban,
  TrendingUp,
  Users,
} from "lucide-react";
import { IconTile, Section, SectionHeading } from "./LandingSections";
import Reveal from "./Reveal";

interface Slide {
  id: string;
  icon: LucideIcon;
  label: string;
  title: string;
  description: string;
  render: () => React.ReactNode;
}

const SLIDES: Slide[] = [
  {
    id: "analytics",
    icon: ChartLine,
    label: "Visitor analytics",
    title: "See every visitor, search and top destination",
    description:
      "A live dashboard of who's browsing, what they're searching, and where their money's going — so you know exactly which destinations to push.",
    render: () => <AnalyticsMock />,
  },
  {
    id: "crm",
    icon: SquareKanban,
    label: "Leads CRM",
    title: "Every lead in one pipeline, scored by intent",
    description:
      "No more scattered inboxes. Every download, enquiry and WhatsApp chat lands here as a lead you can move from New to Booked.",
    render: () => <CrmMock />,
  },
  {
    id: "proposals",
    icon: FileSignature,
    label: "AI proposals",
    title: "Priced proposals, drafted for you in seconds",
    description:
      "From the flights and hotels already found, the AI drafts budget, comfort and premium options — pick one and send it straight to the traveller.",
    render: () => <ProposalsMock />,
  },
];

/** Auto-advancing showcase of dashboard screens an agency doesn't get to
 * see until they've signed up — analytics, the leads CRM, AI proposals.
 * Every "screen" is a code-built, theme-aware illustration (same
 * convention as WidgetMock/WhatsAppMock), not a real screenshot, since
 * none of the underlying data here is real. Autoplay pauses on
 * hover/focus and is skipped entirely for prefers-reduced-motion. */
export default function ProductTourSection() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % SLIDES.length), 4000);
    return () => clearInterval(id);
  }, [paused]);

  const slide = SLIDES[index];
  const go = (delta: number) => setIndex((i) => (i + delta + SLIDES.length) % SLIDES.length);

  return (
    <Section id="tour" labelledBy="tour-heading">
      <SectionHeading
        id="tour-heading"
        eyebrow="See it in action"
        title="What you get behind the scenes"
        description="Travellers see the planner. You get the dashboard that turns their trips into your bookings."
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
          aria-label="Product screens"
          className="grid items-center gap-10 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-14"
        >
          {/* Caption + tab list */}
          <div>
            <p key={`${slide.id}-eyebrow`} className="fade-slide-in text-xs font-semibold uppercase tracking-[0.18em] text-brand">
              {slide.label}
            </p>
            <h3 key={`${slide.id}-title`} className="fade-slide-in mt-2 text-2xl font-bold tracking-tight sm:text-3xl">
              {slide.title}
            </h3>
            <p key={`${slide.id}-desc`} className="fade-slide-in mt-3 text-base leading-relaxed text-muted">
              {slide.description}
            </p>

            <ol className="mt-7 space-y-2">
              {SLIDES.map((s, i) => {
                const isActive = i === index;
                return (
                  <li key={s.id}>
                    <button
                      onClick={() => setIndex(i)}
                      aria-current={isActive || undefined}
                      className={clsx(
                        "flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition",
                        isActive ? "border-brand/40 bg-brand/5" : "border-transparent hover:border-border"
                      )}
                    >
                      <IconTile icon={s.icon} tone={isActive ? "brand" : "accent"} className="h-8 w-8 shrink-0" />
                      <span className={clsx("text-sm font-medium", isActive ? "text-foreground" : "text-muted")}>
                        {s.label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>

            <div className="mt-6 hidden items-center gap-2 sm:flex">
              <button
                onClick={() => go(-1)}
                aria-label="Previous screen"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand/40 hover:text-brand"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <button
                onClick={() => go(1)}
                aria-label="Next screen"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand/40 hover:text-brand"
              >
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Frame */}
          <div className="relative">
            <div aria-hidden className="absolute -inset-4 -z-10 rounded-[2.5rem] bg-linear-to-br from-brand/20 via-accent/15 to-transparent blur-2xl sm:-inset-8" />
            <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl shadow-brand/10">
              <div className="flex items-center gap-3 border-b border-border bg-background/80 px-3.5 py-2.5">
                <div className="flex gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-danger/60" />
                  <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
                  <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
                </div>
                <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] text-muted">
                  <Lock className="h-3 w-3 shrink-0" />
                  <span className="truncate">your-agency.plantotravel.app/{slide.id}</span>
                </div>
              </div>
              <div key={slide.id} className="fade-slide-in relative h-[400px] overflow-y-auto bg-background p-4 sm:h-[440px] sm:p-5">
                {slide.render()}
              </div>
            </div>

            {/* Mobile controls */}
            <div className="mt-4 flex items-center justify-center gap-2 sm:hidden">
              <button
                onClick={() => go(-1)}
                aria-label="Previous screen"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <button
                onClick={() => go(1)}
                aria-label="Next screen"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted"
              >
                <ArrowRight className="h-4 w-4" />
              </button>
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
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <StatCard icon={Users} label="Visitors (7d)" value="1,284" trend="+18%" />
        <StatCard icon={Bot} label="AI searches" value="392" trend="+9%" />
        <StatCard icon={BarChart3} label="Conversion" value="12.4%" trend="+2.1pt" />
      </div>
      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
          <MapPin className="h-3.5 w-3.5" />
          Top destinations this month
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

const PIPELINE: { stage: string; tone: "brand" | "accent" | "success"; leads: { name: string; trip: string }[] }[] = [
  { stage: "New", tone: "brand", leads: [{ name: "Amara K.", trip: "Bali · 5d" }, { name: "Farah S.", trip: "Dubai · 3d" }] },
  { stage: "Contacted", tone: "accent", leads: [{ name: "Omar T.", trip: "Muscat · 4d" }] },
  { stage: "Quoted", tone: "accent", leads: [{ name: "Lea M.", trip: "Lisbon · 7d" }] },
  { stage: "Booked", tone: "success", leads: [{ name: "Yusuf A.", trip: "Cairo · 6d" }] },
];

// Tailwind only picks up class names it can see as literal strings, so a
// tone -> class lookup has to be spelled out rather than built with
// `bg-${tone}` (which the compiler can't statically discover).
const PIPELINE_TONE_BAR: Record<"brand" | "accent" | "success", string> = {
  brand: "bg-brand",
  accent: "bg-accent",
  success: "bg-success",
};

function CrmMock() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {PIPELINE.map((col) => (
        <div key={col.stage} className="rounded-xl border border-border bg-surface p-2.5">
          <p className="mb-2 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-muted">
            {col.stage}
            <span className="rounded-full bg-foreground/8 px-1.5 py-0.5 tabular-nums">{col.leads.length}</span>
          </p>
          <div className="space-y-2">
            {col.leads.map((lead) => (
              <div key={lead.name} className="rounded-lg border border-border bg-background p-2">
                <p className={clsx("h-1 w-6 rounded-full", PIPELINE_TONE_BAR[col.tone])} aria-hidden />
                <p className="mt-1.5 truncate text-[11px] font-semibold">{lead.name}</p>
                <p className="truncate text-[10px] text-muted">{lead.trip}</p>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const PROPOSALS = [
  { tier: "Budget", price: "AED 2,450", tone: "border-border", highlight: false },
  { tier: "Comfort", price: "AED 3,890", tone: "border-brand/50", highlight: true },
  { tier: "Premium", price: "AED 6,120", tone: "border-border", highlight: false },
];

function ProposalsMock() {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-surface p-3.5">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-muted">
          <Bot className="h-3.5 w-3.5 text-accent" />
          Drafted from your already-found flights &amp; hotels
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        {PROPOSALS.map((p) => (
          <div
            key={p.tier}
            className={clsx(
              "rounded-xl border bg-surface p-3 text-center",
              p.tone,
              p.highlight && "shadow-sm shadow-brand/10 ring-1 ring-brand/20"
            )}
          >
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{p.tier}</p>
            <p className="mt-1.5 text-sm font-bold tabular-nums">{p.price}</p>
            {p.highlight && (
              <span className="mt-1.5 inline-block rounded-full bg-brand/10 px-1.5 py-0.5 text-[9px] font-semibold text-brand">
                Suggested
              </span>
            )}
          </div>
        ))}
      </div>
      <button
        type="button"
        tabIndex={-1}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-xs font-semibold text-brand-foreground shadow-sm"
      >
        <Send className="h-3.5 w-3.5" />
        Send Comfort proposal on WhatsApp
      </button>
    </div>
  );
}
