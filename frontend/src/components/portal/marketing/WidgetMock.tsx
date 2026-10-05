import clsx from "clsx";
import { Bot, CloudSun, FileDown, Lock, Plane, Sparkles, Sun, UserPlus, X } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/**
 * A code-built illustration of the "Plan with AI" widget running on an
 * agency's website: browser frame, a faux site behind, the open planner
 * panel (chat, a flight option, a day-by-day itinerary) and the floating
 * launcher. Purely decorative — screen readers get a one-line summary.
 * All colours are theme tokens, so it follows light/dark mode.
 */
export default function WidgetMock() {
  const { t } = useLanguage();
  return (
    <div className="relative mx-auto w-full max-w-xl lg:max-w-none">
      <p className="sr-only">{t("forAgencies.widgetMock.srDescription")}</p>

      <div aria-hidden className="relative select-none">
        {/* Soft brand glow behind the frame. */}
        <div className="absolute -inset-4 -z-10 rounded-[2.5rem] bg-linear-to-br from-brand/25 via-accent/15 to-transparent blur-2xl sm:-inset-8" />

        <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl shadow-brand/10">
          {/* Browser chrome */}
          <div className="flex items-center gap-3 border-b border-border bg-background/80 px-3.5 py-2.5">
            <div className="flex gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-danger/60" />
              <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
              <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] text-muted">
              <Lock className="h-3 w-3 shrink-0" />
              <span className="truncate">{t("forAgencies.widgetMock.addressBar")}</span>
            </div>
          </div>

          {/* Viewport */}
          <div className="relative h-[470px] overflow-hidden bg-background sm:h-[510px]">
            <FauxAgencySite />
            <PlannerPanel />
            {/* Floating launcher, as added by embed.js */}
            <div className="absolute bottom-3.5 right-3 inline-flex items-center gap-1.5 rounded-full bg-brand px-3.5 py-2 text-[11px] font-semibold text-brand-foreground shadow-lg shadow-brand/30 sm:right-5">
              <Sparkles className="h-3.5 w-3.5" />
              {t("nav.planWithAi")}
            </div>
          </div>
        </div>

        {/* Dashboard events floating beside the frame on wide screens. */}
        <FloatingEvent
          className="-left-10 top-28"
          icon={Sparkles}
          tone="brand"
          title={t("forAgencies.widgetMock.searchedWithAi")}
          detail={t("forAgencies.widgetMock.lisbonFor2")}
        />
        <FloatingEvent
          className="-left-6 bottom-24"
          icon={UserPlus}
          tone="success"
          title={t("forAgencies.widgetMock.newLeadCaptured")}
          detail={t("forAgencies.widgetMock.downloadedPlanPdf")}
        />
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

/** Skeleton shapes suggesting an ordinary agency homepage. */
function FauxAgencySite() {
  return (
    <div className="p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="h-6 w-6 rounded-lg bg-accent/60" />
          <span className="h-2.5 w-20 rounded-full bg-foreground/15" />
        </div>
        <div className="hidden gap-3 sm:flex">
          <span className="h-2 w-10 rounded-full bg-foreground/10" />
          <span className="h-2 w-10 rounded-full bg-foreground/10" />
          <span className="h-2 w-10 rounded-full bg-foreground/10" />
        </div>
      </div>
      <div className="mt-5 rounded-2xl bg-linear-to-br from-accent/30 via-brand/15 to-transparent p-5 sm:p-6">
        <span className="block h-3.5 w-3/5 rounded-full bg-foreground/20" />
        <span className="mt-2.5 block h-3.5 w-2/5 rounded-full bg-foreground/20" />
        <span className="mt-4 block h-2 w-4/5 rounded-full bg-foreground/10" />
        <span className="mt-2 block h-2 w-3/5 rounded-full bg-foreground/10" />
        <span className="mt-5 block h-7 w-24 rounded-lg bg-foreground/15" />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-border bg-surface p-2">
            <span className="block h-14 rounded-lg bg-foreground/6" />
            <span className="mt-2 block h-2 w-4/5 rounded-full bg-foreground/10" />
            <span className="mt-1.5 block h-2 w-1/2 rounded-full bg-foreground/8" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The open planner panel. */
function PlannerPanel() {
  const { t } = useLanguage();
  const DAYS = [
    { day: 1, title: t("forAgencies.widgetMock.day1Title"), icon: Sun, temp: "24°" },
    { day: 2, title: t("forAgencies.widgetMock.day2Title"), icon: CloudSun, temp: "21°" },
    { day: 3, title: t("forAgencies.widgetMock.day3Title"), icon: Sun, temp: "25°" },
  ];
  return (
    <div className="absolute bottom-16 left-3 right-3 overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl sm:left-auto sm:right-5 sm:w-[340px]">
      {/* Panel header in the agency's brand colour */}
      <div className="bg-brand px-3.5 pb-2.5 pt-3 text-brand-foreground">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-foreground/20 text-[10px] font-bold">
            YA
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold leading-tight">{t("forAgencies.widgetMock.yourAgency")}</p>
            <p className="text-[10px] leading-tight opacity-80">{t("settings.branding.previewAiTravelPlanner")}</p>
          </div>
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-foreground/15">
            <X className="h-3 w-3" />
          </span>
        </div>
        <div className="mt-2.5 flex gap-1 text-[10px] font-semibold">
          <span className="rounded-md bg-brand-foreground/20 px-2 py-0.5">{t("nav.planWithAi")}</span>
          <span className="rounded-md px-2 py-0.5 opacity-75">{t("nav.flights")}</span>
          <span className="rounded-md px-2 py-0.5 opacity-75">{t("nav.hotels")}</span>
          <span className="rounded-md px-2 py-0.5 opacity-75">{t("nav.packages")}</span>
        </div>
      </div>

      <div className="space-y-2.5 p-3 text-[11px] leading-snug">
        {/* Traveller */}
        <div className="flex justify-end">
          <p className="max-w-[85%] rounded-2xl rounded-br-md bg-brand px-3 py-2 text-brand-foreground">
            {t("forAgencies.widgetMock.travelerMessage")}
          </p>
        </div>

        {/* Planner */}
        <div className="flex gap-2">
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent">
            <Bot className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <p className="rounded-2xl rounded-tl-md border border-border bg-background px-3 py-2">
              {t("forAgencies.widgetMock.plannerMessage")}
            </p>

            {/* Flight option */}
            <div className="rounded-xl border border-border bg-surface p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full border border-success/30 bg-success/10 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-success">
                  {t("results.labelCheapest")}
                </span>
                <span className="text-[10px] text-muted">{t("forAgencies.widgetMock.roundTripOneStop")}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="font-semibold">DXB</span>
                <span className="relative h-px flex-1 bg-border">
                  <Plane className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 bg-surface text-brand" />
                </span>
                <span className="font-semibold">LIS</span>
                <span className="ml-1 text-xs font-bold tabular-nums">USD 612</span>
              </div>
            </div>

            {/* Itinerary */}
            <div className="rounded-xl border border-border bg-surface p-2.5">
              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                {t("forAgencies.widgetMock.yourItinerary")}
              </p>
              <ul className="space-y-1.5">
                {DAYS.map((d) => (
                  <li key={d.day} className="flex items-center gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-brand/10 text-[9px] font-bold text-brand">
                      {d.day}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{d.title}</span>
                    <span className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted">
                      <d.icon className="h-3 w-3 text-accent" />
                      {d.temp}
                    </span>
                  </li>
                ))}
              </ul>
              <span className="mt-2 inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[10px] font-medium text-muted">
                <FileDown className="h-3 w-3" />
                {t("approval.downloadPdf")}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
