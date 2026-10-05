"use client";

import { useId, useRef, useState } from "react";
import clsx from "clsx";
import { AlertTriangle, Camera, Info, Link2, Send, Sparkles, X } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal, Notice, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useMutation } from "@/lib/useApi";
import { ApiError } from "@/lib/api";
import { agencyApi, type PackageInput, type TravelPackage } from "@/lib/b2bApi";
import { normalizeUrl, UrlImagePreview } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const CURRENCY_CODES = ["USD", "EUR", "GBP", "AED", "SAR", "INR", "PKR", "TRY", "CAD", "AUD"] as const;

const LIMITS = {
  title: [3, 140],
  destination: [2, 120],
  summary: [10, 2000],
  highlights: 12,
  highlightLength: 160,
  maxPrice: 10_000_000,
} as const;

type FieldName = "title" | "destination" | "duration" | "price" | "currency" | "summary" | "highlights" | "image";

function packageCurrencies(t: (key: string) => string): { code: string; name: string }[] {
  return CURRENCY_CODES.map((code) => ({ code, name: t(`packages.currency.${code.toLowerCase()}`) }));
}

interface FormValues {
  title: string;
  destination: string;
  duration: string;
  price: string;
  currency: string;
  summary: string;
  highlights: string;
  image: string;
  gallery: string[];
}

function initialValues(pkg: TravelPackage | null): FormValues {
  return {
    title: pkg?.title ?? "",
    destination: pkg?.destination ?? "",
    duration: pkg ? String(pkg.duration_days) : "",
    price: pkg ? String(pkg.price) : "",
    currency: pkg?.currency ?? "USD",
    summary: pkg?.summary ?? "",
    highlights: pkg?.highlights.join("\n") ?? "",
    image: pkg?.image_url ?? "",
    gallery: pkg?.gallery_urls ?? [],
  };
}

