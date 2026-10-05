"use client";

import { BedDouble, Package, Plane, Send, Sparkles } from "lucide-react";
import { ImageWithFallback } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** rgba() from a #rrggbb colour — for tints of the agency's chosen colour. */
export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return `rgba(214, 19, 108, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** WCAG contrast ratio of white text on the given colour. */
export function contrastWithWhite(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 21;
  const n = parseInt(m[1], 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  return 1.05 / (lum + 0.05);
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join("") || "A"
  );
}

/** A faithful miniature of the traveller-facing widget in the chosen colour. */
export default function BrandPreview({
  name,
  color,
  logoUrl,
  host,
}: {
  name: string;
  color: string;
  logoUrl: string | null;
  host: string | null;
}) {
  const { t } = useLanguage();
  const TABS = [
    { label: t("nav.planWithAi"), icon: Sparkles },
    { label: t("nav.flights"), icon: Plane },
    { label: t("nav.hotels"), icon: BedDouble },
    { label: t("nav.packages"), icon: Package },
  ];
  const displayName = name.trim() || t("settings.branding.previewYourAgency");
  const mark = (
    <span
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
      style={{ background: color }}
    >
      {initials(displayName)}
    </span>
  );

  return (
    <div>
      <div className="overflow-hidden rounded-2xl border border-border bg-background shadow-sm" aria-hidden>
        {/* browser chrome */}
        <div className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2">
          <span className="flex gap-1">
            <span className="h-2 w-2 rounded-full bg-foreground/15" />
            <span className="h-2 w-2 rounded-full bg-foreground/15" />
            <span className="h-2 w-2 rounded-full bg-foreground/15" />
          </span>
          <span className="min-w-0 flex-1 truncate rounded-md bg-background px-2 py-0.5 text-center text-[10px] text-muted">
            {host ?? t("settings.branding.previewYourWebsite")}
          </span>
        </div>

        {/* the host website with the widget panel open over it */}
        <div className="relative h-[400px] overflow-hidden">
          <div className="space-y-2.5 p-4 opacity-70">
            <div className="h-3 w-24 rounded bg-foreground/10" />
            <div className="h-20 rounded-xl bg-foreground/6" />
            <div className="h-2 w-3/5 rounded bg-foreground/8" />
            <div className="h-2 w-2/5 rounded bg-foreground/8" />
          </div>

          <div className="absolute inset-x-3 bottom-16 top-3 flex flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xl sm:left-10">
            <div className="flex items-center gap-2.5 border-b border-border px-3 py-2.5">
              {logoUrl ? (
                <ImageWithFallback
                  src={logoUrl}
                  className="h-8 w-8 shrink-0 rounded-lg border border-border bg-surface object-contain"
                  fallback={mark}
                />
              ) : (
                mark
              )}
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold leading-none">{displayName}</p>
                <p className="mt-1 text-[10px] leading-none text-muted">{t("settings.branding.previewAiTravelPlanner")}</p>
              </div>
            </div>
            <div className="flex gap-1 overflow-hidden border-b border-border/70 px-2 py-1.5">
              {TABS.map((tab, i) => (
                <span
                  key={tab.label}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold"
                  style={i === 0 ? { background: color, color: "#fff" } : undefined}
                >
                  <tab.icon className={i === 0 ? "h-3 w-3" : "h-3 w-3 text-muted"} />
                  <span className={i === 0 ? undefined : "text-muted"}>{tab.label}</span>
                </span>
              ))}
            </div>
            <div className="flex flex-1 flex-col justify-end gap-2 p-3">
              <div className="max-w-[80%] space-y-1.5 rounded-2xl rounded-bl-md bg-foreground/5 p-2.5">
                <div className="h-1.5 w-32 rounded bg-foreground/15" />
                <div className="h-1.5 w-24 rounded bg-foreground/15" />
              </div>
              <div
                className="ml-auto max-w-[75%] space-y-1.5 rounded-2xl rounded-br-md p-2.5"
                style={{ background: color }}
              >
                <div className="h-1.5 w-28 rounded bg-white/70" />
                <div className="h-1.5 w-16 rounded bg-white/70" />
              </div>
              <div className="mt-1 flex items-center gap-2 rounded-xl border border-border bg-background py-1.5 pl-3 pr-1.5">
                <div className="h-1.5 flex-1 rounded bg-foreground/10" />
                <span
                  className="flex h-6 w-6 items-center justify-center rounded-lg text-white"
                  style={{ background: color }}
                >
                  <Send className="h-3 w-3" />
                </span>
              </div>
            </div>
          </div>

          {/* the floating launcher from embed.js */}
          <span
            className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold text-white shadow-lg"
            style={{ background: color, boxShadow: `0 10px 24px ${hexToRgba(color, 0.35)}` }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("nav.planWithAi")}
          </span>
        </div>
      </div>
      <p className="mt-2 text-center text-[11px] text-muted">{t("settings.branding.livePreviewCaption")}</p>
    </div>
  );
}
