"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, Quote, Star } from "lucide-react";
import { Section, SectionHeading } from "./LandingSections";
import Reveal from "./Reveal";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

interface Testimonial {
  quote: string;
  name: string;
  role: string;
}

/** Placeholder content, same convention as PartnersSection's
 * PLACEHOLDER_PARTNERS — swap for real agency feedback once you have it.
 * Never present fabricated quotes as genuine customer testimonials. */
const PLACEHOLDER_TESTIMONIALS: Testimonial[] = [
  {
    quote:
      "Sample quote — swap in a real agency's feedback here. E.g. how much faster quotes went out, or how many more leads came in after adding the planner.",
    name: "Agency name",
    role: "Owner / Manager",
  },
  {
    quote:
      "Sample quote — a second placeholder so the slider has something to rotate through. Replace both before this section goes live.",
    name: "Agency name",
    role: "Sales lead",
  },
  {
    quote:
      "Sample quote — a third placeholder. Real quotes about response time, WhatsApp automation or lead quality work well here.",
    name: "Agency name",
    role: "Owner / Manager",
  },
];

export default function TestimonialsSection() {
  const { t } = useLanguage();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % PLACEHOLDER_TESTIMONIALS.length), 5000);
    return () => clearInterval(id);
  }, [paused]);

  const testimonial = PLACEHOLDER_TESTIMONIALS[index];
  const go = (delta: number) => setIndex((i) => (i + delta + PLACEHOLDER_TESTIMONIALS.length) % PLACEHOLDER_TESTIMONIALS.length);

  return (
    <Section id="testimonials" labelledBy="testimonials-heading" className="bg-surface/50">
      <SectionHeading
        id="testimonials-heading"
        eyebrow={t("forAgencies.testimonials.eyebrow")}
        title={t("forAgencies.testimonials.title")}
        description={t("forAgencies.testimonials.description")}
      />

      <Reveal
        className="relative mx-auto mt-12 max-w-3xl"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
      >
        <div
          role="region"
          aria-roledescription="carousel"
          aria-label={t("forAgencies.testimonials.ariaLabel")}
          className="relative overflow-hidden rounded-3xl border border-dashed border-brand/30 bg-surface p-8 shadow-sm sm:p-10"
        >
          <Quote className="h-8 w-8 text-brand/25" aria-hidden />
          <div key={index} className="fade-slide-in mt-3">
            <div className="flex gap-0.5 text-accent" aria-hidden>
              {Array.from({ length: 5 }).map((_, i) => (
                <Star key={i} className="h-3.5 w-3.5 fill-current" />
              ))}
            </div>
            <p className="mt-4 text-lg leading-relaxed text-foreground/90">&ldquo;{testimonial.quote}&rdquo;</p>
            <div className="mt-5 flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand/10 text-sm font-bold text-brand">
                {testimonial.name
                  .split(" ")
                  .map((w) => w[0])
                  .join("")
                  .slice(0, 2)}
              </span>
              <div>
                <p className="text-sm font-semibold">{testimonial.name}</p>
                <p className="text-xs text-muted">{testimonial.role}</p>
              </div>
            </div>
          </div>

          <div className="mt-7 flex items-center justify-between">
            <div className="flex gap-1.5">
              {PLACEHOLDER_TESTIMONIALS.map((item, i) => (
                <button
                  key={item.name + i}
                  onClick={() => setIndex(i)}
                  aria-label={t("forAgencies.testimonials.showTestimonial").replace("{n}", String(i + 1))}
                  aria-current={i === index || undefined}
                  className={clsx("h-1.5 rounded-full transition-all", i === index ? "w-6 bg-brand" : "w-1.5 bg-border")}
                />
              ))}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => go(-1)}
                aria-label={t("forAgencies.testimonials.previousTestimonial")}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand/40 hover:text-brand"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                onClick={() => go(1)}
                aria-label={t("forAgencies.testimonials.nextTestimonial")}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted transition hover:border-brand/40 hover:text-brand"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </Reveal>
    </Section>
  );
}
