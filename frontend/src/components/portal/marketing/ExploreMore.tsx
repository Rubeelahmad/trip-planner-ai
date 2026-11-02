"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Section, SectionHeading } from "@/components/portal/marketing/LandingSections";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export interface ExploreItem {
  /** Id of the section inside, so a link such as /for-agencies#use-cases still lands on it (the row opens itself). */
  id: string;
  title: string;
  hint: string;
  children: ReactNode;
}

/** The secondary sections (audiences, use cases, problems, reliability, installation) folded into closed rows, so the page an
 * agency owner scrolls is about half as long. Nothing is removed: each row opens to the full section. */
export default function ExploreMore({ items }: { items: ExploreItem[] }) {
  const { t } = useLanguage();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function openForHash() {
      const id = window.location.hash.slice(1);
      if (!id) return;
      const el = document.getElementById(id);
      const details = el?.closest("details");
      if (details && root.current?.contains(details)) {
        details.open = true;
        requestAnimationFrame(() => el?.scrollIntoView());
      }
    }
    openForHash();
    window.addEventListener("hashchange", openForHash);
    return () => window.removeEventListener("hashchange", openForHash);
  }, []);

  return (
    <Section id="more" labelledBy="more-heading">
      <SectionHeading id="more-heading" eyebrow={t("forAgencies.more.eyebrow")} title={t("forAgencies.more.title")} description={t("forAgencies.more.description")} />
      <div ref={root} className="mx-auto mt-8 max-w-3xl space-y-3 lg:mt-12">
        {items.map((item) => (
          <details key={item.id} className="group overflow-hidden rounded-2xl border border-border bg-surface shadow-sm open:border-brand/30">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden">
              <span className="min-w-0">
                <span className="block font-semibold">{item.title}</span>
                <span className="mt-0.5 block text-sm text-muted">{item.hint}</span>
              </span>
              <ChevronDown className="h-5 w-5 shrink-0 text-brand transition group-open:rotate-180" aria-hidden />
            </summary>
            <div className="border-t border-border">{item.children}</div>
          </details>
        ))}
      </div>
    </Section>
  );
}
