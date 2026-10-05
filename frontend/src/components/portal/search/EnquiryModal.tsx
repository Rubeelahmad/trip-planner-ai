"use client";

import { useState, type FormEvent } from "react";
import { CalendarDays, CheckCircle2, Mail, MapPin, MessageCircle, User, Users } from "lucide-react";
import { publicApi, type PublicPackage } from "@/lib/b2bApi";
import { ApiError } from "@/lib/api";
import { getStoredLeadInfo, isValidPhone, setStoredLeadInfo } from "@/lib/leadInfo";
import { Button, ErrorNotice, Field, Input, Modal, Textarea } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { toast } from "@/components/ui/toast";
import { plural, todayYmd, whatsappHref } from "@/components/portal/search/utils";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

interface EnquiryForm {
  name: string;
  email: string;
  phone: string;
  travelers: string;
  travelDate: string;
  message: string;
}

type FieldKey = keyof EnquiryForm;
type EnquiryErrors = Partial<Record<FieldKey, string>>;

const MESSAGE_MAX = 2000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FORM_ID = "package-enquiry-form";
const FIELD_ORDER: FieldKey[] = ["name", "email", "phone", "travelers", "travelDate", "message"];
const fieldId = (key: FieldKey) => `enquiry-${key}`;

/** Mirrors EnquiryRequest in app/platform/schemas.py. */
function validate(form: EnquiryForm, today: string, t: (key: string) => string): EnquiryErrors {
  const errors: EnquiryErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = t("enquiry.errNameRequired");
  else if (name.length < 2) errors.name = t("enquiry.errNameMin");
  else if (name.length > 120) errors.name = t("enquiry.errNameMax");

  const email = form.email.trim();
  if (!email) errors.email = t("enquiry.errEmailRequired");
  else if (!EMAIL_RE.test(email) || email.length > 254) errors.email = t("leadCapture.emailInvalid");

  const phone = form.phone.trim();
  if (!phone) errors.phone = t("enquiry.errPhoneRequired");
  else if (!isValidPhone(phone)) errors.phone = t("enquiry.errPhoneInvalid");

  const travelers = form.travelers.trim();
  if (travelers) {
    const n = Number(travelers);
    if (!Number.isInteger(n) || n < 1 || n > 50) errors.travelers = t("enquiry.errTravelersRange");
  }

  if (form.travelDate && form.travelDate < today) errors.travelDate = t("enquiry.errTravelDateFuture");
  if (form.message.trim().length > MESSAGE_MAX) {
    errors.message = t("enquiry.errMessageMax").replace("{max}", String(MESSAGE_MAX));
  }
  return errors;
}

