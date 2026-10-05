"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { isValidEmail, isValidPhone, type LeadInfo } from "@/lib/leadInfo";
import PhoneInput from "@/components/ui/PhoneInput";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function LeadCaptureModal({
  initial,
  onCancel,
  onSubmit,
  title,
  description,
  submitLabel,
}: {
  initial: LeadInfo;
  onCancel: () => void;
  onSubmit: (info: LeadInfo) => void;
  title?: string;
  description?: string;
  submitLabel?: string;
}) {
  const { t } = useLanguage();
  const [name, setName] = useState(initial.name);
  const [email, setEmail] = useState(initial.email);
  const [phone, setPhone] = useState(initial.phone);
  const [touched, setTouched] = useState(false);

  const nameError = touched && !name.trim() ? t("leadCapture.nameRequired") : null;
  const emailError = touched
    ? !email.trim()
      ? t("leadCapture.emailRequired")
      : !isValidEmail(email)
      ? t("leadCapture.emailInvalid")
      : null
    : null;
  const phoneError = touched
    ? !phone.trim()
      ? t("leadCapture.phoneRequired")
      : !isValidPhone(phone)
      ? t("leadCapture.phoneInvalid")
      : null
    : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!name.trim() || !isValidEmail(email) || !isValidPhone(phone)) return;
    onSubmit({ name: name.trim(), email: email.trim(), phone: phone.trim() });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="lead-capture-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-xl"
      >
        <div className="mb-1 flex items-center justify-between">
          <h3 id="lead-capture-title" className="text-base font-semibold">
            {title ?? t("leadCapture.title")}
          </h3>
          <button
            onClick={onCancel}
            aria-label={t("common.close")}
            className="rounded-md p-1 text-muted transition hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mb-4 text-xs text-muted">{description ?? t("leadCapture.description")}</p>
        <form onSubmit={submit} noValidate className="space-y-3">
          <div>
            <label htmlFor="lead-name" className="mb-1 block text-xs font-medium text-muted">
              {t("leadCapture.name")}
            </label>
            <input
              id="lead-name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alex Morgan"
              className={`w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:ring-2 ${
                nameError
                  ? "border-danger focus:border-danger focus:ring-danger/20"
                  : "border-border focus:border-brand focus:ring-brand/20"
              }`}
            />
            {nameError && <p className="mt-1 text-[11px] text-danger">{nameError}</p>}
          </div>
          <div>
            <label htmlFor="lead-email" className="mb-1 block text-xs font-medium text-muted">
              {t("leadCapture.email")}
            </label>
            <input
              id="lead-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alex@example.com"
              className={`w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:ring-2 ${
                emailError
                  ? "border-danger focus:border-danger focus:ring-danger/20"
                  : "border-border focus:border-brand focus:ring-brand/20"
              }`}
            />
            {emailError && <p className="mt-1 text-[11px] text-danger">{emailError}</p>}
          </div>
          <div>
            <label htmlFor="lead-phone" className="mb-1 block text-xs font-medium text-muted">
              {t("leadCapture.phone")}
            </label>
            <PhoneInput id="lead-phone" value={phone} onChange={setPhone} error={Boolean(phoneError)} />
            {phoneError && <p className="mt-1 text-[11px] text-danger">{phoneError}</p>}
          </div>
          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              className="flex-1 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover"
            >
              {submitLabel ?? t("leadCapture.submit")}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-border px-3 py-2 text-sm text-muted transition hover:text-foreground"
            >
              {t("leadCapture.cancel")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
