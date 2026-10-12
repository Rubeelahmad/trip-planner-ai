"use client";

import { useId, useRef, useState } from "react";
import clsx from "clsx";
import { AlertTriangle, Camera, Check, Coins, Globe, Image as ImageIcon, Languages, Lock, Mail, Palette, RotateCcw, Save } from "lucide-react";
import { isValidPhoneNumber } from "react-phone-number-input";
import { ApiError } from "@/lib/api";
import { Button, Card, CardHeader, ErrorNotice, Field, Input, Select } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { useMutation } from "@/lib/useApi";
import { agencyApi, type Agency } from "@/lib/b2bApi";
import {
  AdminOnlyHint,
  HEX_COLOR_RE,
  normalizeUrl,
  UrlImagePreview,
} from "@/components/agency/manage/shared";
import BrandPreview, { contrastWithWhite } from "@/components/agency/manage/settings/BrandPreview";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

type SettingsBody = Parameters<typeof agencyApi.updateSettings>[0];
type FieldName = "name" | "color" | "logo" | "website" | "phone";

// Common majors plus the two markets explicitly asked for (AED/PKR) —
// display-only (see lib/useFormatPrice.ts), never what a booking charges.
const DISPLAY_CURRENCIES = ["USD", "EUR", "GBP", "AED", "SAR", "PKR", "INR", "EGP", "TRY", "CAD", "AUD"] as const;

interface Values {
  name: string;
  color: string;
  logo: string;
  website: string;
  phone: string;
  language: "en" | "ar";
  currency: string;
}

function valuesFrom(agency: Agency): Values {
  return {
    name: agency.name,
    color: agency.brand_color,
    logo: agency.logo_url ?? "",
    website: agency.website ?? "",
    phone: agency.contact_phone ?? "",
    language: agency.default_language,
    currency: agency.display_currency,
  };
}

/** Accepts "d6136c" or "#D6136C" and returns "#d6136c" (or the raw text if it isn't a colour). */
function normalizeHex(raw: string): string {
  const v = raw.trim();
  const withHash = v.startsWith("#") ? v : `#${v}`;
  return HEX_COLOR_RE.test(withHash) ? withHash.toLowerCase() : v;
}

function validate(v: Values, t: (key: string) => string) {
  const errors: Partial<Record<FieldName, string>> = {};
  const name = v.name.trim();
  if (!name) errors.name = t("settings.branding.errorNameRequired");
  else if (name.length < 2) errors.name = t("settings.branding.errorNameTooShort");
  else if (name.length > 120) errors.name = t("settings.branding.errorNameTooLong");

  const color = normalizeHex(v.color);
  if (!HEX_COLOR_RE.test(color)) errors.color = t("settings.branding.errorColor");

  const logo = normalizeUrl(v.logo);
  if (logo.error) errors.logo = t("settings.branding.errorLogo");
  const website = normalizeUrl(v.website);
  if (website.error) errors.website = t("settings.branding.errorWebsite");

  const phone = v.phone.trim();
  if (phone && !isValidPhoneNumber(phone)) errors.phone = t("settings.branding.errorPhone");

  return {
    errors,
    next: {
      name,
      brand_color: color.toLowerCase(),
      logo_url: logo.error ? v.logo.trim() : logo.value,
      website: website.error ? v.website.trim() : website.value,
      contact_phone: phone || null,
      default_language: v.language,
      display_currency: v.currency,
    },
  };
}

function changes(next: ReturnType<typeof validate>["next"], agency: Agency): SettingsBody {
  const body: SettingsBody = {};
  if (next.name !== agency.name) body.name = next.name;
  if (next.brand_color !== agency.brand_color.toLowerCase()) body.brand_color = next.brand_color;
  if ((next.logo_url ?? null) !== (agency.logo_url || null)) body.logo_url = next.logo_url;
  if ((next.website ?? null) !== (agency.website || null)) body.website = next.website;
  if ((next.contact_phone ?? null) !== (agency.contact_phone || null)) body.contact_phone = next.contact_phone;
  if (next.default_language !== agency.default_language) body.default_language = next.default_language;
  if (next.display_currency !== agency.display_currency) body.display_currency = next.display_currency;
  return body;
}