export default function EnquiryModal({
  pkg,
  onClose,
  onUnavailable,
}: {
  pkg: PublicPackage;
  onClose: () => void;
  /** The package was withdrawn or its promotion ended (404). */
  onUnavailable: () => void;
}) {
  const { t } = useLanguage();
  const [today] = useState(todayYmd);
  const [form, setForm] = useState<EnquiryForm>(() => {
    const saved = getStoredLeadInfo();
    return { name: saved.name, email: saved.email, phone: saved.phone, travelers: "2", travelDate: "", message: "" };
  });
  const [errors, setErrors] = useState<EnquiryErrors>({});
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [sent, setSent] = useState<{ name: string; agency: string; email: string } | null>(null);

  function setField(key: FieldKey, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const errs = validate(form, todayYmd(), t);
    setErrors(errs);
    const firstInvalid = FIELD_ORDER.find((k) => errs[k]);
    if (firstInvalid) {
      document.getElementById(fieldId(firstInvalid))?.focus();
      return;
    }

    const body = {
      name: form.name.trim(),
      email: form.email.trim().toLowerCase(),
      phone: form.phone.trim(),
      travelers: form.travelers.trim() ? Number(form.travelers.trim()) : null,
      travel_date: form.travelDate || null,
      message: form.message.trim() || null,
    };
    setBusy(true);
    setApiError(null);
    try {
      const res = await publicApi.enquire(pkg.id, body);
      setStoredLeadInfo({ name: body.name, email: body.email, phone: body.phone });
      setSent({ name: body.name, agency: res.agency_name || pkg.agency_name, email: body.email });
      toast.success(t("enquiry.toastSent").replace("{agency}", res.agency_name || pkg.agency_name));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setGone(true);
        setApiError(err.message || t("enquiry.unavailableMessage"));
      } else {
        setApiError(err instanceof Error ? err.message : t("enquiry.sendFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    const firstName = sent.name.split(/\s+/)[0] || sent.name;
    return (
      <Modal
        open
        onClose={onClose}
        title={t("enquiry.sentTitle")}
        footer={<Button onClick={onClose}>{t("enquiry.done")}</Button>}
      >
        <div className="flex flex-col items-center px-2 py-6 text-center" role="status">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-success/12 text-success">
            <CheckCircle2 className="h-8 w-8" />
          </span>
          <h3 className="mt-4 text-lg font-bold tracking-tight">{t("enquiry.thanksGreeting").replace("{name}", firstName)}</h3>
          <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-foreground/80">
            {t("enquiry.agencyWillContact").replace("{agency}", sent.agency)}
          </p>
          <p className="mt-3 max-w-sm text-xs leading-relaxed text-muted">
            {t("enquiry.sentDetailsPrefix")} <span className="font-semibold text-foreground">{pkg.title}</span>{" "}
            {t("enquiry.sentDetailsSuffix")} (<span className="font-medium text-foreground">{sent.email}</span>).
          </p>
        </div>
      </Modal>
    );
  }

  const messageLength = form.message.length;
  const whatsapp = whatsappHref(pkg.agency_whatsapp_number, `Hi! I'm interested in "${pkg.title}" (${pkg.destination}).`);

  return (
    <Modal
      open
      onClose={onClose}
      title={t("enquiry.title")}
      description={
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" />
          {pkg.title} · {plural(pkg.duration_days, "day")}
        </span>
      }
      footer={
        gone ? (
          <Button onClick={onUnavailable}>{t("enquiry.backToPackages")}</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" form={FORM_ID} loading={busy}>
              {busy ? t("enquiry.sending") : t("enquiry.send")}
            </Button>
          </>
        )
      }
    >
      {gone ? (
        <div className="py-2">
          <ErrorNotice message={apiError ?? t("enquiry.unavailableMessage")} />
          <p className="mt-3 text-sm text-muted">{t("enquiry.unavailableHint")}</p>
        </div>
      ) : (
        <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="text-sm text-muted">
              {t("enquiry.shareDetailsPrefix")}{" "}
              <span className="font-semibold text-foreground">{pkg.agency_name}</span>{" "}
              {t("enquiry.shareDetailsSuffix")}
            </p>
            {whatsapp && (
              <a
                href={whatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-success/30 bg-success/8 px-3 py-1.5 text-xs font-semibold text-success hover:bg-success/12"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                {t("enquiry.whatsappCta")}
              </a>
            )}
          </div>

          {apiError && <ErrorNotice message={apiError} />}

          <Field label={t("leadCapture.name")} htmlFor={fieldId("name")} error={errors.name}>
            <Input
              id={fieldId("name")}
              icon={User}
              value={form.name}
              onChange={(e) => setField("name", e.target.value)}
              error={errors.name}
              autoComplete="name"
              maxLength={120}
              placeholder={t("enquiry.namePlaceholder")}
              aria-invalid={errors.name ? true : undefined}
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("leadCapture.email")} htmlFor={fieldId("email")} error={errors.email}>
              <Input
                id={fieldId("email")}
                icon={Mail}
                type="email"
                inputMode="email"
                value={form.email}
                onChange={(e) => setField("email", e.target.value)}
                error={errors.email}
                autoComplete="email"
                maxLength={254}
                placeholder={t("enquiry.emailPlaceholder")}
                aria-invalid={errors.email ? true : undefined}
              />
            </Field>
            <Field label={t("enquiry.phoneLabel")} htmlFor={fieldId("phone")} error={errors.phone}>
              <PhoneInput
                id={fieldId("phone")}
                value={form.phone}
                onChange={(v) => setField("phone", v)}
                error={Boolean(errors.phone)}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("enquiry.travelersLabel")}
              htmlFor={fieldId("travelers")}
              error={errors.travelers}
              hint={t("enquiry.travelersHint")}
            >
              <Input
                id={fieldId("travelers")}
                icon={Users}
                type="number"
                inputMode="numeric"
                min={1}
                max={50}
                step={1}
                value={form.travelers}
                onChange={(e) => setField("travelers", e.target.value)}
                error={errors.travelers}
                aria-invalid={errors.travelers ? true : undefined}
              />
            </Field>
            <Field
              label={t("enquiry.travelDateLabel")}
              htmlFor={fieldId("travelDate")}
              error={errors.travelDate}
              hint={t("enquiry.optionalHint")}
            >
              <Input
                id={fieldId("travelDate")}
                icon={CalendarDays}
                type="date"
                min={today}
                value={form.travelDate}
                onChange={(e) => setField("travelDate", e.target.value)}
                error={errors.travelDate}
                className="scheme-light dark:scheme-dark"
                aria-invalid={errors.travelDate ? true : undefined}
              />
            </Field>
          </div>

          <Field
            label={t("enquiry.messageLabel")}
            htmlFor={fieldId("message")}
            error={errors.message}
            hint={
              <span className="flex justify-between gap-2">
                <span>{t("enquiry.messageHint")}</span>
                <span className="tabular-nums">
                  {messageLength}/{MESSAGE_MAX}
                </span>
              </span>
            }
          >
            <Textarea
              id={fieldId("message")}
              value={form.message}
              onChange={(e) => setField("message", e.target.value)}
              error={errors.message}
              rows={4}
              maxLength={MESSAGE_MAX}
              placeholder={t("enquiry.messagePlaceholder")}
              aria-invalid={errors.message ? true : undefined}
            />
          </Field>

          <p className="text-[11px] leading-relaxed text-muted">
            {t("enquiry.detailsSharedPrefix")} {pkg.agency_name} {t("enquiry.detailsSharedSuffix")}
          </p>
        </form>
      )}
    </Modal>
  );
}
