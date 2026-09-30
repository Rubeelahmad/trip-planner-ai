"use client";

import { useEffect, useRef, useState, type ElementType } from "react";
import clsx from "clsx";

/** Fades + slides its children in the first time they scroll into view
 * (or immediately, if already on screen at mount — e.g. the hero). Used
 * throughout the agency landing page so sections feel alive on scroll
 * instead of the whole page just being "there". No-ops (renders visible,
 * no transition) when IntersectionObserver isn't available, and honours
 * prefers-reduced-motion via the `motion-reduce:` classes below. */
export default function Reveal({
  children,
  className,
  delay = 0,
  as = "div",
  ...rest
}: {
  children: React.ReactNode;
  className?: string;
  /** Stagger multiple Reveal siblings by passing an increasing delay (ms). */
  delay?: number;
  as?: "div" | "li" | "ul";
} & React.HTMLAttributes<HTMLDivElement>) {
  // Widened to plain HTMLElement (rather than an impossible intersection of
  // every tag `as` could be) since the polymorphic `Tag` below can't be
  // statically matched to one specific element type.
  const ref = useRef<HTMLElement>(null);
  // Must start `false` on BOTH server and client — `typeof
  // IntersectionObserver === "undefined"` differs between them (there's no
  // DOM at all during SSR, so it's always "undefined" server-side even in
  // a modern browser), and branching the initial state on that mismatches
  // the server-rendered className against the client's first render,
  // which React's hydration then flags as an error.
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // No IntersectionObserver support (old browser) — this call is the
    // exception to "don't setState synchronously in an effect body": it's
    // the only place this can safely happen post-hydration, since the
    // initial state above has to stay environment-independent.
    if (typeof IntersectionObserver === "undefined") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the required, hydration-safe fallback described above
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15, rootMargin: "0px 0px -60px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // `as` picks the DOM tag dynamically — JSX (rather than createElement)
  // is what the react-hooks/refs lint rule recognizes as safe ref usage.
  const Tag = as as ElementType;
  return (
    <Tag
      ref={ref}
      style={delay ? { transitionDelay: `${delay}ms` } : undefined}
      className={clsx(
        "transition-[opacity,transform] duration-700 ease-out motion-reduce:transition-none motion-reduce:transform-none",
        visible ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0",
        className
      )}
      {...rest}
    >
      {children}
    </Tag>
  );
}
