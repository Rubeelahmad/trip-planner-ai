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

type EmbedTab = "button" | "inline" | "links";

const DEFAULT_LABEL = "Plan with AI";

const LINKS: { path: string; label: string; detail: string; icon: LucideIcon }[] = [
  { path: "/", label: "AI trip planner", detail: "Chat with your AI planner", icon: Sparkles },
  { path: "/flights", label: "Flights", detail: "Flight search tab", icon: Plane },
  { path: "/hotels", label: "Hotels", detail: "Hotel search tab", icon: BedDouble },
  { path: "/packages", label: "Packages", detail: "Your approved packages", icon: Package },
];

const SCRIPT_OPTIONS: { name: string; value: string; detail: string }[] = [
  { name: "data-agency", value: "required", detail: "Your public key — identifies your planner." },
  { name: "data-color", value: "#rrggbb", detail: "Button colour. Missing or invalid values fall back to Plan To Travel pink." },
  { name: "data-label", value: "text", detail: `Button text. Defaults to “${DEFAULT_LABEL}”.` },
  { name: "data-position", value: "right | left", detail: "Which bottom corner the button sits in. Defaults to right." },
];

function SnippetBlock({ label, value, previewHref }: { label: string; value: string; previewHref: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-xs font-semibold text-foreground/80">{label}</span>
        <ExternalLinkButton href={previewHref}>Preview</ExternalLinkButton>
      </div>
      <CopyField value={value} label="Copy code" />
    </div>
  );
}

export default function EmbedSection({ agency }: { agency: Agency }) {
  const ids = useId();
  const [tab, setTab] = useState<EmbedTab>("button");
  const [label, setLabel] = useState(DEFAULT_LABEL);
  const [position, setPosition] = useState<"right" | "left">("right");

  // DashboardShell only renders pages client-side, after auth resolves.
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const key = agency.public_key;
  const tenantUrl = (path: string) => `${origin}${path}?agency=${encodeURIComponent(key)}`;
  const plannerUrl = tenantUrl("/");

  const buttonLabel = label.trim() || DEFAULT_LABEL;
  const scriptSnippet =
    `<script src="${origin}/embed.js" data-agency="${htmlAttr(key)}" data-color="${htmlAttr(agency.brand_color)}" ` +
    `data-label="${htmlAttr(buttonLabel)}"${position === "left" ? ' data-position="left"' : ""} async></script>`;
  const iframeSnippet =
    `<iframe src="${htmlAttr(plannerUrl)}" title="${htmlAttr(`${agency.name} AI trip planner`)}" ` +
    `style="width:100%;height:760px;border:0;border-radius:16px" allow="clipboard-write"></iframe>`;

  return (
    <Card>
      <CardHeader
        icon={Code2}
        title="Add the AI planner to your website"
        description="Pick how travellers reach your branded planner. Every option uses your public key, so all visits, searches and leads land in this dashboard."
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
                <MousePointerClick className="h-3.5 w-3.5" /> Floating button
                <span
                  className={clsx(
                    "hidden rounded-full px-1.5 py-px text-[10px] font-semibold sm:inline",
                    tab === "button" ? "bg-white/25" : "bg-brand/10 text-brand"
                  )}
                >
                  Recommended
                </span>
              </>
            ),
          },
          { value: "inline", label: (<><PanelsTopLeft className="h-3.5 w-3.5" /> Inline embed</>) },
          { value: "links", label: (<><Link2 className="h-3.5 w-3.5" /> Direct links</>) },
        ]}
      />

      {tab === "button" && (
        <div className="space-y-5" role="tabpanel">
          <p className="max-w-2xl text-sm text-muted">
            Adds a “{buttonLabel}” button to the bottom corner of every page. Travellers tap it to open your planner —
            with the Flights, Hotels and Packages tabs — in a panel over your site, full-screen on phones.
          </p>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Button label" htmlFor={`${ids}-label`} hint="Keep it short — two or three words.">
              <Input
                id={`${ids}-label`}
                value={label}
                maxLength={40}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={DEFAULT_LABEL}
              />
            </Field>
            <Field label="Position" htmlFor={`${ids}-position`}>
              <Select
                id={`${ids}-position`}
                value={position}
                onChange={(e) => setPosition(e.target.value === "left" ? "left" : "right")}
              >
                <option value="right">Bottom right</option>
                <option value="left">Bottom left</option>
              </Select>
            </Field>
            <Field label="Colour" hint="From your branding below.">
              <div className="flex h-10 items-center gap-2.5 rounded-xl border border-border bg-background px-3">
                <span className="h-5 w-5 rounded-md border border-black/10" style={{ background: agency.brand_color }} />
                <span className="font-mono text-xs">{agency.brand_color}</span>
              </div>
            </Field>
          </div>

          <SnippetBlock label="Your snippet" value={scriptSnippet} previewHref={plannerUrl} />

          <NumberedSteps
            steps={[
              <>Copy the snippet above.</>,
              <>
                Paste it just before the closing <code className="font-mono text-[11px]">&lt;/body&gt;</code> tag — or
                in your site builder&apos;s &ldquo;custom code&rdquo; / footer scripts setting — so it loads on every page.
              </>,
              <>
                Publish your site. The button appears in the bottom-{position} corner and opens your planner in a panel.
              </>,
            ]}
          />

          <div className="rounded-xl border border-border">
            <p className="border-b border-border px-4 py-2.5 text-xs font-semibold">Snippet options</p>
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
            Shows the full planner inside one of your pages — ideal for a dedicated &ldquo;Plan your trip&rdquo; page. It
            adapts to the width of the space you give it.
          </p>
          <SnippetBlock label="Your embed code" value={iframeSnippet} previewHref={plannerUrl} />
          <NumberedSteps
            steps={[
              <>Copy the embed code above.</>,
              <>On the page where the planner should appear, add an HTML or &ldquo;embed&rdquo; block and paste the code.</>,
              <>
                Publish. Need more or less room? Change <code className="font-mono text-[11px]">height:760px</code> in the
                code.
              </>,
            ]}
          />
        </div>
      )}

      {tab === "links" && (
        <div className="space-y-5" role="tabpanel">
          <p className="max-w-2xl text-sm text-muted">
            Share these links in emails, social bios, WhatsApp chats or QR codes. Each one opens your branded planner on
            that tab.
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
                    <ExternalLinkButton href={url} iconOnly label={`Preview ${link.label} link`} />
                  </div>
                  <CopyField value={url} label="Copy link" />
                </li>
              );
            })}
          </ul>
          <NumberedSteps
            steps={[
              <>Pick the tab you want travellers to land on.</>,
              <>Copy its link and paste it into your email, post, bio or WhatsApp message.</>,
              <>Visitors, searches and leads from these links show up in this dashboard, just like your website traffic.</>,
            ]}
          />
        </div>
      )}
    </Card>
  );
}
