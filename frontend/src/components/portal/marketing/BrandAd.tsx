"use client";

import { Yellowtail } from "next/font/google";
import clsx from "clsx";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const script = Yellowtail({ subsets: ["latin"], weight: "400", display: "swap" });

const PINK = "#e9185a";

/** The "Your Brand. Your Website. Your Travel Business." ad: white card, faint pink world map, a dashed route to a
 * plane, three script lines and the "Powered by Plan To Travel" line. Drawn in HTML/SVG (not the screenshot) so it is
 * sharp at any size; the map is the screenshot's own faint tint, extracted to a transparent PNG. */
export default function BrandAd({ className }: { className?: string }) {
  const { t, locale } = useLanguage();
  const arabic = locale === "ar";
  const lines = [t("audience.ad.line1"), t("audience.ad.line2"), t("audience.ad.line3")];
  return (
    <figure
      className={clsx(
        "relative isolate flex aspect-201/439 w-full max-w-60 flex-col justify-end overflow-hidden rounded-3xl bg-white px-5 pb-7 text-[#1c2431] shadow-2xl ring-1 ring-black/5",
        className
      )}
    >
      <div
        aria-hidden
        className="absolute inset-x-0 top-0 -z-10 h-[62%] bg-cover bg-top bg-no-repeat"
        style={{ backgroundImage: "url(/brand/ad-map.png)", maskImage: "linear-gradient(to bottom, #000 72%, transparent)" }}
      />
      <svg aria-hidden viewBox="0 0 200 130" className="absolute inset-x-0 top-0 -z-10 h-[30%] w-full" fill="none">
        <path d="M6 96C40 58 70 118 108 78S160 34 176 28" stroke={PINK} strokeWidth="1.4" strokeDasharray="3 4" strokeLinecap="round" />
        <path
          transform="translate(172 8) scale(1.05)"
          fill={PINK}
          d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"
        />
      </svg>

      <blockquote className={clsx("space-y-0.5 leading-tight", arabic ? "text-lg font-bold" : `${script.className} -rotate-3 text-[1.32rem]`)} style={{ color: PINK }}>
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </blockquote>
      <svg aria-hidden viewBox="0 0 160 10" className="mt-1 h-2.5 w-36 -rotate-3" fill="none">
        <path d="M2 6C40 2 100 3 158 5" stroke={PINK} strokeWidth="2" strokeLinecap="round" />
      </svg>
      <figcaption className="mt-5 text-center text-[9px] font-semibold uppercase leading-relaxed tracking-[0.3em]">
        {t("audience.ad.poweredBy")}
        <br />
        Plan to Travel
      </figcaption>
    </figure>
  );
}
