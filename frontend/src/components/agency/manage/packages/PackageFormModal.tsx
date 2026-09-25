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

export const PACKAGE_CURRENCIES: { code: string; name: string }[] = [
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British pound" },
  { code: "AED", name: "UAE dirham" },
  { code: "SAR", name: "Saudi riyal" },
  { code: "INR", name: "Indian rupee" },
  { code: "PKR", name: "Pakistani rupee" },
  { code: "TRY", name: "Turkish lira" },
  { code: "CAD", name: "Canadian dollar" },
  { code: "AUD", name: "Australian dollar" },
];

const LIMITS = {
  title: [3, 140],
  destination: [2, 120],
  summary: [10, 2000],
  highlights: 12,
  highlightLength: 160,
  maxPrice: 10_000_000,
} as const;

type FieldName = "title" | "destination" | "duration" | "price" | "currency" | "summary" | "highlights" | "image";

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

function validate(v: FormValues, allowedCurrencies: string[]) {
  const errors: Partial<Record<FieldName, string>> = {};

  const title = v.title.trim();
  if (!title) errors.title = "Give the package a title.";
  else if (title.length < LIMITS.title[0]) errors.title = "Use at least 3 characters.";
  else if (title.length > LIMITS.title[1]) errors.title = `Keep the title to ${LIMITS.title[1]} characters or fewer.`;

  const destination = v.destination.trim();
  if (!destination) errors.destination = "Where does this trip go?";
  else if (destination.length < LIMITS.destination[0]) errors.destination = "Use at least 2 characters.";
  else if (destination.length > LIMITS.destination[1])
    errors.destination = `Keep the destination to ${LIMITS.destination[1]} characters or fewer.`;

  const duration = Number(v.duration);
  if (!v.duration.trim() || !Number.isInteger(duration) || duration < 1 || duration > 90) {
    errors.duration = "Enter a whole number of days from 1 to 90.";
  }

  const price = Number(v.price);
  if (!v.price.trim() || !Number.isFinite(price) || price < 0) errors.price = "Enter a price of 0 or more.";
  else if (price > LIMITS.maxPrice) errors.price = "That price is higher than we can accept.";

  if (!allowedCurrencies.includes(v.currency)) errors.currency = "Choose a currency.";

  const summary = v.summary.trim();
  if (!summary) errors.summary = "Describe the trip in a sentence or two.";
  else if (summary.length < LIMITS.summary[0]) errors.summary = "Write at least 10 characters.";
  else if (summary.length > LIMITS.summary[1])
    errors.summary = `Keep the summary to ${LIMITS.summary[1].toLocaleString("en-US")} characters or fewer.`;

  const highlights = highlightLines(v.highlights);
  if (highlights.length > LIMITS.highlights) {
    errors.highlights = `Add up to ${LIMITS.highlights} highlights — you have ${highlights.length}.`;
  } else {
    const longIndex = highlights.findIndex((h) => h.length > LIMITS.highlightLength);
    if (longIndex >= 0) {
      errors.highlights = `Highlight ${longIndex + 1} is ${highlights[longIndex].length} characters — keep each to ${LIMITS.highlightLength}.`;
    }
  }

  const image = normalizeUrl(v.image);
  if (image.error) errors.image = "Enter a full image link, e.g. https://… ending in .jpg or .png.";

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
  if (!pkg) {
    return (
      <Notice tone="brand" icon={Info} title="Reviewed before it goes live">
        The Plan To Travel team checks every new package. Once approved it appears on your Packages tab and the
        marketplace for its promotion window.
      </Notice>
    );
  }
  switch (pkg.effective_status) {
    case "live":
    case "scheduled":
      return (
        <Notice tone="warning" icon={AlertTriangle} title="This package is approved">
          Saving changes sends it back for review and takes it off the marketplace until re-approved.
        </Notice>
      );
    case "rejected":
      return (
        <Notice tone="info" icon={Info} title="Resubmitting for review">
          Address the reviewer&apos;s note, then save — the package goes back into the review queue.
        </Notice>
      );
    case "expired":
      return (
        <Notice tone="info" icon={Info} title="Resubmitting for review">
          Saving sends the package back for review; the reviewer sets a new promotion window when approving it.
        </Notice>
      );
    default:
      return (
        <Notice tone="info" icon={Info} title="Still in review">
          Your changes are saved to the same review request.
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

  const currencyOptions =
    pkg && !PACKAGE_CURRENCIES.some((c) => c.code === pkg.currency)
      ? [...PACKAGE_CURRENCIES, { code: pkg.currency, name: pkg.currency }]
      : PACKAGE_CURRENCIES;
  const { errors, payload, imageUrl } = validate(
    values,
    currencyOptions.map((c) => c.code)
  );
  const changes = pkg && payload ? changedFields(payload, pkg) : null;
  const unchanged = changes !== null && Object.keys(changes).length === 0;

  const show = (name: FieldName) => (submitted || touched[name] ? errors[name] ?? null : null);
  const set = (name: keyof FormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setValues((v) => ({ ...v, [name]: e.target.value }));
  const blur = (name: FieldName) => () => setTouched((t) => ({ ...t, [name]: true }));

  const summaryLength = values.summary.trim().length;
  const highlights = highlightLines(values.highlights);

  const canGenerate = Boolean(values.title.trim() && values.destination.trim() && values.duration.trim() && !errors.duration);

  async function generateWithAi() {
    if (!canGenerate) {
      setTouched((t) => ({ ...t, title: true, destination: true, duration: true }));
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
    setTouched((t) => ({ ...t, summary: true, highlights: true }));
    toast.success("Drafted a summary and highlights — review and edit as you like.");
  }

  async function handlePhotoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // allow re-selecting the same file later
    if (files.length === 0) return;
    const room = 10 - values.gallery.length;
    if (room <= 0) {
      setUploadError("You've reached the 10-photo limit — remove one to add another.");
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
      setUploadError(err instanceof ApiError ? err.message : "Upload failed — please try again.");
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
      title={pkg ? "Edit package" : "New package"}
      description={
        pkg ? `Editing “${pkg.title}”` : "Describe the trip the way you'd pitch it to a traveller."
      }
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[11px] text-muted">
            {pkg && unchanged ? "No changes yet." : "Submitted packages are reviewed before going live."}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close} disabled={save.busy}>
              Cancel
            </Button>
            <Button type="submit" form={formId} icon={Send} loading={save.busy} disabled={Boolean(pkg && unchanged)}>
              {pkg ? "Save & resubmit" : "Submit for review"}
            </Button>
          </div>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-5">
        <EditNotice pkg={pkg} />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Package title" htmlFor={ids.title} error={show("title")} className="sm:col-span-2">
            <Input
              id={ids.title}
              value={values.title}
              onChange={set("title")}
              onBlur={blur("title")}
              maxLength={LIMITS.title[1] + 20}
              placeholder="e.g. 7 nights in Bali — villas, temples & beaches"
              error={show("title")}
              autoFocus
            />
          </Field>
          <Field label="Destination" htmlFor={ids.destination} error={show("destination")} className="sm:col-span-2">
            <Input
              id={ids.destination}
              value={values.destination}
              onChange={set("destination")}
              onBlur={blur("destination")}
              maxLength={LIMITS.destination[1] + 20}
              placeholder="e.g. Bali, Indonesia"
              error={show("destination")}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Duration (days)" htmlFor={ids.duration} error={show("duration")}>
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
          <Field label="Price" htmlFor={ids.price} error={show("price")} hint="Whole trip price shown to travellers.">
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
          <Field label="Currency" htmlFor={ids.currency} error={show("currency")}>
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
              <span>Summary</span>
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
          hint={
            canGenerate
              ? "What's included, who it's for and why it's special — or let AI draft this and the highlights below from the title and destination above."
              : "Fill in the title, destination and duration above to enable AI drafting."
          }
        >
          <div className="relative">
            <Textarea
              id={ids.summary}
              value={values.summary}
              onChange={set("summary")}
              onBlur={blur("summary")}
              rows={5}
              placeholder="Five-star villas in Ubud and Seminyak, daily breakfast, private airport transfers and a guided temple day…"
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
                title={canGenerate ? "Draft a summary and highlights with AI" : "Fill in the title, destination and duration first"}
                className="shadow-sm"
              >
                {generateCopy.busy ? "Generating…" : "Generate with AI"}
              </Button>
            </div>
          </div>
          {generateCopy.error && <p className="mt-1.5 text-[11px] font-medium text-danger">{generateCopy.error}</p>}
        </Field>

        <Field
          label={
            <span className="flex items-center justify-between gap-2">
              <span>
                Highlights <span className="font-normal text-muted">(one per line)</span>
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
          hint="Short selling points shown as chips — up to 12, each 160 characters or fewer."
        >
          <Textarea
            id={ids.highlights}
            value={values.highlights}
            onChange={set("highlights")}
            onBlur={blur("highlights")}
            rows={4}
            placeholder={"Private pool villa\nSunrise trek to Mount Batur\nAirport transfers included"}
            error={show("highlights")}
          />
        </Field>

        <Field
          label={
            <>
              Photos <span className="font-normal text-muted">(optional, up to 10)</span>
            </>
          }
          hint="Upload from your computer, or paste a link below. The first photo is used as the cover shown on cards; click another to make it the cover instead."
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
                        {isCover ? "Cover photo" : "Set as cover"}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeGalleryPhoto(url)}
                        aria-label="Remove photo"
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
                {uploadingPhoto ? "Uploading…" : "Upload from computer"}
              </Button>
              <span className="text-[11px] text-muted">JPEG, PNG, WEBP or GIF, up to 15 MB each.</span>
            </div>
            {uploadError && <p className="text-[11px] font-medium text-danger">{uploadError}</p>}

            <Field
              label={<span className="text-xs font-medium text-muted">Or paste a cover photo link</span>}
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
                    ? "The current image will be removed when you save."
                    : "No photo yet — a branded cover will be used until you add one."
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
