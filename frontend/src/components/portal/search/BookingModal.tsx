"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Lock, Mail, ShieldCheck, User } from "lucide-react";
import { ApiError } from "@/lib/api";
import { publicApi, type CheckoutResult } from "@/lib/b2bApi";
import { getStoredLeadInfo, isValidPhone, setStoredLeadInfo } from "@/lib/leadInfo";
import { Button, ErrorNotice, Field, Input, Modal } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { onPaddleBookingCompleted, openPaddleCheckout } from "@/lib/paddle";
import { showBookingConfirming } from "@/lib/paymentResult";
import { useTenant } from "@/components/portal/TenantProvider";

interface ContactForm {
  name: string;
  email: string;
  phone: string;
}

type FieldKey = keyof ContactForm;
type ContactErrors = Partial<Record<FieldKey, string>>;
const FORM_ID = "booking-contact-form";
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FIELD_ORDER: FieldKey[] = ["name", "email", "phone"];
const fieldId = (key: FieldKey) => `booking-${key}`;

function validate(form: ContactForm): ContactErrors {
  const errors: ContactErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = "Enter your full name.";
  else if (name.length < 2) errors.name = "At least 2 characters.";

  const email = form.email.trim();
  if (!email) errors.email = "Enter your email.";
  else if (!EMAIL_RE.test(email)) errors.email = "Enter a valid email address.";

  const phone = form.phone.trim();
  if (!phone) errors.phone = "Enter your phone number.";
  else if (!isValidPhone(phone)) errors.phone = "Enter a valid phone number.";

  return errors;
}

/** Shared "Book now" modal for both flights and hotels — collects just
 * enough contact info to create the lead, then starts a real Stripe
 * Checkout for the exact offer price and redirects the browser there.
 * Parametrized over what's being booked rather than duplicated per page;
 * the actual request shape differs (flight vs. hotel fields) so the
 * caller supplies `onSubmit`, this only owns the contact form + its
 * validation/submit-state. */
export default function BookingModal({
  summary,
  priceLabel,
  testModeNote,
  onClose,
  onSubmit,
  paddleConfirmationPath,
}: {
  summary: string;
  priceLabel: string;
  /** Shown when the underlying data is Duffel test-mode / mock — makes
   * unmistakably clear that no real money or real booking is involved. */
  testModeNote?: string;
  onClose: () => void;
  onSubmit: (contact: ContactForm) => Promise<CheckoutResult>;
  /** Where to send the browser once a Paddle overlay payment completes
   * (e.g. "/hotels/booking-confirmation") — same confirmation screen a
   * Stripe redirect would land on, since it polls by whichever gateway
   * reference it's given. Omit if this modal's caller doesn't have one
   * (Paddle then just closes the overlay with no further navigation). */
  paddleConfirmationPath?: string;
}) {
  const tenant = useTenant();
  const [form, setForm] = useState<ContactForm>(() => {
    const saved = getStoredLeadInfo();
    return { name: saved.name, email: saved.email, phone: saved.phone };
  });
  const [errors, setErrors] = useState<ContactErrors>({});
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const pendingTransactionId = useRef("");

  useEffect(() => {
    if (!paddleConfirmationPath) return;
    return onPaddleBookingCompleted(() => {
      const reference = pendingTransactionId.current;
      if (!reference) return;
      showBookingConfirming(reference);
      void (async () => {
        // Awaited before navigating — see FlightCheckoutView's identical
        // comment: doesn't depend on a webhook being configured.
        await publicApi.syncPaddleBooking(reference);
        window.location.href = tenant.href(`${paddleConfirmationPath}?session_id=${encodeURIComponent(reference)}`);
      })();
    });
  }, [paddleConfirmationPath, tenant]);

  function setField(key: FieldKey, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const errs = validate(form);
    setErrors(errs);
    const firstInvalid = FIELD_ORDER.find((k) => errs[k]);
    if (firstInvalid) {
      document.getElementById(fieldId(firstInvalid))?.focus();
      return;
    }

    const contact: ContactForm = {
      name: form.name.trim(), email: form.email.trim().toLowerCase(), phone: form.phone.trim(),
    };
    setBusy(true);
    setApiError(null);
    try {
      const res = await onSubmit(contact);
      setStoredLeadInfo(contact);
      // The inline Paddle overlay (preferred — never navigates away) only
      // works once Paddle.js has actually loaded and initialized; if the
      // caller hasn't done that (or it's still loading), fall back to
      // Paddle's own hosted checkout link when present, same redirect
      // Stripe always uses.
      if (res.gateway === "paddle" && res.transaction_id && typeof window !== "undefined" && window.Paddle) {
        pendingTransactionId.current = res.transaction_id;
        openPaddleCheckout(res.transaction_id);
        return;
      }
      if (res.checkout_url) {
        window.location.href = res.checkout_url;
        return;
      }
      throw new Error("Could not start checkout — please try again.");
    } catch (err) {
      setApiError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Could not start checkout.");
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Confirm your details"
      description={summary}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={busy} icon={Lock}>
            {busy ? "Starting checkout…" : `Pay ${priceLabel} securely`}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="space-y-4">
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
              aria-invalid={errors.email ? true : undefined}
            />
          </Field>
          <Field label="Phone" htmlFor={fieldId("phone")} error={errors.phone}>
            <PhoneInput id={fieldId("phone")} value={form.phone} onChange={(v) => setField("phone", v)} error={Boolean(errors.phone)} />
          </Field>
        </div>

        <p className="flex items-start gap-2 rounded-xl bg-foreground/4 p-3 text-[11px] leading-relaxed text-muted">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
          <span>
            You&apos;ll be taken to a secure checkout to pay. We never see or store your card details.
            {testModeNote && <span className="mt-1 block font-semibold text-warning">{testModeNote}</span>}
          </span>
        </p>
      </form>
    </Modal>
  );
}
