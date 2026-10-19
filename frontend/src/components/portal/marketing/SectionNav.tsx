"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Section anchor ids, stable across locales — only the labels need
 * translation, so the ids live outside the component and the effect
 * below can depend on this fixed list instead of the translated array. */
const SECTION_IDS = ["whatsapp", "use-cases", "problems", "tour", "how-it-works", "features", "production", "pricing", "faq"] as const;

/** A quick-jump bar that sticks under the header once you've scrolled
 * past the hero — the page now has a dozen sections, so this gives a
 * visitor (or an agency owner skimming for pricing) a way to jump
 * straight there instead of scrolling through everything. Highlights
 * whichever section is currently in view. */
export default function SectionNav() {
  const { t } = useLanguage();
  const LINKS = [
    { id: "whatsapp", label: t("forAgencies.sectionNav.whatsapp") },
    { id: "use-cases", label: t("forAgencies.sectionNav.useCases") },
    { id: "problems", label: t("forAgencies.sectionNav.problems") },
    { id: "tour", label: t("forAgencies.sectionNav.tour") },
    { id: "how-it-works", label: t("forAgencies.sectionNav.howItWorks") },
    { id: "features", label: t("forAgencies.sectionNav.features") },
    { id: "production", label: t("forAgencies.sectionNav.production") },
    { id: "pricing", label: t("forAgencies.sectionNav.pricing") },
    { id: "faq", label: t("forAgencies.sectionNav.faq") },
  ];
  const [active, setActive] = useState<string>(SECTION_IDS[0]);

  useEffect(() => {
    const targets = SECTION_IDS.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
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
      aria-label={t("forAgencies.sectionNav.ariaLabel")}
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
