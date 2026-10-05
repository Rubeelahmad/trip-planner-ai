"use client";

import { useState, type FormEvent } from "react";
import { Building2, CalendarClock, CheckCircle2, Mail, User } from "lucide-react";
import { publicApi } from "@/lib/b2bApi";
import { isValidPhone } from "@/lib/leadInfo";
import { Button, ErrorNotice, Field, Input, Modal, Textarea } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { toast } from "@/components/ui/toast";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

interface DemoForm {
  name: string;
  email: string;
  phone: string;
  agencyName: string;
  slots: string[];
  notes: string;
}

type FieldKey = keyof Omit<DemoForm, "slots">;
type DemoErrors = Partial<Record<FieldKey, string>>;

const NOTES_MAX = 500;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FORM_ID = "demo-request-form";
const FIELD_ORDER: FieldKey[] = ["name", "email", "phone"];
const fieldId = (key: string) => `demo-${key}`;

function validate(t: (key: string) => string, form: DemoForm): DemoErrors {
  const errors: DemoErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = t("enquiry.errNameRequired");
  else if (name.length < 2) errors.name = t("enquiry.errNameMin");

  const email = form.email.trim();
  if (!email) errors.email = t("forAgencies.demoModal.errEmailRequired");
  else if (!EMAIL_RE.test(email) || email.length > 254) errors.email = t("team.errEmailInvalid");

  const phone = form.phone.trim();
  if (!phone) errors.phone = t("forAgencies.demoModal.errPhoneRequired");
  else if (!isValidPhone(phone)) errors.phone = t("enquiry.errPhoneInvalid");

  return errors;
}

/** The "Request a demo" button's form — a lightweight lead-in for an
 * agency that isn't ready to sign up yet but wants a walkthrough first.
 * Not tied to an agency account; submits to the public, unauthenticated
 * /api/public/demo-request endpoint (see app/platform/schemas.py's
 * DemoRequestCreate). */
export default function DemoRequestModal({ onClose }: { onClose: () => void }) {
  const { t } = useLanguage();
  const SLOT_OPTIONS = [
    t("forAgencies.demoModal.slotMornings"),
    t("forAgencies.demoModal.slotAfternoons"),
    t("forAgencies.demoModal.slotEvenings"),
    t("forAgencies.demoModal.slotWeekends"),
  ];
  const [form, setForm] = useState<DemoForm>({
    name: "", email: "", phone: "", agencyName: "", slots: [], notes: "",
  });
  const [errors, setErrors] = useState<DemoErrors>({});
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  function setField(key: FieldKey, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  function toggleSlot(slot: string) {
    setForm((f) => ({
      ...f,
      slots: f.slots.includes(slot) ? f.slots.filter((s) => s !== slot) : [...f.slots, slot],
    }));
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const errs = validate(t, form);
    setErrors(errs);
    const firstInvalid = FIELD_ORDER.find((k) => errs[k]);
    if (firstInvalid) {
      document.getElementById(fieldId(firstInvalid))?.focus();
      return;
    }

    setBusy(true);
    setApiError(null);
    try {
      await publicApi.requestDemo({
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        phone: form.phone.trim(),
        agency_name: form.agencyName.trim() || null,
        preferred_slots: form.slots,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        notes: form.notes.trim() || null,
      });
      setSent(true);
      toast.success(t("forAgencies.demoModal.toastSent"));
    } catch (err) {
      setApiError(err instanceof Error ? err.message : t("forAgencies.demoModal.sendFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <Modal
        open
        onClose={onClose}
        title={t("forAgencies.demoModal.sentTitle")}
        footer={<Button onClick={onClose}>{t("forAgencies.demoModal.done")}</Button>}
      >
        <div className="flex flex-col items-center px-2 py-6 text-center" role="status">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-success/12 text-success">
            <CheckCircle2 className="h-8 w-8" />
          </span>
          <h3 className="mt-4 text-lg font-bold tracking-tight">
            {t("enquiry.thanksGreeting").replace("{name}", form.name.split(/\s+/)[0])}
          </h3>
          <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-foreground/80">
            {t("forAgencies.demoModal.willReachOut").replace("{email}", form.email)}
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t("forAgencies.demoModal.title")}
      description={t("forAgencies.demoModal.description")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={FORM_ID} loading={busy}>
            {busy ? t("forAgencies.demoModal.sending") : t("forAgencies.demoModal.submit")}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="space-y-4">
        {apiError && <ErrorNotice message={apiError} />}

        <Field label={t("leadCapture.name")} htmlFor={fieldId("name")} error={errors.name}>
          <Input
            id={fieldId("name")}
            icon={User}
            autoFocus
            value={form.name}
            onChange={(e) => setField("name", e.target.value)}
            error={errors.name}
            autoComplete="name"
            maxLength={120}
            placeholder={t("forAgencies.demoModal.namePlaceholder")}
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

        <Field
          label={t("settings.branding.nameLabel")}
          htmlFor={fieldId("agencyName")}
          hint={t("forAgencies.demoModal.optionalHintPlain")}
        >
          <Input
            id={fieldId("agencyName")}
            icon={Building2}
            value={form.agencyName}
            onChange={(e) => setField("agencyName", e.target.value)}
            maxLength={120}
            placeholder={t("forAgencies.demoModal.agencyNamePlaceholder")}
          />
        </Field>

        <div>
          <p className="mb-2 flex items-center gap-1.5 text-sm font-medium">
            <CalendarClock className="h-4 w-4 text-brand" aria-hidden />
            {t("forAgencies.demoModal.callTimeQuestion")}{" "}
            <span className="font-normal text-muted">{t("settings.branding.optional")}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {SLOT_OPTIONS.map((slot) => {
              const active = form.slots.includes(slot);
              return (
                <button
                  key={slot}
                  type="button"
                  onClick={() => toggleSlot(slot)}
                  aria-pressed={active}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "border-brand/40 bg-brand/10 text-brand"
                      : "border-border bg-surface text-muted hover:border-brand/25"
                  }`}
                >
                  {slot}
                </button>
              );
            })}
          </div>
        </div>

        <Field
          label={t("forAgencies.demoModal.notesLabel")}
          htmlFor={fieldId("notes")}
          hint={t("forAgencies.demoModal.optionalHintPlain")}
        >
          <Textarea
            id={fieldId("notes")}
            value={form.notes}
            onChange={(e) => setField("notes", e.target.value)}
            rows={3}
            maxLength={NOTES_MAX}
            placeholder={t("forAgencies.demoModal.notesPlaceholder")}
          />
        </Field>
      </form>
    </Modal>
  );
}
