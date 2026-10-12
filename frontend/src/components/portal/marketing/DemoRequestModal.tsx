"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Building2, CalendarClock, CheckCircle2, Mail, User, Video } from "lucide-react";
import { publicApi } from "@/lib/b2bApi";
import { formatDateTime } from "@/lib/format";
import { isValidPhone } from "@/lib/leadInfo";
import { Button, ErrorNotice, Field, Input, Modal, Select, Textarea } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { toast } from "@/components/ui/toast";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

interface DemoForm {
  name: string;
  email: string;
  phone: string;
  agencyName: string;
  date: string; // YYYY-MM-DD, local to the visitor's own browser
  time: string; // "HH:MM", 24h, local to the visitor's own browser
  notes: string;
}

type FieldKey = keyof Omit<DemoForm, "date" | "time">;
type DemoErrors = Partial<Record<FieldKey, string>>;

const NOTES_MAX = 500;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FORM_ID = "demo-request-form";
const FIELD_ORDER: FieldKey[] = ["name", "email", "phone"];
const fieldId = (key: string) => `demo-${key}`;

// How far ahead a visitor can pick a slot, and the working hours offered
// within each day — demos run over Google Meet (see DemoRequestModal's
// docstring below), so this is just picking a mutually convenient time,
// not checking anyone's real availability against a calendar.
const MAX_DAYS_AHEAD = 30;
const DAY_START_MINUTES = 9 * 60; // 9:00 AM
const DAY_END_MINUTES = 17 * 60 + 30; // 5:30 PM
const SLOT_STEP_MINUTES = 30;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Tomorrow through MAX_DAYS_AHEAD days out, as YYYY-MM-DD — same-day
 * slots aren't offered (not enough notice for either side to prepare). */
function minSelectableDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return toYmd(d);
}

function maxSelectableDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + MAX_DAYS_AHEAD);
  return toYmd(d);
}

/** "09:00", "09:30", ... "17:30" with a human label ("9:00 AM"). */
function timeSlots(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (let m = DAY_START_MINUTES; m <= DAY_END_MINUTES; m += SLOT_STEP_MINUTES) {
    const h = Math.floor(m / 60);
    const min = m % 60;
    const period = h < 12 ? "AM" : "PM";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    out.push({ value: `${pad2(h)}:${pad2(min)}`, label: `${h12}:${pad2(min)} ${period}` });
  }
  return out;
}

/** Combines the picked local date+time into a UTC ISO string the backend
 * expects (DemoRequestCreate.preferred_at) — null if either half is
 * still unset, since picking a time is optional. */
function toPreferredAtIso(date: string, time: string): string | null {
  if (!date || !time) return null;
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const local = new Date(y, mo - 1, d, h, mi, 0, 0);
  return Number.isNaN(local.getTime()) ? null : local.toISOString();
}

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
 * DemoRequestCreate).
 *
 * The date/time picker below is a plain calendar date input + a half-
 * hourly time dropdown — not a third-party scheduling embed — combined
 * into one UTC instant (`preferred_at`) the backend stores directly.
 * Demos themselves run over Google Meet: once submitted, the backend
 * (app/platform/google_calendar.py) creates the Calendar event and Meet
 * link automatically via the Calendar API — both the requester and the
 * platform team get the real Meet link straight in their emails, no
 * manual step on either side (falls back to a one-click "add to Google
 * Calendar" link in the admin email if that integration isn't configured —
 * see notifications.py's _google_calendar_link). */
export default function DemoRequestModal({ onClose }: { onClose: () => void }) {
  const { t } = useLanguage();
  const [form, setForm] = useState<DemoForm>({
    name: "", email: "", phone: "", agencyName: "", date: "", time: "", notes: "",
  });
  const [errors, setErrors] = useState<DemoErrors>({});
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const minDate = useMemo(() => minSelectableDate(), []);
  const maxDate = useMemo(() => maxSelectableDate(), []);
  const slots = useMemo(() => timeSlots(), []);

  function setField(key: FieldKey, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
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
        preferred_at: toPreferredAtIso(form.date, form.time),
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
    const scheduledFor = toPreferredAtIso(form.date, form.time);
    return (
      <Modal
        open
        onClose={onClose}
        title={t("forAgencies.demoModal.sentTitle")}
        footer={<Button onClick={onClose}>{t("forAgencies.demoModal.done")}</Button>}
      >
        <div className="flex flex-col items-center px-2 py-6 text-center" role="status">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-success/12 text-success">
            <CheckCircle2 className="h-7 w-7" />
          </span>
          <h3 className="mt-4 text-lg font-bold tracking-tight">{t("forAgencies.demoModal.sentHeading")}</h3>
          <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-foreground/80">
            {t("forAgencies.demoModal.willReachOut").replace("{name}", form.name.split(/\s+/)[0]).replace("{email}", form.email)}
          </p>

          {scheduledFor && (
            <div className="mt-5 w-full max-w-xs rounded-xl border border-border bg-foreground/3 px-4 py-3 text-left">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                {t("forAgencies.demoModal.scheduledLabel")}
              </p>
              <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-foreground">
                <CalendarClock className="h-4 w-4 text-brand" aria-hidden />
                {formatDateTime(scheduledFor)}
              </p>
            </div>
          )}

          <p className="mt-4 flex items-center gap-1.5 text-xs text-muted">
            <Video className="h-3.5 w-3.5 text-brand" aria-hidden />
            {t("forAgencies.demoModal.meetNote")}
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
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("forAgencies.demoModal.dateLabel")} htmlFor={fieldId("date")}>
              <Input
                id={fieldId("date")}
                type="date"
                value={form.date}
                min={minDate}
                max={maxDate}
                onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
              />
            </Field>
            <Field label={t("forAgencies.demoModal.timeLabel")} htmlFor={fieldId("time")}>
              <Select
                id={fieldId("time")}
                value={form.time}
                disabled={!form.date}
                onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))}
              >
                <option value="">{t("forAgencies.demoModal.timePlaceholder")}</option>
                {slots.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted">
            <Video className="h-3 w-3 shrink-0" aria-hidden />
            {t("forAgencies.demoModal.meetNote")}
          </p>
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
