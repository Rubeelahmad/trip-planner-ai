"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";

const LINKS = [
  { id: "problems", label: "Problems we solve" },
  { id: "tour", label: "Product tour" },
  { id: "how-it-works", label: "How it works" },
  { id: "features", label: "Features" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "pricing", label: "Pricing" },
  { id: "faq", label: "FAQ" },
];

/** A quick-jump bar that sticks under the header once you've scrolled
 * past the hero — the page now has a dozen sections, so this gives a
 * visitor (or an agency owner skimming for pricing) a way to jump
 * straight there instead of scrolling through everything. Highlights
 * whichever section is currently in view. */
export default function SectionNav() {
  const [active, setActive] = useState(LINKS[0].id);

  useEffect(() => {
    const targets = LINKS.map((l) => document.getElementById(l.id)).filter((el): el is HTMLElement => el !== null);
    if (typeof IntersectionObserver === "undefined" || targets.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting);
        if (visible.length > 0) {
          // Topmost visible section wins when several are partially on screen.
          const top = visible.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
          setActive(top.target.id);
        }
      },
      { rootMargin: "-15% 0px -70% 0px", threshold: 0 }
    );
    targets.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  return (
    <nav
      aria-label="Jump to section"
      className="sticky top-16 z-20 hidden border-b border-border bg-background/90 backdrop-blur-md sm:block"
    >
      <div className="mx-auto flex max-w-6xl items-center gap-1 overflow-x-auto px-4 py-2 sm:px-6">
        {LINKS.map((link) => {
          const isActive = link.id === active;
          return (
            <a
              key={link.id}
              href={`#${link.id}`}
              aria-current={isActive || undefined}
              className={clsx(
                "shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition",
                isActive ? "bg-brand/10 text-brand" : "text-muted hover:bg-foreground/5 hover:text-foreground"
              )}
            >
              {link.label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
