"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Copy, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { Button, Card, Select } from "@/components/ui";
import { SpecField, humanize } from "@/components/agency/website/fields";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type { SiteSection, SiteSectionType, StudioState } from "@/lib/b2bApi";

type Schema = StudioState["section_schema"];

function newId(type: string, existing: SiteSection[]): string {
  let n = existing.length + 1;
  while (existing.some((s) => s.id === `${type}-${n}`)) n += 1;
  return `${type}-${n}`;
}

function SectionForm({ section, schema, onChange }: { section: SiteSection; schema: Schema; onChange: (s: SiteSection) => void }) {
  const { t } = useLanguage();
  const def = schema[section.type];
  if (!def) return null;
  const items = section.props.items ?? [];
  const setProp = (key: string, v: string | number) => onChange({ ...section, props: { ...section.props, [key]: v } });
  const setItems = (next: Array<Record<string, string>>) => onChange({ ...section, props: { ...section.props, items: next } });
  return (
    <div className="space-y-4 border-t border-border p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {def.fields.map((f) => (
          <div key={f.key} className={f.kind === "long" || f.kind === "rich" ? "sm:col-span-2" : undefined}>
            <SpecField spec={f} value={section.props[f.key]} onChange={(v) => setProp(f.key, v)} />
          </div>
        ))}
      </div>
      {def.items && (
        <div className="space-y-3">
          <p className="text-[13px] font-semibold">{humanize(section.type)} items</p>
          {items.map((item, i) => (
            <div key={i} className="rounded-xl border border-border bg-foreground/[0.02] p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {def.items!.map((f) => (
                  <div key={f.key} className={f.kind === "long" || f.kind === "rich" ? "sm:col-span-2" : undefined}>
                    <SpecField spec={f} value={item[f.key]} onChange={(v) => setItems(items.map((it, j) => (j === i ? { ...it, [f.key]: String(v) } : it)))} />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex gap-1 text-muted">
                <button type="button" aria-label={t("studio.moveUp")} disabled={i === 0} onClick={() => setItems(items.map((_, j) => items[j === i - 1 ? i : j === i ? i - 1 : j]))} className="rounded p-1 hover:bg-foreground/5 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                <button type="button" aria-label={t("studio.moveDown")} disabled={i === items.length - 1} onClick={() => setItems(items.map((_, j) => items[j === i + 1 ? i : j === i ? i + 1 : j]))} className="rounded p-1 hover:bg-foreground/5 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                <button type="button" aria-label={t("studio.remove")} onClick={() => setItems(items.filter((_, j) => j !== i))} className="rounded p-1 hover:bg-danger/10 hover:text-danger"><Trash2 className="h-4 w-4" /></button>
              </div>
            </div>
          ))}
          {(def.max_items == null || items.length < def.max_items) && (
            <Button variant="secondary" size="sm" icon={Plus} onClick={() => setItems([...items, Object.fromEntries(def.items!.map((f) => [f.key, f.kind === "enum" ? f.options?.[0] ?? "" : ""]))])}>
              {t("studio.addItem")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Reorder, hide, duplicate, delete and edit the sections of a page. Used for the home page and for custom pages. */
export default function SectionList({ sections, schema, onChange, max = 24 }: { sections: SiteSection[]; schema: Schema; onChange: (s: SiteSection[]) => void; max?: number }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<SiteSectionType>("rich_text");
  const move = (i: number, d: -1 | 1) => {
    const next = [...sections];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {sections.map((s, i) => (
        <Card key={s.id} padded={false}>
          <div className="flex items-center gap-2 px-3 py-2.5">
            <button type="button" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id} className="flex min-w-0 flex-1 items-center gap-2 text-start">
              {open === s.id ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0 rtl:rotate-180" />}
              <span className={`truncate text-sm font-semibold ${s.visible ? "" : "text-muted line-through"}`}>{humanize(s.type)}</span>
              <span className="truncate text-xs text-muted">{String(s.props.title ?? "")}</span>
            </button>
            <div className="flex shrink-0 items-center gap-0.5 text-muted">
              <button type="button" aria-label={t("studio.moveUp")} disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1.5 hover:bg-foreground/5 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
              <button type="button" aria-label={t("studio.moveDown")} disabled={i === sections.length - 1} onClick={() => move(i, 1)} className="rounded p-1.5 hover:bg-foreground/5 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
              <button type="button" aria-label={s.visible ? t("studio.hide") : t("studio.show")} onClick={() => onChange(sections.map((x, j) => (j === i ? { ...x, visible: !x.visible } : x)))} className="rounded p-1.5 hover:bg-foreground/5">{s.visible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}</button>
              <button type="button" aria-label={t("studio.duplicate")} disabled={sections.length >= max} onClick={() => onChange([...sections.slice(0, i + 1), { ...structuredClone(s), id: newId(s.type, sections) }, ...sections.slice(i + 1)])} className="rounded p-1.5 hover:bg-foreground/5 disabled:opacity-30"><Copy className="h-4 w-4" /></button>
              <button type="button" aria-label={t("studio.remove")} onClick={() => onChange(sections.filter((_, j) => j !== i))} className="rounded p-1.5 hover:bg-danger/10 hover:text-danger"><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
          {open === s.id && <SectionForm section={s} schema={schema} onChange={(next) => onChange(sections.map((x, j) => (j === i ? next : x)))} />}
        </Card>
      ))}
      {sections.length < max && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={adding} onChange={(e) => setAdding(e.target.value as SiteSectionType)} className="w-56" aria-label={t("studio.addSection")}>
            {Object.keys(schema).map((k) => (
              <option key={k} value={k}>
                {humanize(k)}
              </option>
            ))}
          </Select>
          <Button
            variant="secondary"
            icon={Plus}
            onClick={() => {
              const id = newId(adding, sections);
              onChange([...sections, { id, type: adding, visible: true, props: {} }]);
              setOpen(id);
            }}
          >
            {t("studio.addSection")}
          </Button>
        </div>
      )}
    </div>
  );
}