function highlightLines(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function validate(t: (key: string) => string, v: FormValues, allowedCurrencies: string[]) {
  const errors: Partial<Record<FieldName, string>> = {};
  const maxSuffix = t("packages.errMaxSuffix");

  const title = v.title.trim();
  if (!title) errors.title = t("packages.errTitleRequired");
  else if (title.length < LIMITS.title[0]) errors.title = t("packages.errAtLeast3");
  else if (title.length > LIMITS.title[1])
    errors.title = `${t("packages.errTitleMaxPrefix")} ${LIMITS.title[1]} ${maxSuffix}`;

  const destination = v.destination.trim();
  if (!destination) errors.destination = t("packages.errDestinationRequired");
  else if (destination.length < LIMITS.destination[0]) errors.destination = t("packages.errAtLeast2");
  else if (destination.length > LIMITS.destination[1])
    errors.destination = `${t("packages.errDestinationMaxPrefix")} ${LIMITS.destination[1]} ${maxSuffix}`;

  const duration = Number(v.duration);
  if (!v.duration.trim() || !Number.isInteger(duration) || duration < 1 || duration > 90) {
    errors.duration = t("packages.errDuration");
  }

  const price = Number(v.price);
  if (!v.price.trim() || !Number.isFinite(price) || price < 0) errors.price = t("packages.errPriceRequired");
  else if (price > LIMITS.maxPrice) errors.price = t("packages.errPriceMax");

  if (!allowedCurrencies.includes(v.currency)) errors.currency = t("packages.errCurrency");

  const summary = v.summary.trim();
  if (!summary) errors.summary = t("packages.errSummaryRequired");
  else if (summary.length < LIMITS.summary[0]) errors.summary = t("packages.errSummaryMin");
  else if (summary.length > LIMITS.summary[1])
    errors.summary = `${t("packages.errSummaryMaxPrefix")} ${LIMITS.summary[1].toLocaleString("en-US")} ${maxSuffix}`;

  const highlights = highlightLines(v.highlights);
  if (highlights.length > LIMITS.highlights) {
    errors.highlights = `${t("packages.errHighlightsMaxPrefix")} ${LIMITS.highlights} ${t("packages.errHighlightsMaxMid")} ${highlights.length}.`;
  } else {
    const longIndex = highlights.findIndex((h) => h.length > LIMITS.highlightLength);
    if (longIndex >= 0) {
      errors.highlights = `${t("packages.errHighlightLenPrefix")} ${longIndex + 1} ${t("packages.errHighlightLenMid1")} ${
        highlights[longIndex].length
      } ${t("packages.errHighlightLenMid2")} ${LIMITS.highlightLength}.`;
    }
  }

  const image = normalizeUrl(v.image);
  if (image.error) errors.image = t("packages.errImage");

  const valid = Object.keys(errors).length === 0;
  const payload: PackageInput | null = valid
    ? {
        title,
        destination,
        duration_days: duration,
        price: Math.round(price * 100) / 100,
        currency: v.currency,
        summary,
        highlights,
        image_url: image.value,
        gallery_urls: v.gallery,
      }
    : null;
  return { errors, payload, imageUrl: image.value };
}

/** Only the fields that differ from the saved package (the PATCH contract). */
function changedFields(next: PackageInput, saved: TravelPackage): Partial<PackageInput> {
  const out: Partial<PackageInput> = {};
  if (next.title !== saved.title) out.title = next.title;
  if (next.destination !== saved.destination) out.destination = next.destination;
  if (next.duration_days !== saved.duration_days) out.duration_days = next.duration_days;
  if (next.price !== saved.price) out.price = next.price;
  if (next.currency !== saved.currency) out.currency = next.currency;
  if (next.summary !== saved.summary) out.summary = next.summary;
  if (JSON.stringify(next.highlights) !== JSON.stringify(saved.highlights)) out.highlights = next.highlights;
  if ((next.image_url ?? null) !== (saved.image_url ?? null)) out.image_url = next.image_url;
  if (JSON.stringify(next.gallery_urls) !== JSON.stringify(saved.gallery_urls)) out.gallery_urls = next.gallery_urls;
  return out;
}

async function savePackage(id: number | null, body: Partial<PackageInput>): Promise<TravelPackage> {
  return id === null ? agencyApi.createPackage(body as PackageInput) : agencyApi.updatePackage(id, body);
}

function EditNotice({ pkg }: { pkg: TravelPackage | null }) {
  const { t } = useLanguage();
  if (!pkg) {
    return (
      <Notice tone="brand" icon={Info} title={t("packages.reviewedTitle")}>
        {t("packages.reviewedBody")}
      </Notice>
    );
  }
  switch (pkg.effective_status) {
    case "live":
    case "scheduled":
      return (
        <Notice tone="warning" icon={AlertTriangle} title={t("packages.approvedTitle")}>
          {t("packages.approvedBody")}
        </Notice>
      );
    case "rejected":
      return (
        <Notice tone="info" icon={Info} title={t("packages.resubmittingTitle")}>
          {t("packages.resubmitRejectedBody")}
        </Notice>
      );
    case "expired":
      return (
        <Notice tone="info" icon={Info} title={t("packages.resubmittingTitle")}>
          {t("packages.resubmitExpiredBody")}
        </Notice>
      );
    default:
      return (
        <Notice tone="info" icon={Info} title={t("packages.stillInReviewTitle")}>
          {t("packages.stillInReviewBody")}
        </Notice>
      );
  }
}

export default function PackageFormModal({
  pkg,
  onClose,
  onSaved,
}: {
  /** null = create a new package. */
  pkg: TravelPackage | null;
  onClose: () => void;
  onSaved: (saved: TravelPackage, created: boolean) => void;
}) {
  const { t } = useLanguage();
  const formId = useId();
  const ids = {
    title: `${formId}-title`,
    destination: `${formId}-destination`,
    duration: `${formId}-duration`,
    price: `${formId}-price`,
    currency: `${formId}-currency`,
    summary: `${formId}-summary`,
    highlights: `${formId}-highlights`,
    image: `${formId}-image`,
  };
  const [values, setValues] = useState<FormValues>(() => initialValues(pkg));
  const [touched, setTouched] = useState<Partial<Record<FieldName, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const save = useMutation(savePackage);
  const generateCopy = useMutation(agencyApi.generatePackageCopy);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const packageCurrencyOptions = packageCurrencies(t);
  const currencyOptions =
    pkg && !packageCurrencyOptions.some((c) => c.code === pkg.currency)
      ? [...packageCurrencyOptions, { code: pkg.currency, name: pkg.currency }]
      : packageCurrencyOptions;
  const { errors, payload, imageUrl } = validate(
    t,
    values,
    currencyOptions.map((c) => c.code)
  );
  const changes = pkg && payload ? changedFields(payload, pkg) : null;
  const unchanged = changes !== null && Object.keys(changes).length === 0;

  const show = (name: FieldName) => (submitted || touched[name] ? errors[name] ?? null : null);
  const set = (name: keyof FormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setValues((v) => ({ ...v, [name]: e.target.value }));
  const blur = (name: FieldName) => () => setTouched((prev) => ({ ...prev, [name]: true }));

  const summaryLength = values.summary.trim().length;
  const highlights = highlightLines(values.highlights);

  const canGenerate = Boolean(values.title.trim() && values.destination.trim() && values.duration.trim() && !errors.duration);

  async function generateWithAi() {
    if (!canGenerate) {
      setTouched((prev) => ({ ...prev, title: true, destination: true, duration: true }));
      return;
    }
    const result = await generateCopy.run({
      title: values.title.trim(),
      destination: values.destination.trim(),
      duration_days: Number(values.duration),
      notes: values.summary.trim() || values.highlights.trim() || undefined,
    });
    if (!result) return;
    setValues((v) => ({ ...v, summary: result.summary, highlights: result.highlights.join("\n") }));
    setTouched((prev) => ({ ...prev, summary: true, highlights: true }));
    toast.success(t("packages.toastDrafted"));
  }

  async function handlePhotoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // allow re-selecting the same file later
    if (files.length === 0) return;
    const room = 10 - values.gallery.length;
    if (room <= 0) {
      setUploadError(t("packages.err10PhotoLimit"));
      return;
    }
    setUploadError(null);
    setUploadingPhoto(true);
    try {
      const urls: string[] = [];
      for (const file of files.slice(0, room)) {
        const { url } = await agencyApi.uploadFile(file);
        urls.push(url);
      }
      setValues((v) => ({
        ...v,
        gallery: [...v.gallery, ...urls],
        image: v.image.trim() ? v.image : urls[0], // first photo becomes the cover if none is set yet
      }));
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : t("packages.errUploadFailed"));
    } finally {
      setUploadingPhoto(false);
    }
  }

  function removeGalleryPhoto(url: string) {
    setValues((v) => ({ ...v, gallery: v.gallery.filter((u) => u !== url) }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!payload) return;
    const body = pkg ? changes ?? {} : payload;
    if (pkg && Object.keys(body).length === 0) return;
    const saved = await save.run(pkg ? pkg.id : null, body);
    if (saved) onSaved(saved, pkg === null);
  }

  const close = () => {
    if (!save.busy) onClose();
  };

  return (
    <Modal
      open
      onClose={close}
      size="lg"
      title={pkg ? t("packages.editPackageTitle") : t("packages.newPackage")}
      description={
        pkg ? `${t("packages.editingPrefix")} “${pkg.title}”` : t("packages.describeTripPlaceholder")
      }
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[11px] text-muted">
            {pkg && unchanged ? t("packages.noChangesYet") : t("packages.submittedReviewNote")}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close} disabled={save.busy}>
              {t("packages.cancel")}
            </Button>
            <Button type="submit" form={formId} icon={Send} loading={save.busy} disabled={Boolean(pkg && unchanged)}>
              {pkg ? t("packages.saveResubmit") : t("packages.submitForReview")}
            </Button>
          </div>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-5">
        <EditNotice pkg={pkg} />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("packages.fieldTitle")} htmlFor={ids.title} error={show("title")} className="sm:col-span-2">
            <Input
              id={ids.title}
              value={values.title}
              onChange={set("title")}
              onBlur={blur("title")}
              maxLength={LIMITS.title[1] + 20}
              placeholder={t("packages.titlePlaceholder")}
              error={show("title")}
              autoFocus
            />
          </Field>
          <Field label={t("packages.fieldDestination")} htmlFor={ids.destination} error={show("destination")} className="sm:col-span-2">
            <Input
              id={ids.destination}
              value={values.destination}
              onChange={set("destination")}
              onBlur={blur("destination")}
              maxLength={LIMITS.destination[1] + 20}
              placeholder={t("packages.destinationPlaceholder")}
              error={show("destination")}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("packages.fieldDuration")} htmlFor={ids.duration} error={show("duration")}>
            <Input
              id={ids.duration}
              type="number"
              inputMode="numeric"
              min={1}
              max={90}
              step={1}
              value={values.duration}
              onChange={set("duration")}
              onBlur={blur("duration")}
              placeholder="7"
              error={show("duration")}
              className="tabular-nums"
            />
          </Field>
          <Field label={t("packages.fieldPrice")} htmlFor={ids.price} error={show("price")} hint={t("packages.priceHint")}>
            <Input
              id={ids.price}
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={values.price}
              onChange={set("price")}
              onBlur={blur("price")}
              placeholder="1299"
              error={show("price")}
              className="tabular-nums"
            />
          </Field>
          <Field label={t("packages.fieldCurrency")} htmlFor={ids.currency} error={show("currency")}>
            <Select
              id={ids.currency}
              value={values.currency}
              onChange={set("currency")}
              onBlur={blur("currency")}
              error={show("currency")}
            >
              {currencyOptions.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field
          label={
            <span className="flex items-center justify-between gap-2">
              <span>{t("packages.fieldSummary")}</span>
              <span
                className={clsx(
                  "font-medium tabular-nums",
                  summaryLength > LIMITS.summary[1] ? "text-danger" : "text-muted"
                )}
                aria-live="polite"
              >
                {summaryLength.toLocaleString("en-US")}/{LIMITS.summary[1].toLocaleString("en-US")}
              </span>
            </span>
          }
          htmlFor={ids.summary}
          error={show("summary")}
          hint={canGenerate ? t("packages.summaryHintReady") : t("packages.summaryHintDisabled")}
        >
          <div className="relative">
            <Textarea
              id={ids.summary}
              value={values.summary}
              onChange={set("summary")}
              onBlur={blur("summary")}
              rows={5}
              placeholder={t("packages.summaryPlaceholder")}
              error={show("summary")}
              className="pb-11"
            />
            <div className="absolute bottom-2 left-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={Sparkles}
                loading={generateCopy.busy}
                onClick={generateWithAi}
                disabled={!canGenerate}
                title={canGenerate ? t("packages.generateTitleEnabled") : t("packages.generateTitleDisabled")}
                className="shadow-sm"
              >
                {generateCopy.busy ? t("packages.generating") : t("packages.generateWithAi")}
              </Button>
            </div>
          </div>
          {generateCopy.error && <p className="mt-1.5 text-[11px] font-medium text-danger">{generateCopy.error}</p>}
        </Field>

        <Field
          label={
            <span className="flex items-center justify-between gap-2">
              <span>
                {t("packages.fieldHighlights")} <span className="font-normal text-muted">{t("packages.onePerLine")}</span>
              </span>
              <span
                className={clsx(
                  "font-medium tabular-nums",
                  highlights.length > LIMITS.highlights ? "text-danger" : "text-muted"
                )}
              >
                {highlights.length}/{LIMITS.highlights}
              </span>
            </span>
          }
          htmlFor={ids.highlights}
          error={show("highlights")}
          hint={t("packages.highlightsHint")}
        >
          <Textarea
            id={ids.highlights}
            value={values.highlights}
            onChange={set("highlights")}
            onBlur={blur("highlights")}
            rows={4}
            placeholder={t("packages.highlightsPlaceholder")}
            error={show("highlights")}
          />
        </Field>

        <Field
          label={
            <>
              {t("packages.fieldPhotos")} <span className="font-normal text-muted">{t("packages.optionalUpTo10")}</span>
            </>
          }
          hint={t("packages.photosHint")}
        >
          <div className="space-y-3">
            {values.gallery.length > 0 && (
              <ul className="flex flex-wrap gap-2.5">
                {values.gallery.map((url) => {
                  const isCover = url === values.image.trim();
                  return (
                    <li key={url} className="group relative h-20 w-28 shrink-0 overflow-hidden rounded-xl border border-border">
                      {/* eslint-disable-next-line @next/next/no-img-element -- our own uploaded/pasted photo URL */}
                      <img src={url} alt="" className="h-full w-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setValues((v) => ({ ...v, image: url }))}
                        className={clsx(
                          "absolute inset-x-0 bottom-0 truncate px-1.5 py-1 text-left text-[10px] font-semibold transition",
                          isCover ? "bg-brand text-brand-foreground" : "bg-black/55 text-white opacity-0 group-hover:opacity-100"
                        )}
                      >
                        {isCover ? t("packages.coverPhoto") : t("packages.setAsCover")}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeGalleryPhoto(url)}
                        aria-label={t("packages.removePhoto")}
                        className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white opacity-0 transition hover:bg-danger group-hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                hidden
                onChange={handlePhotoSelect}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={Camera}
                loading={uploadingPhoto}
                disabled={values.gallery.length >= 10}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploadingPhoto ? t("packages.uploading") : t("packages.uploadFromComputer")}
              </Button>
              <span className="text-[11px] text-muted">{t("packages.photoFormats")}</span>
            </div>
            {uploadError && <p className="text-[11px] font-medium text-danger">{uploadError}</p>}

            <Field
              label={<span className="text-xs font-medium text-muted">{t("packages.pasteCoverLink")}</span>}
              htmlFor={ids.image}
              error={show("image")}
            >
              <Input
                id={ids.image}
                icon={Link2}
                type="url"
                inputMode="url"
                value={values.image}
                onChange={set("image")}
                onBlur={blur("image")}
                placeholder="https://…/cover.jpg"
                error={show("image")}
              />
            </Field>
            {values.gallery.length === 0 && (
              <UrlImagePreview
                src={imageUrl}
                imgClassName="h-16 w-28 rounded-xl"
                emptyLabel={
                  pkg?.image_url && !values.image.trim()
                    ? t("packages.imageWillBeRemoved")
                    : t("packages.noPhotoYet")
                }
              />
            )}
          </div>
        </Field>

        {save.error && <ErrorNotice message={save.error} />}
      </form>
    </Modal>
  );
}
