import clsx from "clsx";
import { CheckCheck, MessageCircle, Sparkles, UserRoundCheck } from "lucide-react";

/**
 * A code-built illustration of the AI planner running natively inside
 * WhatsApp on an agency's own connected number: phone frame, the greeting
 * menu, a traveller's reply and the AI's response. Purely decorative —
 * screen readers get a one-line summary. All colours are theme tokens.
 */
export default function WhatsAppMock() {
  return (
    <div className="relative mx-auto w-full max-w-sm lg:max-w-none">
      <p className="sr-only">
        Illustration: a traveller chatting with an agency&apos;s AI planner directly on WhatsApp — the AI greets them
        with a menu, then plans their trip and captures them as a lead.
      </p>

      <div aria-hidden className="relative select-none">
        <div className="absolute -inset-4 -z-10 rounded-[2.5rem] bg-linear-to-br from-success/25 via-brand/15 to-transparent blur-2xl sm:-inset-8" />

        <div className="overflow-hidden rounded-[2rem] border border-border bg-surface shadow-2xl shadow-success/10">
          {/* Phone status/header bar, WhatsApp-green */}
          <div className="flex items-center gap-2.5 bg-[#075E54] px-4 py-3 text-white">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-sm font-bold">
              YA
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold leading-tight">Your Agency</p>
              <p className="text-[10px] leading-tight text-white/70">Business Account · online</p>
            </div>
            <MessageCircle className="h-4 w-4 text-white/70" />
          </div>

          <div className="space-y-2.5 bg-[#0b141a] p-3.5 text-[12px] leading-snug sm:p-4">
            {/* Traveller's first message */}
            <Bubble side="in">Hi! I want to plan a 5 day trip to Bali for 2 people</Bubble>

            {/* AI greeting menu */}
            <Bubble side="out">
              <p>I can help you plan your next trip! Choose an option, or just tell me more.</p>
              <div className="mt-2 space-y-1 border-t border-white/15 pt-2">
                {["Plan with AI", "Search Hotels", "Search Flights"].map((label) => (
                  <p key={label} className="rounded-lg bg-white/10 px-2.5 py-1.5 text-center text-[11px] font-semibold text-[#53bdeb]">
                    {label}
                  </p>
                ))}
              </div>
            </Bubble>

            {/* Traveller taps a button */}
            <Bubble side="in" tick>
              Selected: Plan with AI
            </Bubble>

            {/* AI itinerary reply */}
            <Bubble side="out">
              Great choice! Based on real flights and hotels, I&apos;ve got 3 options ready — from a smart budget pick
              to a luxury villa stay. Want me to send them over?
            </Bubble>
          </div>
        </div>

        <FloatingEvent
          className="-right-8 top-16 sm:-right-12"
          icon={UserRoundCheck}
          tone="success"
          title="New WhatsApp lead"
          detail="Captured automatically — no form"
        />
        <FloatingEvent
          className="-left-8 bottom-10 sm:-left-12"
          icon={Sparkles}
          tone="brand"
          title="AI proposal sent"
          detail="Budget · Comfort · Premium"
        />
      </div>
    </div>
  );
}

function Bubble({ side, tick, children }: { side: "in" | "out"; tick?: boolean; children: React.ReactNode }) {
  const isOut = side === "out";
  return (
    <div className={clsx("flex", isOut ? "justify-end" : "justify-start")}>
      <div
        className={clsx(
          "max-w-[82%] rounded-lg px-2.5 py-2 text-white shadow-sm",
          isOut ? "rounded-tr-none bg-[#005c4b]" : "rounded-tl-none bg-[#202c33]"
        )}
      >
        {children}
        {tick && (
          <span className="mt-1 flex justify-end">
            <CheckCheck className="h-3 w-3 text-[#53bdeb]" />
          </span>
        )}
      </div>
    </div>
  );
}

function FloatingEvent({
  className,
  icon: Icon,
  tone,
  title,
  detail,
}: {
  className: string;
  icon: typeof Sparkles;
  tone: "brand" | "success";
  title: string;
  detail: string;
}) {
  return (
    <div
      className={clsx(
        "absolute hidden items-center gap-2.5 rounded-2xl border border-border bg-surface/95 py-2.5 pl-2.5 pr-4 shadow-xl backdrop-blur xl:flex",
        className
      )}
    >
      <span
        className={clsx(
          "flex h-8 w-8 items-center justify-center rounded-xl",
          tone === "brand" ? "bg-brand/10 text-brand" : "bg-success/12 text-success"
        )}
      >
        <Icon className="h-4 w-4" />
      </span>
      <div>
        <p className="text-[11px] font-semibold leading-tight">{title}</p>
        <p className="mt-0.5 text-[10px] leading-tight text-muted">{detail}</p>
      </div>
    </div>
  );
}
