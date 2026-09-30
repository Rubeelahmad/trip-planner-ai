"use client";

import { useEffect, useRef, useState } from "react";
import { Clock, CodeXml, Radio, ShieldCheck, type LucideIcon } from "lucide-react";
import Reveal from "./Reveal";

interface StatDef {
  icon: LucideIcon;
  value: number;
  prefix?: string;
  suffix: string;
  label: string;
}

const STATS: StatDef[] = [
  { icon: Clock, value: 24, suffix: "/7", label: "The AI planner never sleeps — evenings, weekends, holidays" },
  { icon: CodeXml, value: 1, suffix: " line", label: "of code is all it takes to add it to your website" },
  { icon: ShieldCheck, value: 100, suffix: "%", label: "of leads come from a real interaction — never bought or scraped" },
  { icon: Radio, value: 2, suffix: " channels", label: "website widget and your own WhatsApp Business number" },
];

/** A quick-hit credibility strip right under the hero — counts each number
 * up from 0 once it scrolls into view, so the page feels alive within the
 * first scroll instead of a wall of static text. Every figure here is a
 * true product fact (not a claimed customer result), since there's no
 * real usage data to report yet. */
export default function StatsSection() {
  return (
    <section aria-label="Plan To Travel at a glance" className="px-4 py-14 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Reveal className="grid grid-cols-2 gap-4 rounded-3xl border border-border bg-surface/70 p-6 shadow-sm sm:p-8 lg:grid-cols-4 lg:gap-6">
          {STATS.map((stat, i) => (
            <StatCard key={stat.label} stat={stat} delay={i * 100} />
          ))}
        </Reveal>
      </div>
    </section>
  );
}

function StatCard({ stat, delay }: { stat: StatDef; delay: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // Must start at 0 on BOTH server and client. `window`/`matchMedia` are
  // unavailable during SSR, so branching the initial value on them here
  // would make the server-rendered number ("24") disagree with the
  // client's first render (which could immediately see reduced-motion and
  // want "0" pre-animation) — React's hydration then flags that mismatch.
  const [count, setCount] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Reduced motion or no IntersectionObserver support — jump straight to
    // the final value post-hydration rather than animating. Deliberately
    // the one place this effect calls setState unconditionally in its
    // body: it's the only hydration-safe spot for an environment check
    // that can't live in the initial state (see the comment above).
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      typeof IntersectionObserver === "undefined"
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the required, hydration-safe fallback described above
      setCount(stat.value);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || started.current) return;
        started.current = true;
        observer.disconnect();
        const duration = 900;
        const start = performance.now();
        const tick = (now: number) => {
          const progress = Math.min(1, (now - start) / duration);
          // ease-out-cubic
          const eased = 1 - Math.pow(1 - progress, 3);
          setCount(Math.round(eased * stat.value));
          if (progress < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      { threshold: 0.4 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [stat.value]);

  return (
    <div ref={ref} style={{ transitionDelay: `${delay}ms` }} className="text-center lg:text-left">
      <stat.icon className="mx-auto h-5 w-5 text-brand lg:mx-0" aria-hidden />
      <p className="mt-2 text-3xl font-bold tabular-nums tracking-tight sm:text-4xl">
        {stat.prefix}
        {count}
        {stat.suffix}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-muted sm:text-sm">{stat.label}</p>
    </div>
  );
}
