"use client";

import { useId, useState, type ReactNode } from "react";
import clsx from "clsx";
import { ChevronDown } from "lucide-react";

export interface FaqItem {
  question: string;
  answer: ReactNode;
}

/** Accessible accordion: real buttons with aria-expanded/aria-controls,
 * collapsed answers are inert (out of the tab order and a11y tree). */
export default function Faq({ items, defaultOpen = 0 }: { items: FaqItem[]; defaultOpen?: number | null }) {
  const baseId = useId();
  const [open, setOpen] = useState<number | null>(defaultOpen);

  return (
    <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
      {items.map((item, i) => {
        const isOpen = open === i;
        const buttonId = `${baseId}-q${i}`;
        const panelId = `${baseId}-a${i}`;
        return (
          <div key={item.question}>
            <h3>
              <button
                id={buttonId}
                type="button"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => setOpen(isOpen ? null : i)}
                className={clsx(
                  "flex w-full items-center justify-between gap-4 px-5 py-4 text-left text-[15px] font-semibold transition sm:px-6 sm:py-5",
                  "hover:bg-foreground/3 focus-visible:bg-foreground/3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/40",
                  isOpen && "text-brand"
                )}
              >
                {item.question}
                <span
                  className={clsx(
                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition",
                    isOpen ? "rotate-180 border-brand/30 bg-brand/10 text-brand" : "border-border text-muted"
                  )}
                  aria-hidden
                >
                  <ChevronDown className="h-4 w-4" />
                </span>
              </button>
            </h3>
            <div
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              inert={!isOpen}
              className={clsx(
                "grid transition-[grid-template-rows] duration-200 ease-out",
                isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
              )}
            >
              <div className="overflow-hidden">
                <div className="px-5 pb-5 text-sm leading-relaxed text-muted sm:px-6 sm:pb-6">{item.answer}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
