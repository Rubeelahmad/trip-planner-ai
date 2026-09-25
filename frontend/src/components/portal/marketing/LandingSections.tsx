"use client";

import type { ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowDown,
  ArrowRight,
  Bot,
  ChartLine,
  CircleCheck,
  Clock,
  CodeXml,
  Coins,
  DoorOpen,
  EyeOff,
  FileDown,
  Inbox,
  Link2,
  Megaphone,
  Package,
  Palette,
  PhoneOff,
  Plane,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  UserPlus,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import type { PublicPlans } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
import ButtonLink from "./ButtonLink";
import EmbedSnippet, { EMBED_OPTIONS } from "./EmbedSnippet";
import { useOrigin } from "./hooks";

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
    <div className={clsx("max-w-2xl", align === "center" ? "mx-auto text-center" : "")}>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand">{eyebrow}</p>
      <h2 id={id} className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
        {title}
      </h2>
      {description && <p className="mt-4 text-base leading-relaxed text-muted">{description}</p>}
    </div>
  );
}

function IconTile({ icon: Icon, tone = "brand", className }: { icon: LucideIcon; tone?: "brand" | "danger" | "success" | "accent"; className?: string }) {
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
    problem: "Visitors leave without enquiring",
    problemBody:
      "Travellers browse your site in the evening or at the weekend, can't get a quick answer, and go and book somewhere else.",
    solutionIcon: Bot,
    solution: "A 24/7 AI planner that engages them",
    solutionBody:
      "The planner greets every visitor in your brand, asks about dates, budget and interests, and builds a real trip with them — at any hour.",
  },
  {
    problemIcon: Clock,
    problem: "Hours spent building itineraries by hand",
    problemBody:
      "Every quote means researching flights, hotels and day plans across a dozen tabs before you even know if the traveller is serious.",
    solutionIcon: FileDown,
    solution: "Itineraries and PDFs in seconds",
    solutionBody:
      "The planner picks flights and hotels and writes a weather-aware, day-by-day itinerary the traveller can download as a polished PDF.",
  },
  {
    problemIcon: EyeOff,
    problem: "No idea who is browsing or what they want",
    problemBody:
      "Website analytics show page views, not the trips people are dreaming about — so you can't tell which destinations to push.",
    solutionIcon: ChartLine,
    solution: "Visitor journeys, top destinations and lead capture",
    solutionBody:
      "See each visitor's searches, itineraries and downloads, your most-searched destinations, and a lead on every PDF download.",
  },
  {
    problemIcon: Megaphone,
    problem: "Promoting your packages is hard",
    problemBody:
      "Your best packages sit on a page few people find, and paying for extra exposure is expensive and hard to measure.",
    solutionIcon: Package,
    solution: "A Packages tab plus marketplace promotion",
    solutionBody:
      "Show your packages right inside your planner and submit them for promotion on the Plan To Travel marketplace, with start and end dates.",
  },
  {
    problemIcon: PhoneOff,
    problem: "Agents chasing cold leads",
    problemBody:
      "Enquiries arrive scattered across inboxes and spreadsheets with no context, so follow-ups are slow and leads go cold.",
    solutionIcon: SquareKanban,
    solution: "A leads CRM with a status pipeline",
    solutionBody:
      "Every lead lands in one place with the trip they planned. Move them from New to Contacted, Quoted and Booked, add notes, and export to CSV.",
  },
];

