"use client";

import { useId, useRef, useState } from "react";
import { ImagePlus, Loader2, X } from "lucide-react";
import { Field, Input, Select, Textarea, Toggle } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { siteApi, type SiteFieldSpec } from "@/lib/b2bApi";

export const humanize = (key: string) => key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function TextInput({ label, value, onChange, hint, max, placeholder, multiline }: { label: string; value: string; onChange: (v: string) => void; hint?: string; max?: number; placeholder?: string; multiline?: boolean }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint ?? (max && value.length > max * 0.8 ? `${value.length}/${max}` : undefined)}>
      {multiline ? (
        <Textarea id={id} value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input id={id} value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}

export function NumberInput({ label, value, onChange, min, max, step = 1 }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <Input id={id} type="number" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </Field>
  );
}

export function SelectInput({ label, value, onChange, options }: { label: string; value: string | number; onChange: (v: string) => void; options: (string | number)[] }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <Select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {humanize(String(o))}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const valid = /^#[0-9a-f]{6}$/i.test(value);
  return (
    <Field label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={label}
          value={valid ? value : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          className="h-11 w-12 shrink-0 cursor-pointer rounded-xl border border-border bg-surface p-1"
        />
        <Input id={id} value={value} placeholder="Automatic" maxLength={7} onChange={(e) => onChange(e.target.value)} error={value && !valid ? "Use a colour like #1a2b3c" : null} />
        {value && (
          <button type="button" aria-label="Clear" onClick={() => onChange("")} className="text-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </Field>
  );
}

export function ImageInput({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const { url } = await siteApi.upload(file);
      onChange(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = "";
    }
  }
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-3">
        <span className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-foreground/[0.03]">
          {value ? (
            // eslint-disable-next-line @next/next/no-img-element -- agency-hosted image
            <img src={value} alt="" className="h-full w-full object-contain" />
          ) : (
            <ImagePlus className="h-5 w-5 text-muted" aria-hidden />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Input value={value} placeholder="https://…" onChange={(e) => onChange(e.target.value)} />
          <div className="flex items-center gap-3 text-xs">
            <button type="button" onClick={() => ref.current?.click()} disabled={busy} className="inline-flex items-center gap-1 font-semibold text-brand disabled:opacity-60">
              {busy && <Loader2 className="h-3 w-3 animate-spin" />} Upload
            </button>
            {value && (
              <button type="button" onClick={() => onChange("")} className="text-muted hover:text-foreground">
                Remove
              </button>
            )}
          </div>
        </div>
        <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      </div>
    </Field>
  );
}

export function SwitchInput({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <Toggle checked={value} onChange={onChange} label={label} />;
}

/** One field described by the server's section schema, drawn with the matching control. */
export function SpecField({ spec, value, onChange }: { spec: SiteFieldSpec; value: unknown; onChange: (v: string | number) => void }) {
  const label = humanize(spec.key);
  switch (spec.kind) {
    case "image":
      return <ImageInput label={label} value={String(value ?? "")} onChange={onChange} />;
    case "enum":
      return <SelectInput label={label} value={String(value ?? spec.options?.[0] ?? "")} onChange={onChange} options={spec.options ?? []} />;
    case "int":
      return <NumberInput label={label} value={Number(value ?? spec.min ?? 0)} onChange={onChange} min={spec.min ?? 0} max={spec.max ?? 1000} />;
    case "long":
    case "rich":
      return <TextInput label={label} value={String(value ?? "")} onChange={onChange} max={spec.max} multiline hint={spec.kind === "rich" ? "Supports **bold**, *italic*, - lists and [links](https://…)" : undefined} />;
    default:
      return <TextInput label={label} value={String(value ?? "")} onChange={onChange} max={spec.max} placeholder={spec.kind === "url" ? "https://… or /pages/about" : undefined} />;
  }
}
