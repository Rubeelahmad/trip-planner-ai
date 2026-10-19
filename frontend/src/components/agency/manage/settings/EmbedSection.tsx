"use client";

import { useId, useState } from "react";
import clsx from "clsx";
import {
  BedDouble,
  Code2,
  Link2,
  MousePointerClick,
  Package,
  PanelsTopLeft,
  Plane,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { Card, CardHeader, CopyField, Field, Input, Select, Tabs } from "@/components/ui";
import type { Agency } from "@/lib/b2bApi";
import { ExternalLinkButton, htmlAttr, NumberedSteps } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { getSiteUrl } from "@/lib/siteUrl";

type EmbedTab = "button" | "inline" | "links";

const DEFAULT_LABEL = "Plan with AI";

function SnippetBlock({ label, value, previewHref, copyLabel, previewLabel }: { label: string; value: string; previewHref: string; copyLabel: string; previewLabel: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-xs font-semibold text-foreground/80">{label}</span>
        <ExternalLinkButton href={previewHref}>{previewLabel}</ExternalLinkButton>
      </div>
      <CopyField value={value} label={copyLabel} />
    </div>
  );
}

export default function EmbedSection({ agency }: { agency: Agency }) {
  const { t } = useLanguage();
  const LINKS: { path: string; label: string; detail: string; icon: LucideIcon }[] = [
    { path: "/", label: t("settings.embed.linkAiPlanner"), detail: t("settings.embed.linkAiPlannerDetail"), icon: Sparkles },
    { path: "/flights", label: t("nav.flights"), detail: t("settings.embed.linkFlightsDetail"), icon: Plane },
    { path: "/hotels", label: t("nav.hotels"), detail: t("settings.embed.linkHotelsDetail"), icon: BedDouble },
    { path: "/packages", label: t("nav.packages"), detail: t("settings.embed.linkPackagesDetail"), icon: Package },
  ];
  const SCRIPT_OPTIONS: { name: string; value: string; detail: string }[] = [
    { name: "data-agency", value: "required", detail: t("settings.embed.optAgencyDetail") },
    { name: "data-color", value: "#rrggbb", detail: t("settings.embed.optColorDetail") },
    { name: "data-label", value: "text", detail: t("settings.embed.optLabelDetail").replace("{default}", DEFAULT_LABEL) },
    { name: "data-position", value: "right | left", detail: t("settings.embed.optPositionDetail") },
  ];
  const ids = useId();
  const [tab, setTab] = useState<EmbedTab>("button");
  const [label, setLabel] = useState(DEFAULT_LABEL);
  const [position, setPosition] = useState<"right" | "left">("right");

  // The platform's canonical public base URL — not window.location.origin,
  // since this snippet gets pasted onto the agency's OWN website and must
  // always point at the real public domain, never whatever host this
  // dashboard happens to be reached through.
  const origin = getSiteUrl();
  // The human-readable public form (?agy=<slug>) — good branding for
  // anything a traveler actually sees (a shared link, an iframe's own
  // address bar if popped out). embed.js still accepts the old
  // ?agency=<key> form too (it auto-detects by the "pk_" prefix), so
  // embeds copied before this change keep working unchanged.
  const slug = agency.slug;
  const tenantUrl = (path: string) => `${origin}${path}?agy=${encodeURIComponent(slug)}`;
  const plannerUrl = tenantUrl("/");

  const buttonLabel = label.trim() || DEFAULT_LABEL;
  const scriptSnippet =
    `<script src="${origin}/embed.js" data-agency="${htmlAttr(slug)}" data-color="${htmlAttr(agency.brand_color)}" ` +
    `data-label="${htmlAttr(buttonLabel)}"${position === "left" ? ' data-position="left"' : ""} async></script>`;
  const iframeSnippet =
    `<iframe src="${htmlAttr(plannerUrl)}" title="${htmlAttr(`${agency.name} AI trip planner`)}" ` +
    `style="width:100%;height:760px;border:0;border-radius:16px" allow="clipboard-write"></iframe>`;

  return (
    <Card>
      <CardHeader
        icon={Code2}
        title={t("settings.embed.title")}
        description={t("settings.embed.description")}
      />

      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        options={[
          {
            value: "button",
            label: (
              <>
                <MousePointerClick className="h-3.5 w-3.5" /> {t("settings.embed.tabButton")}
                <span
                  className={clsx(
                    "hidden rounded-full px-1.5 py-px text-[10px] font-semibold sm:inline",
                    tab === "button" ? "bg-white/25" : "bg-brand/10 text-brand"
                  )}
                >
                  {t("settings.embed.tabRecommended")}
                </span>
              </>
            ),
          },
          { value: "inline", label: (<><PanelsTopLeft className="h-3.5 w-3.5" /> {t("settings.embed.tabInline")}</>) },
          { value: "links", label: (<><Link2 className="h-3.5 w-3.5" /> {t("settings.embed.tabLinks")}</>) },
        ]}
      />

      {tab === "button" && (
        <div className="space-y-5" role="tabpanel">
          <p className="max-w-2xl text-sm text-muted">
            {t("settings.embed.buttonTabIntro").replace("{label}", buttonLabel)}
          </p>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t("settings.embed.buttonLabelField")} htmlFor={`${ids}-label`} hint={t("settings.embed.buttonLabelHint")}>
              <Input
                id={`${ids}-label`}
                value={label}
                maxLength={40}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={DEFAULT_LABEL}
              />
            </Field>
            <Field label={t("settings.embed.positionLabel")} htmlFor={`${ids}-position`}>
              <Select
                id={`${ids}-position`}
                value={position}
                onChange={(e) => setPosition(e.target.value === "left" ? "left" : "right")}
              >
                <option value="right">{t("settings.embed.bottomRight")}</option>
                <option value="left">{t("settings.embed.bottomLeft")}</option>
              </Select>
            </Field>
            <Field label={t("settings.embed.colorLabel")} hint={t("settings.embed.colorHint")}>
              <div className="flex h-10 items-center gap-2.5 rounded-xl border border-border bg-background px-3">
                <span className="h-5 w-5 rounded-md border border-black/10" style={{ background: agency.brand_color }} />
                <span className="font-mono text-xs">{agency.brand_color}</span>
              </div>
            </Field>
          </div>

          <SnippetBlock label={t("settings.embed.yourSnippet")} value={scriptSnippet} previewHref={plannerUrl} copyLabel={t("settings.embed.copyCode")} previewLabel={t("settings.embed.preview")} />

          <NumberedSteps
            steps={[
              <>{t("settings.embed.step1Copy")}</>,
              <>
                {t("settings.embed.step2Paste")} <code className="font-mono text-[11px]">&lt;/body&gt;</code> {t("settings.embed.step2PasteSuffix")}
              </>,
              <>
                {t("settings.embed.step3Publish").replace("{position}", position)}
              </>,
            ]}
          />

          <div className="rounded-xl border border-border">
            <p className="border-b border-border px-4 py-2.5 text-xs font-semibold">{t("settings.embed.snippetOptionsHeading")}</p>
            <dl className="divide-y divide-border">
              {SCRIPT_OPTIONS.map((opt) => (
                <div key={opt.name} className="grid gap-1 px-4 py-2.5 text-xs sm:grid-cols-[180px_1fr] sm:gap-4">
                  <dt className="font-mono">
                    <span className="text-brand">{opt.name}</span>
                    <span className="text-muted">=&quot;{opt.value}&quot;</span>
                  </dt>
                  <dd className="text-muted">{opt.detail}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}

      {tab === "inline" && (
        <div className="space-y-5" role="tabpanel">
          <p className="max-w-2xl text-sm text-muted">
            {t("settings.embed.inlineIntro")}
          </p>
          <SnippetBlock label={t("settings.embed.yourEmbedCode")} value={iframeSnippet} previewHref={plannerUrl} copyLabel={t("settings.embed.copyCode")} previewLabel={t("settings.embed.preview")} />
          <NumberedSteps
            steps={[
              <>{t("settings.embed.inlineStep1")}</>,
              <>{t("settings.embed.inlineStep2")}</>,
              <>
                {t("settings.embed.inlineStep3")} <code className="font-mono text-[11px]">height:760px</code> {t("settings.embed.inlineStep3Suffix")}
              </>,
            ]}
          />
        </div>
      )}

      {tab === "links" && (
        <div className="space-y-5" role="tabpanel">
          <p className="max-w-2xl text-sm text-muted">
            {t("settings.embed.linksIntro")}
          </p>
          <ul className="space-y-3">
            {LINKS.map((link) => {
              const url = tenantUrl(link.path);
              return (
                <li key={link.path} className="rounded-xl border border-border p-3 sm:p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
                        <link.icon className="h-3.5 w-3.5" />
                      </span>
                      <span className="truncate">{link.label}</span>
                      <span className="hidden truncate text-xs font-normal text-muted sm:inline">· {link.detail}</span>
                    </p>
                    <ExternalLinkButton href={url} iconOnly label={t("settings.embed.previewLinkLabel").replace("{label}", link.label)} />
                  </div>
                  <CopyField value={url} label={t("settings.embed.copyLink")} />
                </li>
              );
            })}
          </ul>
          <NumberedSteps
            steps={[
              <>{t("settings.embed.linksStep1")}</>,
              <>{t("settings.embed.linksStep2")}</>,
              <>{t("settings.embed.linksStep3")}</>,
            ]}
          />
        </div>
      )}
    </Card>
  );
}