export function ProblemsSection() {
  return (
    <Section id="problems" labelledBy="problems-heading" className="bg-surface/50">
      <SectionHeading
        id="problems-heading"
        eyebrow="The problems we solve"
        title="Built around the ways agencies lose bookings"
        description="Each of these quietly costs you bookings. Here's how Plan To Travel turns them around."
      />
      <ol className="mt-14 space-y-5">
        {PROBLEMS.map((p, i) => (
          <li
            key={p.problem}
            className="grid overflow-hidden rounded-2xl border border-border bg-surface shadow-sm md:grid-cols-2"
          >
            <div className="flex gap-4 p-6 sm:p-7">
              <IconTile icon={p.problemIcon} tone="danger" />
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Problem {String(i + 1).padStart(2, "0")}
                </p>
                <h3 className="mt-1 text-base font-semibold">{p.problem}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{p.problemBody}</p>
              </div>
            </div>
            <div className="relative flex gap-4 border-t border-border bg-brand/3 p-6 sm:p-7 md:border-l md:border-t-0">
              <span
                aria-hidden
                className="absolute left-1/2 top-0 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-brand shadow-sm md:left-0 md:top-1/2"
              >
                <ArrowDown className="h-4 w-4 md:hidden" />
                <ArrowRight className="hidden h-4 w-4 md:block" />
              </span>
              <IconTile icon={p.solutionIcon} tone="success" />
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-brand">How we solve it</p>
                <h3 className="mt-1 text-base font-semibold">{p.solution}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{p.solutionBody}</p>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

// --- how it works -------------------------------------------------------------------

export function HowItWorksSection({ trialCredits }: { trialCredits: number | null }) {
  const steps: { icon: LucideIcon; title: string; body: ReactNode }[] = [
    {
      icon: UserPlus,
      title: "Sign up and get approved",
      body: (
        <>
          Create your agency account in a minute. Our team reviews it and adds{" "}
          {trialCredits !== null ? (
            <span className="font-semibold text-foreground tabular-nums">{formatNumber(trialCredits)} free trial credits</span>
          ) : (
            "free trial credits"
          )}{" "}
          when you&apos;re approved.
        </>
      ),
    },
    {
      icon: CodeXml,
      title: "Paste one line of code",
      body: "Copy your snippet from the dashboard into your website. A “Plan with AI” button appears — or share your direct planner link.",
    },
    {
      icon: Inbox,
      title: "Watch leads arrive",
      body: "Follow visitors, AI searches and downloads in your dashboard, and pick up every lead while their trip is still fresh.",
    },
  ];

  return (
    <Section id="how-it-works" labelledBy="how-heading">
      <SectionHeading
        id="how-heading"
        eyebrow="How it works"
        title="Live on your website in three steps"
        description="No developers, no integrations to maintain. If you can edit your website, you can install Plan To Travel."
      />
      <ol className="relative mt-14 grid gap-6 md:grid-cols-3">
        {/* Dashed line joining the three step badges on wide screens. */}
        <span
          aria-hidden
          className="absolute left-[16.66%] right-[16.66%] top-7 hidden border-t-2 border-dashed border-brand/25 md:block"
        />
        {steps.map((step, i) => (
          <li key={step.title} className="relative flex flex-col items-center text-center">
            <span className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-brand text-brand-foreground shadow-lg shadow-brand/25">
              <step.icon className="h-6 w-6" aria-hidden />
              <span className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border-2 border-background bg-foreground text-[11px] font-bold text-background">
                {i + 1}
              </span>
            </span>
            <h3 className="mt-5 text-lg font-semibold">{step.title}</h3>
            <p className="mt-2 max-w-xs text-sm leading-relaxed text-muted">{step.body}</p>
          </li>
        ))}
      </ol>
    </Section>
  );
}

// --- features ---------------------------------------------------------------------------

export function FeaturesSection({ costs }: { costs: PublicPlans["credit_costs"] | null }) {
  const credits = (n: number) => (n === 0 ? "free" : `${formatNumber(n)} ${n === 1 ? "credit" : "credits"}`);
  const freeTabs = costs && costs.flight_search === 0 && costs.hotel_search === 0;

  const features: { icon: LucideIcon; title: string; body: string }[] = [
    {
      icon: Sparkles,
      title: "AI trip planner",
      body: "A chat planner that understands dates, budgets and interests, picks flights and hotels, and writes a weather-aware day-by-day itinerary.",
    },
    {
      icon: Plane,
      title: "Flights & Hotels search tabs",
      body: "Dedicated search tabs let travellers compare flight and hotel options on their own, without starting a chat.",
    },
    {
      icon: Package,
      title: "Packages & marketplace promotion",
      body: "Show your packages in the Packages tab and get them promoted on the marketplace during scheduled date windows.",
    },
    {
      icon: FileDown,
      title: "Itinerary PDFs with lead capture",
      body: "Travellers download their trip as a PDF after sharing their name, email and phone — every download becomes a lead.",
    },
    {
      icon: ChartLine,
      title: "Visitor journeys & analytics",
      body: "A dashboard of visitors, AI searches, downloads, conversion funnel and top destinations, plus every visitor's full timeline.",
    },
    {
      icon: Users,
      title: "Leads CRM",
      body: "A status pipeline from New to Booked, notes, the trips each lead planned, and one-click CSV export.",
    },
    {
      icon: UsersRound,
      title: "Team logins with roles",
      body: "Add colleagues as admins — who manage packages, billing, settings and the team — or as agents who work visitors and leads.",
    },
    {
      icon: Palette,
      title: "Your brand colour & logo",
      body: "The planner shows your agency's name, logo and brand colour, so it feels like part of your own website.",
    },
    {
      icon: Coins,
      title: "Credits-based usage",
      body: costs
        ? `Pay for what travellers use: ${credits(costs.trip_search)} per AI trip search and ${credits(costs.plan_download)} per plan download${
            freeTabs ? "; flight and hotel searches are free." : "."
          }`
        : "Pay for what travellers use — credits are spent on AI trip searches and plan downloads, and they don't expire.",
    },
  ];

  return (
    <Section id="features" labelledBy="features-heading" className="bg-surface/50">
      <SectionHeading
        id="features-heading"
        eyebrow="Features"
        title="Everything you need to convert travellers online"
        description="One widget for your travellers, one dashboard for your team."
      />
      <ul className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((f) => (
          <li
            key={f.title}
            className="group rounded-2xl border border-border bg-surface p-6 shadow-sm transition hover:-translate-y-0.5 hover:border-brand/30 hover:shadow-md"
          >
            <IconTile icon={f.icon} className="transition group-hover:bg-brand group-hover:text-brand-foreground" />
            <h3 className="mt-4 text-base font-semibold">{f.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">{f.body}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// --- install -------------------------------------------------------------------------------

export function InstallSection() {
  const origin = useOrigin();
  return (
    <Section id="install" labelledBy="install-heading">
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div>
          <SectionHeading
            id="install-heading"
            align="left"
            eyebrow="Installation"
            title="One line of code. That's the whole install."
            description="Paste the snippet into any page of your website — before the closing </body> tag is perfect. A floating “Plan with AI” button appears and opens your branded planner."
          />
          <ul className="mt-8 space-y-3.5 text-sm">
            {[
              "Works on any website where you can add a custom HTML snippet.",
              "Your public key only identifies your agency — it's safe to publish.",
              "Your own key is in your dashboard — the planner goes live once your agency is approved.",
            ].map((line) => (
              <li key={line} className="flex items-start gap-2.5">
                <CircleCheck className="mt-0.5 h-4.5 w-4.5 shrink-0 text-success" aria-hidden />
                <span>{line}</span>
              </li>
            ))}
            <li className="flex items-start gap-2.5">
              <Link2 className="mt-0.5 h-4.5 w-4.5 shrink-0 text-brand" aria-hidden />
              <span>
                Prefer a link? Share{" "}
                <code className="rounded-md bg-foreground/5 px-1.5 py-0.5 font-mono text-xs wrap-anywhere">
                  {origin}/?agency=pk_your_key
                </code>{" "}
                or load it in an iframe.
              </span>
            </li>
          </ul>
        </div>

        <div>
          <EmbedSnippet />
          <div className="mt-5 rounded-2xl border border-border bg-surface p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Optional attributes</p>
            <dl className="mt-3 space-y-3">
              {EMBED_OPTIONS.map((o) => (
                <div key={o.name} className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
                  <dt className="shrink-0 sm:w-36">
                    <code className="font-mono text-xs font-semibold text-accent">{o.name}</code>
                  </dt>
                  <dd className="text-sm text-muted">
                    {o.description}{" "}
                    <span className="whitespace-nowrap text-xs">
                      e.g. <code className="font-mono text-foreground/80">&quot;{o.value}&quot;</code>
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </Section>
  );
}

// --- partners --------------------------------------------------------------------------------

/** Placeholder logo slots — swap PLACEHOLDER_PARTNERS for real partner/client
 * names (and real logo images) before this goes live. */
const PLACEHOLDER_PARTNERS = [
  "Partner One",
  "Partner Two",
  "Partner Three",
  "Partner Four",
  "Partner Five",
  "Partner Six",
];

export function PartnersSection() {
  return (
    <Section id="partners" labelledBy="partners-heading">
      <SectionHeading
        id="partners-heading"
        eyebrow="Our partners"
        title="Trusted by agencies and platforms we work with"
        description="Placeholder logos — swap in your real partner and client agencies here."
      />
      <ul className="mt-12 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {PLACEHOLDER_PARTNERS.map((name) => (
          <li
            key={name}
            className="flex h-20 items-center justify-center rounded-2xl border border-dashed border-border bg-surface/50 px-3 text-center text-xs font-medium text-muted"
          >
            {name}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// --- final CTA ------------------------------------------------------------------------------

export function FinalCta({ trialCredits }: { trialCredits: number | null }) {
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
          Ready to turn browsers into booked trips?
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed opacity-90">
          Create your agency account today.{" "}
          {trialCredits !== null && trialCredits > 0
            ? `Once approved, you'll get ${formatNumber(trialCredits)} free credits to try the planner on your own website.`
            : "Once approved, you can add the planner to your website straight away."}
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <ButtonLink href="/signup" size="lg" variant="inverse" trailingIcon={ArrowRight} className="w-full sm:w-auto">
            Create your agency account
          </ButtonLink>
          <ButtonLink href="/login" size="lg" variant="outline-inverse" className="w-full sm:w-auto">
            I already have an account
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}

