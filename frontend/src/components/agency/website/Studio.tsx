"use client";

import { useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Check, ExternalLink, Eye, Globe, Plus, Rocket, Save, Trash2, Undo2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, ErrorNotice, Field, Input, Notice, PageHeader, Select, Skeleton, Tabs } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ColorInput, ImageInput, NumberInput, SelectInput, SwitchInput, TextInput, humanize } from "@/components/agency/website/fields";
import SectionList from "@/components/agency/website/SectionList";
import { useApi } from "@/lib/useApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { siteApi, type SiteConfig, type SiteCustomPage, type SiteNavItem, type StudioState } from "@/lib/b2bApi";

type Tab = "identity" | "brand" | "theme" | "home" | "navigation" | "footer" | "pages" | "seo" | "policies" | "publish" | "domain";

const SOCIALS = ["facebook", "instagram", "x", "linkedin", "youtube", "tiktok", "pinterest"] as const;
const BUILTIN = ["plan", "flights", "hotels", "packages", "popular"] as const;
const LIST = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);

function Grid({ children, cols = 2 }: { children: React.ReactNode; cols?: 2 | 3 }) {
  return <div className={`grid gap-4 ${cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>{children}</div>;
}

function errMessage(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

export default function Studio() {
  const { t } = useLanguage();
  const { data, error, reload, setData } = useApi(() => siteApi.get(), []);
  const [draft, setDraft] = useState<SiteConfig | null>(null);
  const [tab, setTab] = useState<Tab>("identity");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) return <div className="space-y-4"><Skeleton className="h-12 w-72" /><Skeleton className="h-96" /></div>;

  const cfg: SiteConfig = draft ?? data.draft;
  const dirty = draft !== null;
  const ent = data.entitlements;
  const edit = (fn: (c: SiteConfig) => void) => {
    const next = structuredClone(draft ?? data.draft);
    fn(next);
    setDraft(next);
  };
  // Mutating calls return only the changing parts (draft, versions, pages, domain, warnings); the static parts
  // (fonts, colour keys, section schema, presets…) stay from the first load, so merge instead of replacing.
  const apply = (state: StudioState) => {
    setData((prev) => ({ ...(prev ?? ({} as StudioState)), ...state }));
    setDraft(null);
  };

  async function run<T>(name: string, fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
    setBusy(name);
    setProblem(null);
    try {
      const r = await fn();
      if (ok) toast.success(ok);
      return r;
    } catch (e) {
      setProblem(errMessage(e, t("studio.saveFailed")));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  const save = async () => {
    const s = await run("save", () => siteApi.saveDraft(cfg), t("studio.saved"));
    if (s) apply(s);
    return s;
  };
  const publish = async () => {
    if (dirty && !(await save())) return;
    const note = window.prompt(t("studio.note")) ?? undefined;
    const s = await run("publish", () => siteApi.publish(note), t("studio.published"));
    if (s) apply(s);
  };
  const preview = async () => {
    if (dirty && !(await save())) return;
    const r = await run("preview", () => siteApi.previewToken());
    if (r) window.open(`/?agy=${encodeURIComponent(r.slug)}&preview=${encodeURIComponent(r.token)}`, "_blank", "noopener");
  };

  const unpublished = dirty || data.has_unpublished_changes;

  return (
    <div className="space-y-6">
      <PageHeader title={t("studio.title")} description={t("studio.subtitle")} />

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm">
            <Badge tone={unpublished ? "warning" : "success"} dot>{unpublished ? t("studio.unpublished") : t("studio.upToDate")}</Badge>
            {data.version > 0 && <span className="text-muted">v{data.version}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" icon={Eye} onClick={preview} loading={busy === "preview"}>{t("studio.preview")}</Button>
            <Button variant="secondary" icon={Save} onClick={save} disabled={!dirty} loading={busy === "save"}>{t("studio.save")}</Button>
            <Button icon={Rocket} onClick={publish} disabled={!unpublished} loading={busy === "publish"}>{t("studio.publish")}</Button>
          </div>
        </div>
        <p className="mt-2 text-xs text-muted">{t("studio.previewHint")}</p>
        {problem && <div className="mt-3"><Notice tone="danger" icon={AlertTriangle} title={t("studio.saveFailed")}>{problem}</Notice></div>}
      </Card>

      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { value: "identity", label: t("studio.tabIdentity") },
          { value: "brand", label: t("studio.tabBrand") },
          { value: "theme", label: t("studio.tabTheme") },
          { value: "home", label: t("studio.tabHome") },
          { value: "navigation", label: t("studio.tabNavigation") },
          { value: "footer", label: t("studio.tabFooter") },
          { value: "pages", label: t("studio.tabPages") },
          { value: "seo", label: t("studio.tabSeo") },
          { value: "policies", label: t("studio.tabPolicies") },
          { value: "publish", label: t("studio.tabPublish") },
          { value: "domain", label: t("studio.tabDomain") },
        ]}
      />

      {tab === "identity" && (
        <Card>
          <CardHeader title={t("studio.tabIdentity")} />
          <div className="space-y-4">
            <Grid>
              <TextInput label="Website name" value={cfg.identity.display_name} max={80} onChange={(v) => edit((c) => { c.identity.display_name = v; })} />
              <TextInput label="Short name" value={cfg.identity.short_name} max={30} onChange={(v) => edit((c) => { c.identity.short_name = v; })} />
              <TextInput label="Tagline" value={cfg.identity.tagline} max={120} onChange={(v) => edit((c) => { c.identity.tagline = v; })} />
              <TextInput label="Slogan" value={cfg.identity.slogan} max={120} onChange={(v) => edit((c) => { c.identity.slogan = v; })} />
            </Grid>
            <TextInput label="Short introduction" value={cfg.identity.intro} max={400} multiline onChange={(v) => edit((c) => { c.identity.intro = v; })} />
            <TextInput label="About us" value={cfg.identity.about} max={4000} multiline hint="Supports **bold**, *italic*, - lists and [links](https://…)" onChange={(v) => edit((c) => { c.identity.about = v; })} />
            <TextInput label="Brand story" value={cfg.identity.story} max={4000} multiline onChange={(v) => edit((c) => { c.identity.story = v; })} />
            <TextInput label="Mission" value={cfg.identity.mission} max={400} multiline onChange={(v) => edit((c) => { c.identity.mission = v; })} />
            <Grid>
              <TextInput label="Business category" value={cfg.identity.category} max={60} onChange={(v) => edit((c) => { c.identity.category = v; })} />
              <TextInput label="Target customers" value={cfg.identity.target_customers} max={120} onChange={(v) => edit((c) => { c.identity.target_customers = v; })} />
              <TextInput label="Specialisations (comma separated)" value={cfg.identity.specializations.join(", ")} onChange={(v) => edit((c) => { c.identity.specializations = LIST(v); })} />
              <TextInput label="Markets served (comma separated)" value={cfg.identity.markets.join(", ")} onChange={(v) => edit((c) => { c.identity.markets = LIST(v); })} />
              <TextInput label="Location" value={cfg.identity.location} max={160} onChange={(v) => edit((c) => { c.identity.location = v; })} />
              <TextInput label="Business hours" value={cfg.identity.hours} max={160} onChange={(v) => edit((c) => { c.identity.hours = v; })} />
              <TextInput label="Phone" value={cfg.identity.phone} max={30} onChange={(v) => edit((c) => { c.identity.phone = v; })} />
              <TextInput label="Email" value={cfg.identity.email} max={120} onChange={(v) => edit((c) => { c.identity.email = v; })} />
            </Grid>
            <TextInput label="Registration / licence note" value={cfg.identity.license_note} max={200} hint="Your own statement. The platform does not verify licences." onChange={(v) => edit((c) => { c.identity.license_note = v; })} />
            <p className="text-[13px] font-semibold">Social links</p>
            <Grid>
              {SOCIALS.map((n) => (
                <TextInput key={n} label={humanize(n)} value={cfg.identity.socials[n] ?? ""} placeholder="https://…" onChange={(v) => edit((c) => { c.identity.socials[n] = v; })} />
              ))}
            </Grid>
          </div>
        </Card>
      )}

      {tab === "brand" && (
        <Card>
          <CardHeader title={t("studio.tabBrand")} />
          <div className="space-y-4">
            <Grid>
              {(["logo_primary", "logo_alt", "logo_light", "logo_dark", "logo_icon", "favicon", "social_image", "hero_image"] as const).map((k) => (
                <ImageInput key={k} label={humanize(k)} value={cfg.assets[k]} onChange={(v) => edit((c) => { c.assets[k] = v; })} hint={k === "favicon" ? "Square, at least 64×64." : k === "social_image" ? "1200×630 works best." : undefined} />
              ))}
            </Grid>
            <Grid cols={3}>
              <SelectInput label="Logo shown in the header" value={cfg.assets.logo_variant} options={["primary", "alt", "light", "dark", "icon"]} onChange={(v) => edit((c) => { c.assets.logo_variant = v; })} />
              <NumberInput label="Logo width (px)" value={cfg.assets.logo_width} min={60} max={320} onChange={(v) => edit((c) => { c.assets.logo_width = v; })} />
              <SelectInput label="Logo background" value={cfg.assets.logo_background} options={["none", "light", "dark", "brand"]} onChange={(v) => edit((c) => { c.assets.logo_background = v; })} />
            </Grid>
          </div>
        </Card>
      )}

      {tab === "theme" && (
        <div className="space-y-6">
          <Card>
            <CardHeader title={t("studio.presets")} />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {Object.entries(data.presets).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  disabled={busy === "preset"}
                  onClick={async () => {
                    if (dirty && !(await save())) return;
                    const s = await run("preset", () => siteApi.applyPreset(key));
                    if (s) apply(s);
                  }}
                  className={`rounded-xl border p-3 text-start text-sm font-semibold transition hover:border-brand/50 ${cfg.theme.preset === key ? "border-brand bg-brand/5" : "border-border"}`}
                >
                  {label}
                  {cfg.theme.preset === key && <Check className="ms-1 inline h-3.5 w-3.5 text-brand" />}
                </button>
              ))}
            </div>
          </Card>
          <Card>
            <CardHeader title="Colours" />
            <Grid cols={3}>
              {data.color_keys.map((k) => (
                <ColorInput key={k} label={humanize(k)} value={cfg.theme.colors[k] ?? ""} onChange={(v) => edit((c) => { if (v) c.theme.colors[k] = v; else delete c.theme.colors[k]; })} />
              ))}
            </Grid>
            {data.warnings.length > 0 && (
              <div className="mt-4">
                <Notice tone="warning" icon={AlertTriangle} title={t("studio.contrastWarnings")}>
                  <ul className="list-disc ps-5">{data.warnings.map((w) => <li key={w.area}>{w.message}</li>)}</ul>
                  <p className="mt-1 text-xs">Warnings update when you save the draft.</p>
                </Notice>
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Typography & shape" />
            <Grid cols={3}>
              <SelectInput label="Heading font" value={cfg.theme.heading_font} options={data.fonts} onChange={(v) => edit((c) => { c.theme.heading_font = v; })} />
              <SelectInput label="Body font" value={cfg.theme.body_font} options={data.fonts} onChange={(v) => edit((c) => { c.theme.body_font = v; })} />
              <SelectInput label="Heading weight" value={cfg.theme.heading_weight} options={[400, 500, 600, 700, 800]} onChange={(v) => edit((c) => { c.theme.heading_weight = Number(v); })} />
              <SelectInput label="Heading transform" value={cfg.theme.heading_transform} options={["none", "uppercase", "capitalize"]} onChange={(v) => edit((c) => { c.theme.heading_transform = v; })} />
              <NumberInput label="Line height" value={cfg.theme.line_height} min={1.3} max={1.9} step={0.05} onChange={(v) => edit((c) => { c.theme.line_height = v; })} />
              <NumberInput label="Corner radius (px)" value={cfg.theme.radius} min={0} max={28} onChange={(v) => edit((c) => { c.theme.radius = v; })} />
              <SelectInput label="Section spacing" value={cfg.theme.spacing} options={["compact", "comfortable", "spacious"]} onChange={(v) => edit((c) => { c.theme.spacing = v; })} />
              <NumberInput label="Content width (px)" value={cfg.theme.content_width} min={1080} max={1440} step={20} onChange={(v) => edit((c) => { c.theme.content_width = v; })} />
              <SelectInput label="Card style" value={cfg.theme.card_style} options={["flat", "outlined", "elevated"]} onChange={(v) => edit((c) => { c.theme.card_style = v; })} />
              <SelectInput label="Button style" value={cfg.theme.button_style} options={["solid", "outline", "pill"]} onChange={(v) => edit((c) => { c.theme.button_style = v; })} />
              <SelectInput label="Shadow" value={cfg.theme.shadow} options={["none", "soft", "strong"]} onChange={(v) => edit((c) => { c.theme.shadow = v; })} />
              <NumberInput label="Header height (px)" value={cfg.theme.header_height} min={56} max={96} onChange={(v) => edit((c) => { c.theme.header_height = v; })} />
            </Grid>
          </Card>
        </div>
      )}

      {tab === "home" && (
        <div className="space-y-4">
          <Card>
            <SwitchInput label={t("studio.homeEnabled")} value={cfg.home.enabled} onChange={(v) => edit((c) => { c.home.enabled = v; })} />
            <p className="mt-2 text-xs text-muted">{t("studio.homeEnabledHint")}</p>
            {cfg.home.sections.length === 0 && (
              <div className="mt-4">
                <Button variant="secondary" onClick={() => edit((c) => { c.home.sections = structuredClone(data.starter_home); c.home.enabled = true; })}>{t("studio.starter")}</Button>
              </div>
            )}
          </Card>
          <SectionList sections={cfg.home.sections} schema={data.section_schema} onChange={(s) => edit((c) => { c.home.sections = s; })} />
        </div>
      )}

      {tab === "navigation" && <NavigationTab cfg={cfg} edit={edit} pages={data.pages} />}

      {tab === "footer" && (
        <Card>
          <CardHeader title={t("studio.tabFooter")} />
          <div className="space-y-4">
            <Notice tone="info" title={t("studio.tabFooter")}>{t("studio.legalNotice")}</Notice>
            <TextInput label="Footer introduction" value={cfg.footer.intro} max={300} multiline onChange={(v) => edit((c) => { c.footer.intro = v; })} />
            <TextInput label="Copyright line" value={cfg.footer.copyright} max={160} placeholder={`© ${new Date().getFullYear()} ${cfg.identity.display_name}`} onChange={(v) => edit((c) => { c.footer.copyright = v; })} />
            <div className="flex flex-wrap gap-5">
              <SwitchInput label="Show contact details" value={cfg.footer.show_contact} onChange={(v) => edit((c) => { c.footer.show_contact = v; })} />
              <SwitchInput label="Show opening hours" value={cfg.footer.show_hours} onChange={(v) => edit((c) => { c.footer.show_hours = v; })} />
              <SwitchInput label="Show address" value={cfg.footer.show_address} onChange={(v) => edit((c) => { c.footer.show_address = v; })} />
              <SwitchInput label="Show social links" value={cfg.footer.show_socials} onChange={(v) => edit((c) => { c.footer.show_socials = v; })} />
            </div>
            <Grid>
              <ColorInput label="Footer background" value={cfg.footer.background} onChange={(v) => edit((c) => { c.footer.background = v; })} />
              <ColorInput label="Footer text" value={cfg.footer.text} onChange={(v) => edit((c) => { c.footer.text = v; })} />
            </Grid>
            {cfg.footer.columns.map((col, ci) => (
              <div key={ci} className="space-y-3 rounded-xl border border-border p-4">
                <div className="flex items-end gap-3">
                  <div className="flex-1"><TextInput label="Column title" value={col.title} max={40} onChange={(v) => edit((c) => { c.footer.columns[ci].title = v; })} /></div>
                  <Button variant="danger" size="sm" icon={Trash2} onClick={() => edit((c) => { c.footer.columns.splice(ci, 1); })}>{t("studio.remove")}</Button>
                </div>
                {col.links.map((l, li) => (
                  <div key={li} className="flex flex-wrap items-end gap-3">
                    <div className="min-w-40 flex-1"><TextInput label="Label" value={l.label} max={60} onChange={(v) => edit((c) => { c.footer.columns[ci].links[li].label = v; })} /></div>
                    <div className="min-w-48 flex-1"><TextInput label="Link" value={l.url} placeholder="/pages/about or https://…" onChange={(v) => edit((c) => { c.footer.columns[ci].links[li].url = v; })} /></div>
                    <SwitchInput label={t("studio.show")} value={l.visible} onChange={(v) => edit((c) => { c.footer.columns[ci].links[li].visible = v; })} />
                    <button type="button" aria-label={t("studio.remove")} onClick={() => edit((c) => { c.footer.columns[ci].links.splice(li, 1); })} className="pb-2 text-muted hover:text-danger"><Trash2 className="h-4 w-4" /></button>
                  </div>
                ))}
                {col.links.length < 10 && <Button variant="secondary" size="sm" icon={Plus} onClick={() => edit((c) => { c.footer.columns[ci].links.push({ label: "", url: "", visible: true, new_tab: false }); })}>{t("studio.addItem")}</Button>}
              </div>
            ))}
            {cfg.footer.columns.length < 5 && <Button variant="secondary" icon={Plus} onClick={() => edit((c) => { c.footer.columns.push({ title: "Links", links: [] }); })}>{t("studio.addItem")}</Button>}
          </div>
        </Card>
      )}

      {tab === "pages" && <PagesTab state={data} apply={apply} cfgPages={cfg.pages} />}

      {tab === "seo" && (
        <div className="space-y-6">
          <Card>
            <CardHeader title={t("studio.tabSeo")} />
            <div className="space-y-4">
              <Grid>
                <TextInput label="Default page title" value={cfg.seo.default_title} max={70} onChange={(v) => edit((c) => { c.seo.default_title = v; })} />
                <TextInput label="Social title" value={cfg.seo.og_title} max={70} onChange={(v) => edit((c) => { c.seo.og_title = v; })} />
              </Grid>
              <Grid>
                <TextInput label="Default description" value={cfg.seo.default_description} max={170} multiline onChange={(v) => edit((c) => { c.seo.default_description = v; })} />
                <TextInput label="Social description" value={cfg.seo.og_description} max={170} multiline onChange={(v) => edit((c) => { c.seo.og_description = v; })} />
              </Grid>
              <SwitchInput label="Ask search engines not to index my website" value={cfg.seo.noindex} onChange={(v) => edit((c) => { c.seo.noindex = v; })} />
              <p className="text-xs text-muted">The social image is set under Logo &amp; images. These tags are applied in the browser, so some crawlers and link previews may still show the platform defaults.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Search titles for built-in pages" />
            <div className="space-y-4">
              {["plan", "flights", "hotels", "packages", "popular"].map((k) => {
                const p = cfg.pages[k] ?? { browser_title: "", heading: "", subtitle: "", intro: "", cta_label: "", cta_url: "", seo_title: "", seo_description: "" };
                const set = (field: "seo_title" | "seo_description", v: string) => edit((c) => { c.pages[k] = { ...p, ...(c.pages[k] ?? {}), [field]: v }; });
                return (
                  <Grid key={k}>
                    <TextInput label={`${humanize(k)}: title`} value={p.seo_title} max={70} onChange={(v) => set("seo_title", v)} />
                    <TextInput label={`${humanize(k)}: description`} value={p.seo_description} max={170} onChange={(v) => set("seo_description", v)} />
                  </Grid>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {tab === "policies" && (
        <Card>
          <CardHeader title={t("studio.tabPolicies")} />
          <div className="space-y-4">
            <Notice tone="info" title={t("studio.tabPolicies")}>{t("studio.legalNotice")} {t("studio.reviewLegal")}</Notice>
            <TextInput label="Cancellation and refund policy" value={cfg.policies.cancellation} max={6000} multiline onChange={(v) => edit((c) => { c.policies.cancellation = v; })} />
            <TextInput label="Booking conditions" value={cfg.policies.booking_conditions} max={6000} multiline onChange={(v) => edit((c) => { c.policies.booking_conditions = v; })} />
            <TextInput label="Additional terms" value={cfg.policies.terms_addendum} max={6000} multiline onChange={(v) => edit((c) => { c.policies.terms_addendum = v; })} />
            <TextInput label="Privacy notice" value={cfg.policies.privacy_notice} max={6000} multiline onChange={(v) => edit((c) => { c.policies.privacy_notice = v; })} />
            <TextInput label="Privacy contact" value={cfg.policies.privacy_contact} max={200} onChange={(v) => edit((c) => { c.policies.privacy_contact = v; })} />
          </div>
        </Card>
      )}

      {tab === "publish" && (
        <Card>
          <CardHeader title={t("studio.history")} />
          <div className="mb-4 flex flex-wrap gap-2">
            <Button
              variant="danger"
              icon={Undo2}
              disabled={!unpublished}
              onClick={async () => {
                if (!window.confirm(t("studio.discardConfirm"))) return;
                const s = await run("discard", () => siteApi.discard());
                if (s) apply(s);
              }}
            >
              {t("studio.discard")}
            </Button>
          </div>
          {data.versions.length === 0 ? (
            <p className="text-sm text-muted">Nothing has been published yet.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {data.versions.map((v) => (
                <li key={v.version} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <span className="font-semibold">v{v.version}</span>
                    {v.version === data.version && <Badge tone="success" className="ms-2">{t("studio.live")}</Badge>}
                    <p className="text-xs text-muted">{new Date(v.created_at).toLocaleString()} · {v.published_by ?? ""}{v.note ? ` · ${v.note}` : ""}</p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const s = await run("restore", () => siteApi.restore(v.version), t("studio.restoreHint"));
                      if (s) apply(s);
                    }}
                  >
                    {t("studio.restore")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === "domain" && <DomainTab state={data} apply={apply} enabled={ent.custom_domain !== false} />}
    </div>
  );
}

function NavigationTab({ cfg, edit, pages }: { cfg: SiteConfig; edit: (fn: (c: SiteConfig) => void) => void; pages: StudioState["pages"] }) {
  const { t } = useLanguage();
  const nav = cfg.header.nav;
  const move = (i: number, d: -1 | 1) => edit((c) => { [c.header.nav[i], c.header.nav[i + d]] = [c.header.nav[i + d], c.header.nav[i]]; });
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title={t("studio.tabNavigation")} />
        <div className="space-y-3">
          {nav.map((n, i) => (
            <div key={n.id} className="flex flex-wrap items-end gap-3 rounded-xl border border-border p-3">
              <div className="min-w-36 flex-1"><TextInput label="Label" value={n.label} max={40} onChange={(v) => edit((c) => { c.header.nav[i].label = v; })} /></div>
              <div className="w-36">
                <SelectInput label="Type" value={n.kind} options={["builtin", "page", "custom", "external"]} onChange={(v) => edit((c) => { const item = c.header.nav[i]; item.kind = v as SiteNavItem["kind"]; item.target = v === "builtin" ? "flights" : v === "page" ? (pages[0]?.slug ?? "") : ""; })} />
              </div>
              <div className="min-w-44 flex-1">
                {n.kind === "builtin" ? (
                  <SelectInput label="Goes to" value={n.target} options={[...BUILTIN]} onChange={(v) => edit((c) => { c.header.nav[i].target = v; })} />
                ) : n.kind === "page" ? (
                  <Field label="Goes to">
                    <Select value={n.target} onChange={(e) => edit((c) => { c.header.nav[i].target = e.target.value; })}>
                      {pages.map((p) => <option key={p.slug} value={p.slug}>{p.title || p.slug}</option>)}
                    </Select>
                  </Field>
                ) : (
                  <TextInput label="Link" value={n.target} placeholder="https://… or /pages/about" onChange={(v) => edit((c) => { c.header.nav[i].target = v; })} />
                )}
              </div>
              <SwitchInput label={t("studio.show")} value={n.visible} onChange={(v) => edit((c) => { c.header.nav[i].visible = v; })} />
              <div className="flex pb-2 text-muted">
                <button type="button" aria-label={t("studio.moveUp")} disabled={i === 0} onClick={() => move(i, -1)} className="p-1 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                <button type="button" aria-label={t("studio.moveDown")} disabled={i === nav.length - 1} onClick={() => move(i, 1)} className="p-1 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                <button type="button" aria-label={t("studio.remove")} onClick={() => edit((c) => { c.header.nav.splice(i, 1); })} className="p-1 hover:text-danger"><Trash2 className="h-4 w-4" /></button>
              </div>
            </div>
          ))}
          {nav.length < 10 && (
            <Button variant="secondary" icon={Plus} onClick={() => edit((c) => { c.header.nav.push({ id: `nav-${Date.now().toString(36)}`, label: "New link", kind: "custom", target: "/pages/about", visible: true, new_tab: false, children: [] }); })}>{t("studio.addItem")}</Button>
          )}
          <p className="text-xs text-muted">Flights, hotels, packages and the other built-in tabs only show if the platform has them enabled for you.</p>
        </div>
      </Card>
      <Card>
        <CardHeader title="Header" />
        <div className="space-y-4">
          <div className="flex flex-wrap gap-5">
            <SwitchInput label="Stick to the top while scrolling" value={cfg.header.sticky} onChange={(v) => edit((c) => { c.header.sticky = v; })} />
            <SwitchInput label="Header button" value={cfg.header.cta.visible} onChange={(v) => edit((c) => { c.header.cta.visible = v; })} />
            <SwitchInput label="Announcement bar" value={cfg.header.announcement.enabled} onChange={(v) => edit((c) => { c.header.announcement.enabled = v; })} />
          </div>
          {cfg.header.cta.visible && (
            <Grid>
              <TextInput label="Button label" value={cfg.header.cta.label} max={30} onChange={(v) => edit((c) => { c.header.cta.label = v; })} />
              <TextInput label="Button link" value={cfg.header.cta.url} placeholder="/plan or https://…" onChange={(v) => edit((c) => { c.header.cta.url = v; })} />
            </Grid>
          )}
          {cfg.header.announcement.enabled && (
            <Grid>
              <TextInput label="Announcement text" value={cfg.header.announcement.text} max={160} onChange={(v) => edit((c) => { c.header.announcement.text = v; })} />
              <TextInput label="Announcement link" value={cfg.header.announcement.url} onChange={(v) => edit((c) => { c.header.announcement.url = v; })} />
              <ColorInput label="Announcement background" value={cfg.header.announcement.background} onChange={(v) => edit((c) => { c.header.announcement.background = v; })} />
              <ColorInput label="Announcement text colour" value={cfg.header.announcement.text_color} onChange={(v) => edit((c) => { c.header.announcement.text_color = v; })} />
            </Grid>
          )}
          <Grid>
            <ColorInput label="Header background" value={cfg.header.background} onChange={(v) => edit((c) => { c.header.background = v; })} />
            <ColorInput label="Header text" value={cfg.header.text} onChange={(v) => edit((c) => { c.header.text = v; })} />
          </Grid>
        </div>
      </Card>
    </div>
  );
}

function PagesTab({ state, apply, cfgPages }: { state: StudioState; apply: (s: StudioState) => void; cfgPages: SiteConfig["pages"] }) {
  void cfgPages;
  const { t } = useLanguage();
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = async () => apply(await siteApi.get());
  const create = async () => {
    setProblem(null);
    try {
      await siteApi.savePage(slug.trim().toLowerCase(), { title, browser_title: "", seo_description: "", og_image: "", show_in_nav: false, show_in_footer: false, noindex: false, sections: [{ id: "text-1", type: "rich_text", visible: true, props: { title, body: "" } }] });
      setSlug("");
      setTitle("");
      await refresh();
      setEditing(slug.trim().toLowerCase());
    } catch (e) {
      setProblem(errMessage(e, "Couldn't create the page."));
    }
  };
  if (editing) return <PageEditor slug={editing} schema={state.section_schema} onClose={() => { setEditing(null); void refresh(); }} />;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title={t("studio.newPage")} />
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <TextInput label={t("studio.pageTitle")} value={title} max={120} onChange={setTitle} />
          <TextInput label={t("studio.pageSlug")} value={slug} max={60} placeholder="about-us" hint="Letters, numbers and hyphens. Becomes /pages/your-address" onChange={setSlug} />
          <Button icon={Plus} disabled={!slug || !title} onClick={create}>{t("studio.newPage")}</Button>
        </div>
        {problem && <p className="mt-2 text-sm text-danger">{problem}</p>}
        <p className="mt-2 text-xs text-muted">Reserved addresses (like flights, hotels, pay, admin, privacy) can&apos;t be used.</p>
      </Card>
      <Card>
        {state.pages.length === 0 ? (
          <p className="text-sm text-muted">No custom pages yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {state.pages.map((p) => (
              <li key={p.slug} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <span className="font-semibold">{p.title || p.slug}</span> <span className="text-muted">/pages/{p.slug}</span>
                  <div className="mt-1 flex gap-2"><Badge tone={p.status === "live" ? "success" : "neutral"}>{p.status === "live" ? t("studio.live") : t("studio.draft")}</Badge>{p.changed && p.status === "live" && <Badge tone="warning">{t("studio.unpublished")}</Badge>}</div>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setEditing(p.slug)}>{t("studio.edit")}</Button>
                  {p.status === "live" ? (
                    <Button variant="secondary" size="sm" onClick={async () => { await siteApi.pageStatus(p.slug, "draft"); await refresh(); }}>{t("studio.takeDown")}</Button>
                  ) : (
                    <Button variant="secondary" size="sm" onClick={async () => { await siteApi.pageStatus(p.slug, "live"); await refresh(); toast.info(t("studio.makeLive")); }}>{t("studio.makeLive")}</Button>
                  )}
                  <Button variant="danger" size="sm" icon={Trash2} onClick={async () => { if (window.confirm(`${t("studio.delete")} /pages/${p.slug}?`)) { await siteApi.deletePage(p.slug); await refresh(); } }}>{t("studio.delete")}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function PageEditor({ slug, schema, onClose }: { slug: string; schema: StudioState["section_schema"]; onClose: () => void }) {
  const { t } = useLanguage();
  const { data, error, reload } = useApi(() => siteApi.getPage(slug), [slug]);
  const [page, setPage] = useState<SiteCustomPage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) return <Skeleton className="h-64" />;
  const current = page ?? data.page;
  const set = (fn: (p: SiteCustomPage) => void) => {
    const next = structuredClone(current);
    fn(next);
    setPage(next);
  };
  return (
    <Card>
      <CardHeader title={`/pages/${slug}`} />
      <div className="space-y-4">
        <Grid>
          <TextInput label={t("studio.pageTitle")} value={current.title} max={120} onChange={(v) => set((p) => { p.title = v; })} />
          <TextInput label="Browser title" value={current.browser_title} max={70} onChange={(v) => set((p) => { p.browser_title = v; })} />
        </Grid>
        <TextInput label="SEO description" value={current.seo_description} max={170} multiline onChange={(v) => set((p) => { p.seo_description = v; })} />
        <ImageInput label="Social image" value={current.og_image} onChange={(v) => set((p) => { p.og_image = v; })} />
        <div className="flex flex-wrap gap-5">
          <SwitchInput label="Show in navigation" value={current.show_in_nav} onChange={(v) => set((p) => { p.show_in_nav = v; })} />
          <SwitchInput label="Show in footer" value={current.show_in_footer} onChange={(v) => set((p) => { p.show_in_footer = v; })} />
          <SwitchInput label="Hide from search engines" value={current.noindex} onChange={(v) => set((p) => { p.noindex = v; })} />
        </div>
        <SectionList sections={current.sections} schema={schema} onChange={(s) => set((p) => { p.sections = s; })} />
        {problem && <p className="text-sm text-danger">{problem}</p>}
        <div className="flex gap-2">
          <Button
            icon={Save}
            loading={saving}
            onClick={async () => {
              setSaving(true);
              setProblem(null);
              try {
                await siteApi.savePage(slug, current);
                toast.success(t("studio.saved"));
                onClose();
              } catch (e) {
                setProblem(errMessage(e, t("studio.saveFailed")));
              } finally {
                setSaving(false);
              }
            }}
          >
            {t("studio.save")}
          </Button>
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        </div>
        <p className="text-xs text-muted">A page goes live with your next Publish, once it&apos;s marked as live in the page list.</p>
      </div>
    </Card>
  );
}

function DomainTab({ state, apply, enabled }: { state: StudioState; apply: (s: StudioState) => void; enabled: boolean }) {
  const { t } = useLanguage();
  const [domain, setDomain] = useState(state.domain.custom_domain ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async (fn: () => Promise<StudioState>) => {
    setBusy(true);
    setProblem(null);
    try {
      apply(await fn());
    } catch (e) {
      setProblem(errMessage(e, t("studio.saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  if (!enabled) return <Notice tone="info" title={t("studio.domainTitle")}>{t("studio.notIncluded")}</Notice>;
  const d = state.domain;
  return (
    <Card>
      <CardHeader title={t("studio.domainTitle")} />
      <div className="space-y-4">
        <p className="text-sm text-muted">{t("studio.domainHint")}</p>
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
          <Field label="Domain"><Input value={domain} placeholder="holidays.example.com" onChange={(e) => setDomain(e.target.value)} /></Field>
          <Button icon={Globe} loading={busy} onClick={() => go(() => siteApi.setDomain(domain))}>{t("studio.domainAdd")}</Button>
        </div>
        {d.custom_domain && (
          <div className="space-y-2 rounded-xl border border-border p-4 text-sm">
            <p>
              <Badge tone={d.verified ? "success" : "warning"}>{d.verified ? "Verified" : "Not verified yet"}</Badge>
            </p>
            {!d.verified && (
              <>
                <p>Add this DNS record at your domain provider, then check it:</p>
                <p className="font-mono text-xs">TXT &nbsp; {d.txt_name} &nbsp; {d.txt_value}</p>
                <Button variant="secondary" icon={ExternalLink} loading={busy} onClick={() => go(() => siteApi.verifyDomain())}>{t("studio.domainVerify")}</Button>
              </>
            )}
            <div><Button variant="danger" size="sm" loading={busy} onClick={() => go(() => siteApi.clearDomain())}>{t("studio.domainRemove")}</Button></div>
          </div>
        )}
        {problem && <p className="text-sm text-danger">{problem}</p>}
      </div>
    </Card>
  );
}
