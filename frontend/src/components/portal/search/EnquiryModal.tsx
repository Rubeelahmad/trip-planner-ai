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
function validate(form: EnquiryForm, today: string): EnquiryErrors {
  const errors: EnquiryErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = "Please tell us your name.";
  else if (name.length < 2) errors.name = "Name must be at least 2 characters.";
  else if (name.length > 120) errors.name = "Name must be 120 characters or fewer.";

  const email = form.email.trim();
  if (!email) errors.email = "We need an email to reply to you.";
  else if (!EMAIL_RE.test(email) || email.length > 254) errors.email = "Enter a valid email address.";

  const phone = form.phone.trim();
  if (!phone) errors.phone = "Add a phone number so the agency can reach you.";
  else if (!isValidPhone(phone)) errors.phone = "Enter a valid phone number, including the country code.";

  const travelers = form.travelers.trim();
  if (travelers) {
    const n = Number(travelers);
    if (!Number.isInteger(n) || n < 1 || n > 50) errors.travelers = "Enter a number from 1 to 50.";
  }

  if (form.travelDate && form.travelDate < today) errors.travelDate = "Pick a date in the future.";
  if (form.message.trim().length > MESSAGE_MAX) errors.message = `Keep your message under ${MESSAGE_MAX} characters.`;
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
    const errs = validate(form, todayYmd());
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
      toast.success(`Enquiry sent to ${res.agency_name || pkg.agency_name}.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setGone(true);
        setApiError(err.message || "This package is no longer available.");
      } else {
        setApiError(err instanceof Error ? err.message : "Could not send your enquiry. Please try again.");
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
        title="Enquiry sent"
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <div className="flex flex-col items-center px-2 py-6 text-center" role="status">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-success/12 text-success">
            <CheckCircle2 className="h-8 w-8" />
          </span>
          <h3 className="mt-4 text-lg font-bold tracking-tight">Thanks, {firstName}!</h3>
          <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-foreground/80">
            {sent.agency} will get in touch shortly.
          </p>
          <p className="mt-3 max-w-sm text-xs leading-relaxed text-muted">
            Your enquiry about <span className="font-semibold text-foreground">{pkg.title}</span> was sent along with
            your contact details (<span className="font-medium text-foreground">{sent.email}</span>).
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
      title="Enquire about this package"
      description={
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" />
          {pkg.title} · {plural(pkg.duration_days, "day")}
        </span>
      }
      footer={
        gone ? (
          <Button onClick={onUnavailable}>Back to packages</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" form={FORM_ID} loading={busy}>
              {busy ? "Sending…" : "Send enquiry"}
            </Button>
          </>
        )
      }
    >
      {gone ? (
        <div className="py-2">
          <ErrorNotice message={apiError ?? "This package is no longer available."} />
          <p className="mt-3 text-sm text-muted">
            The agency may have withdrawn it or its promotion has ended. Have a look at the other packages on offer.
          </p>
        </div>
      ) : (
        <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="text-sm text-muted">
              Share a few details and <span className="font-semibold text-foreground">{pkg.agency_name}</span> will
              contact you about availability and pricing.
            </p>
            {whatsapp && (
              <a
                href={whatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-success/30 bg-success/8 px-3 py-1.5 text-xs font-semibold text-success hover:bg-success/12"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Message on WhatsApp instead
              </a>
            )}
          </div>

          {apiError && <ErrorNotice message={apiError} />}

          <Field label="Full name" htmlFor={fieldId("name")} error={errors.name}>
            <Input
              id={fieldId("name")}
              icon={User}
              value={form.name}
              onChange={(e) => setField("name", e.target.value)}
              error={errors.name}
              autoComplete="name"
              maxLength={120}
              placeholder="Your name"
              aria-invalid={errors.name ? true : undefined}
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Email" htmlFor={fieldId("email")} error={errors.email}>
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
                placeholder="you@example.com"
                aria-invalid={errors.email ? true : undefined}
              />
            </Field>
            <Field label="Phone" htmlFor={fieldId("phone")} error={errors.phone}>
              <PhoneInput
                id={fieldId("phone")}
                value={form.phone}
                onChange={(v) => setField("phone", v)}
                error={Boolean(errors.phone)}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Travellers" htmlFor={fieldId("travelers")} error={errors.travelers} hint="Optional · 1 to 50">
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
              label="Preferred travel date"
              htmlFor={fieldId("travelDate")}
              error={errors.travelDate}
              hint="Optional"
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
            label="Message"
            htmlFor={fieldId("message")}
            error={errors.message}
            hint={
              <span className="flex justify-between gap-2">
                <span>Optional — anything the agency should know.</span>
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
              placeholder="e.g. We're celebrating an anniversary and would love a room with a view."
              aria-invalid={errors.message ? true : undefined}
            />
          </Field>

          <p className="text-[11px] leading-relaxed text-muted">
            Your details are shared with {pkg.agency_name} so they can respond to this enquiry.
          </p>
        </form>
      )}
    </Modal>
  );
}