export default function BrandingSection({
  agency,
  canManage,
  onSaved,
}: {
  agency: Agency;
  canManage: boolean;
  onSaved: (agency: Agency) => void;
}) {
  const { t } = useLanguage();
  const PRESETS: { hex: string; name: string }[] = [
    { hex: "#d6136c", name: t("settings.branding.presetPink") },
    { hex: "#e8590c", name: t("settings.branding.presetOrange") },
    { hex: "#0e7c86", name: t("settings.branding.presetTeal") },
    { hex: "#1d4ed8", name: t("settings.branding.presetBlue") },
    { hex: "#6d28d9", name: t("settings.branding.presetViolet") },
    { hex: "#15803d", name: t("settings.branding.presetGreen") },
  ];
  const uid = useId();
  const id = (f: FieldName) => `${uid}-${f}`;
  const [values, setValues] = useState<Values>(() => valuesFrom(agency));
  const [touched, setTouched] = useState<Partial<Record<FieldName, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const save = useMutation(agencyApi.updateSettings);

  const { errors, next } = validate(values, t);
  const body = changes(next, agency);
  const dirty = Object.keys(body).length > 0;
  const valid = Object.keys(errors).length === 0;
  const show = (f: FieldName) => (submitted || touched[f] ? errors[f] ?? null : null);
  const blur = (f: FieldName) => () => setTouched((prev) => ({ ...prev, [f]: true }));
  const set = (k: keyof Values) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setValues((v) => ({ ...v, [k]: e.target.value }));
  const setValue = (k: keyof Values) => (value: string) => setValues((v) => ({ ...v, [k]: value }));

  const previewColor = HEX_COLOR_RE.test(next.brand_color) ? next.brand_color : agency.brand_color;
  const contrast = contrastWithWhite(previewColor);
  const previewLogo = errors.logo ? null : (next.logo_url ?? null);
  const previewHost = (() => {
    const site = errors.website ? agency.website : next.website;
    if (!site) return null;
    try {
      return new URL(site).host;
    } catch {
      return null;
    }
  })();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!valid || !dirty || !canManage) return;
    const res = await save.run(body);
    if (!res) return;
    setValues(valuesFrom(res.agency));
    setTouched({});
    setSubmitted(false);
    onSaved(res.agency);
  }

  function reset() {
    setValues(valuesFrom(agency));
    setTouched({});
    setSubmitted(false);
    save.setError(null);
  }

  async function handleLogoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadError(null);
    setUploadingLogo(true);
    try {
      const { url } = await agencyApi.uploadFile(file);
      setValues((v) => ({ ...v, logo: url }));
      setTouched((prev) => ({ ...prev, logo: true }));
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : t("settings.branding.uploadErrorDefault"));
    } finally {
      setUploadingLogo(false);
    }
  }

  return (
    <Card>
      <CardHeader
        icon={Palette}
        title={t("settings.branding.title")}
        description={t("settings.branding.description")}
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)]">
        <form onSubmit={submit} noValidate>
          <fieldset disabled={!canManage || save.busy} className="space-y-5">
            <legend className="sr-only">{t("settings.branding.legend")}</legend>

            <Field label={t("settings.branding.nameLabel")} htmlFor={id("name")} error={show("name")} hint={t("settings.branding.nameHint")}>
              <Input
                id={id("name")}
                value={values.name}
                onChange={set("name")}
                onBlur={blur("name")}
                maxLength={140}
                error={show("name")}
                autoComplete="organization"
              />
            </Field>

            <Field
              label={t("settings.branding.colorLabel")}
              htmlFor={id("color")}
              error={show("color")}
              hint={t("settings.branding.colorHint")}
            >
              <div className="flex flex-wrap items-center gap-3">
                <label
                  className="relative h-10 w-12 shrink-0 cursor-pointer overflow-hidden rounded-xl border border-border"
                  style={{ background: previewColor }}
                >
                  <span className="sr-only">{t("settings.branding.pickColorSr")}</span>
                  <input
                    type="color"
                    value={previewColor}
                    onChange={(e) => {
                      setValues((v) => ({ ...v, color: e.target.value }));
                      setTouched((prev) => ({ ...prev, color: true }));
                    }}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
                <Input
                  id={id("color")}
                  value={values.color}
                  onChange={set("color")}
                  onBlur={() => {
                    setValues((v) => ({ ...v, color: normalizeHex(v.color) }));
                    setTouched((prev) => ({ ...prev, color: true }));
                  }}
                  maxLength={7}
                  spellCheck={false}
                  error={show("color")}
                  className="w-28 font-mono uppercase"
                  aria-describedby={`${uid}-swatches`}
                />
                <div id={`${uid}-swatches`} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("settings.branding.presetColorsGroup")}>
                  {PRESETS.map((preset) => {
                    const selected = previewColor.toLowerCase() === preset.hex;
                    return (
                      <button
                        key={preset.hex}
                        type="button"
                        onClick={() => {
                          setValues((v) => ({ ...v, color: preset.hex }));
                          setTouched((prev) => ({ ...prev, color: true }));
                        }}
                        aria-label={`${t("settings.branding.usePresetPrefix")} ${preset.name} (${preset.hex})`}
                        aria-pressed={selected}
                        title={preset.name}
                        className={clsx(
                          "flex h-7 w-7 items-center justify-center rounded-full border-2 transition hover:scale-110 disabled:hover:scale-100",
                          selected ? "border-foreground/70" : "border-transparent"
                        )}
                        style={{ background: preset.hex }}
                      >
                        {selected && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </Field>
            {!errors.color && contrast < 3 && (
              <p className="-mt-3 flex items-start gap-1.5 text-[11px] text-warning">
                <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                {t("settings.branding.contrastWarning").replace("{ratio}", contrast.toFixed(1))}
              </p>
            )}

            <Field
              label={
                <>
                  {t("settings.branding.logoLabel")} <span className="font-normal text-muted">{t("settings.branding.optional")}</span>
                </>
              }
              htmlFor={id("logo")}
              error={show("logo")}
              hint={
                show("logo") ? undefined : t("settings.branding.logoHint")
              }
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id={id("logo")}
                    icon={ImageIcon}
                    type="url"
                    inputMode="url"
                    value={values.logo}
                    onChange={set("logo")}
                    onBlur={blur("logo")}
                    placeholder={t("settings.branding.logoPlaceholder")}
                    error={show("logo")}
                    className="flex-1"
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    hidden
                    onChange={handleLogoSelect}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    icon={Camera}
                    loading={uploadingLogo}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {t("settings.branding.upload")}
                  </Button>
                </div>
                {uploadError && <p className="text-[11px] text-danger">{uploadError}</p>}
                <UrlImagePreview
                  src={previewLogo}
                  imgClassName="h-12 w-12 rounded-xl"
                  emptyLabel={t("settings.branding.noLogo")}
                />
              </div>
            </Field>

            <div className="grid gap-5 sm:grid-cols-2">
              <Field
                label={t("settings.branding.emailLabel")}
                htmlFor={`${uid}-email`}
                hint={t("settings.branding.emailHint")}
              >
                <div
                  id={`${uid}-email`}
                  className="flex h-10 items-center gap-2 rounded-xl border border-border/80 bg-surface/80 px-3 text-sm text-muted"
                >
                  <Mail className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1 truncate">{agency.contact_email}</span>
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </div>
              </Field>
              <Field
                label={
                  <>
                    {t("settings.branding.phoneLabel")} <span className="font-normal text-muted">{t("settings.branding.optional")}</span>
                  </>
                }
                htmlFor={id("phone")}
                error={show("phone")}
              >
                <PhoneInput
                  id={id("phone")}
                  value={values.phone}
                  onChange={setValue("phone")}
                  onBlur={blur("phone")}
                  error={Boolean(show("phone"))}
                />
              </Field>
            </div>

            <Field
              label={
                <>
                  {t("settings.branding.websiteLabel")} <span className="font-normal text-muted">{t("settings.branding.optional")}</span>
                </>
              }
              htmlFor={id("website")}
              error={show("website")}
            >
              <Input
                id={id("website")}
                icon={Globe}
                type="url"
                inputMode="url"
                value={values.website}
                onChange={set("website")}
                onBlur={blur("website")}
                placeholder={t("settings.branding.websitePlaceholder")}
                autoComplete="url"
                error={show("website")}
              />
            </Field>

            <Field label={t("settings.branding.languageLabel")} htmlFor={`${uid}-language`} hint={t("settings.branding.languageHint")}>
              <div className="relative">
                <Languages className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <Select
                  id={`${uid}-language`}
                  value={values.language}
                  onChange={(e) => setValues((v) => ({ ...v, language: e.target.value as "en" | "ar" }))}
                  className="pl-9"
                >
                  <option value="en">{t("settings.branding.languageEnglish")}</option>
                  <option value="ar">{t("settings.branding.languageArabic")}</option>
                </Select>
              </div>
            </Field>

            <Field
              label={t("settings.branding.currencyLabel")}
              htmlFor={`${uid}-currency`}
              hint={t("settings.branding.currencyHint")}
            >
              <div className="relative">
                <Coins className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <Select
                  id={`${uid}-currency`}
                  value={values.currency}
                  onChange={(e) => setValues((v) => ({ ...v, currency: e.target.value }))}
                  className="pl-9"
                >
                  {DISPLAY_CURRENCIES.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </Select>
              </div>
            </Field>
          </fieldset>

          {save.error && (
            <div className="mt-5">
              <ErrorNotice message={save.error} />
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {canManage ? (
              <>
                <span className="mr-auto text-[11px] text-muted" aria-live="polite">
                  {dirty ? t("settings.branding.unsavedChanges") : t("settings.branding.allSaved")}
                </span>
                {dirty && (
                  <Button variant="ghost" icon={RotateCcw} onClick={reset} disabled={save.busy}>
                    {t("settings.branding.reset")}
                  </Button>
                )}
                <Button type="submit" icon={Save} loading={save.busy} disabled={!dirty}>
                  {t("settings.branding.save")}
                </Button>
              </>
            ) : (
              <AdminOnlyHint className="mr-auto">{t("settings.branding.adminOnly")}</AdminOnlyHint>
            )}
          </div>
        </form>

        <div className="lg:sticky lg:top-6 lg:self-start">
          <BrandPreview name={values.name} color={previewColor} logoUrl={previewLogo} host={previewHost} />
        </div>
      </div>
    </Card>
  );
}
