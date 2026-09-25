"use client";

import { useState } from "react";
import { Building2, CircleCheck, KeyRound, UserRound } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal, Notice, Toggle } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { adminApi, type Agency } from "@/lib/b2bApi";
import { CopyIconButton, CopyRow, PasswordField } from "./shared";
import { emailError, lengthError, normalizeUrl, passwordError, phoneError, urlError } from "./utils";

interface FormState {
  name: string;
  contact_email: string;
  contact_phone: string;
  website: string;
  owner_full_name: string;
  owner_email: string;
  owner_password: string;
  activate: boolean;
}

type Errors = Partial<Record<keyof FormState, string>>;

const EMPTY: FormState = {
  name: "",
  contact_email: "",
  contact_phone: "",
  website: "",
  owner_full_name: "",
  owner_email: "",
  owner_password: "",
  activate: true,
};

function validate(f: FormState): Errors {
  const errors: Errors = {};
  const set = (key: keyof FormState, msg: string | null) => {
    if (msg) errors[key] = msg;
  };
  set("name", lengthError(f.name, "Agency name", 2, 120));
  set("contact_email", emailError(f.contact_email));
  set("contact_phone", phoneError(f.contact_phone));
  set("website", urlError(f.website));
  set("owner_full_name", lengthError(f.owner_full_name, "Owner's name", 2, 120));
  set("owner_email", emailError(f.owner_email));
  set("owner_password", passwordError(f.owner_password));
  return errors;
}

interface Created {
  agency: Agency;
  email: string;
  password: string;
  signInUrl: string;
}

/**
 * Onboards an agency on its behalf (mirrors AdminAgencyCreate). After it's
 * created, the owner's sign-in details are shown exactly once; closing that
 * step hands the new agency to `onFinished` (the page opens its detail view).
 */
export default function CreateAgencyModal({
  open,
  onClose,
  onFinished,
}: {
  open: boolean;
  onClose: () => void;
  onFinished: (agency: Agency) => void;
}) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  function reset() {
    setForm(EMPTY);
    setErrors({});
    setApiError(null);
    setCreated(null);
  }

  function close() {
    if (busy) return;
    if (created) {
      const agency = created.agency;
      reset();
      onFinished(agency);
      return;
    }
    setErrors({});
    setApiError(null);
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    setApiError(null);
    if (Object.keys(found).length) return;

    const email = form.owner_email.trim().toLowerCase();
    setBusy(true);
    try {
      const agency = await adminApi.createAgency({
        name: form.name.trim(),
        contact_email: form.contact_email.trim().toLowerCase(),
        contact_phone: form.contact_phone.trim() || undefined,
        website: normalizeUrl(form.website) ?? undefined,
        owner_full_name: form.owner_full_name.trim(),
        owner_email: email,
        owner_password: form.owner_password,
        activate: form.activate,
      });
      toast.success(
        agency.status === "active"
          ? `${agency.name} is live — trial credits granted`
          : `${agency.name} added — pending approval`
      );
      setCreated({
        agency,
        email,
        password: form.owner_password,
        signInUrl: `${window.location.origin}/login`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create the agency.";
      if (err instanceof ApiError && err.status === 409) setErrors({ owner_email: message });
      else setApiError(message);
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    const shareText = [
      `Your Plan To Travel dashboard for ${created.agency.name} is ready.`,
      `Sign in: ${created.signInUrl}`,
      `Email: ${created.email}`,
      `Password: ${created.password}`,
    ].join("\n");
    return (
      <Modal
        open={open}
        onClose={close}
        title="Agency created"
        description="Share these sign-in details with the owner."
        footer={
          <Button onClick={close} icon={Building2}>
            Open {created.agency.name}
          </Button>
        }
      >
        <div className="space-y-4">
          <Notice tone="success" icon={CircleCheck} title={created.agency.name}>
            {created.agency.status === "active"
              ? "Active — their AI planner is live and their trial credits are in."
              : "Created as pending — approve it when you're ready for the planner to go live."}
          </Notice>
          <div className="space-y-3 rounded-2xl border border-border bg-background/60 p-4">
            <CopyRow label="Sign-in page" value={created.signInUrl} />
            <CopyRow label="Email" value={created.email} />
            <CopyRow label="Password" value={created.password} mono />
          </div>
          <div className="flex flex-col gap-3 rounded-xl bg-warning/8 p-3 text-xs text-foreground/80 sm:flex-row sm:items-center">
            <KeyRound className="h-4 w-4 shrink-0 text-warning" aria-hidden />
            <p className="flex-1">
              This is the only time the password is shown. If it gets lost, set a new one from the agency&apos;s
              page under <strong>Dashboard users</strong>.
            </p>
            <span className="flex items-center gap-2 font-semibold">
              Copy all
              <CopyIconButton value={shareText} label="Copy all sign-in details" />
            </span>
          </div>
        </div>
      </Modal>
    );
  }

  const canUseContactEmail =
    !form.owner_email.trim() && !!form.contact_email.trim() && !emailError(form.contact_email);

  return (
    <Modal
      open={open}
      onClose={close}
      size="lg"
      title="Add an agency"
      description="Onboard a travel company and create its owner's dashboard login."
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="create-agency-form" loading={busy}>
            {form.activate ? "Create & activate" : "Create as pending"}
          </Button>
        </>
      }
    >
      <form id="create-agency-form" onSubmit={submit} noValidate className="space-y-6">
        {apiError && <ErrorNotice message={apiError} />}

        <fieldset className="space-y-4">
          <legend className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
            <Building2 className="h-3.5 w-3.5" aria-hidden /> Agency
          </legend>
          <Field label="Agency name" htmlFor="ca-name" error={errors.name}>
            <Input
              id="ca-name"
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              error={errors.name}
              maxLength={120}
              autoComplete="organization"
              autoFocus
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Contact email" htmlFor="ca-contact-email" error={errors.contact_email}>
              <Input
                id="ca-contact-email"
                type="email"
                value={form.contact_email}
                onChange={(e) => update("contact_email", e.target.value)}
                error={errors.contact_email}
                autoComplete="email"
              />
            </Field>
            <Field label="Contact phone (optional)" htmlFor="ca-phone" error={errors.contact_phone}>
              <Input
                id="ca-phone"
                type="tel"
                value={form.contact_phone}
                onChange={(e) => update("contact_phone", e.target.value)}
                error={errors.contact_phone}
                maxLength={40}
                autoComplete="tel"
              />
            </Field>
          </div>
          <Field
            label="Website (optional)"
            htmlFor="ca-website"
            error={errors.website}
            hint="Where they'll embed the planner — https:// is added if you leave it out."
          >
            <Input
              id="ca-website"
              value={form.website}
              onChange={(e) => update("website", e.target.value)}
              error={errors.website}
              placeholder="acme-travel.com"
              autoComplete="url"
              inputMode="url"
            />
          </Field>
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
            <UserRound className="h-3.5 w-3.5" aria-hidden /> Owner&apos;s dashboard login
          </legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" htmlFor="ca-owner-name" error={errors.owner_full_name}>
              <Input
                id="ca-owner-name"
                value={form.owner_full_name}
                onChange={(e) => update("owner_full_name", e.target.value)}
                error={errors.owner_full_name}
                maxLength={120}
                autoComplete="off"
              />
            </Field>
            <Field
              label="Email"
              htmlFor="ca-owner-email"
              error={errors.owner_email}
              hint={
                canUseContactEmail ? (
                  <button
                    type="button"
                    className="font-semibold text-brand hover:underline"
                    onClick={() => update("owner_email", form.contact_email.trim().toLowerCase())}
                  >
                    Use the contact email
                  </button>
                ) : (
                  "They sign in with this. It must not already have a login."
                )
              }
            >
              <Input
                id="ca-owner-email"
                type="email"
                value={form.owner_email}
                onChange={(e) => update("owner_email", e.target.value)}
                error={errors.owner_email}
                autoComplete="off"
              />
            </Field>
          </div>
          <PasswordField
            id="ca-owner-password"
            label="Password"
            value={form.owner_password}
            onChange={(v) => update("owner_password", v)}
            error={errors.owner_password}
          />
        </fieldset>

        <div className="rounded-2xl border border-border bg-background/60 p-4">
          <Toggle
            checked={form.activate}
            onChange={(v) => update("activate", v)}
            label={<span className="font-semibold">Activate now and grant trial credits</span>}
          />
          <p className="mt-1.5 pl-11.5 text-xs text-muted">
            {form.activate
              ? "Their AI planner goes live immediately with the one-time trial credits."
              : "The agency is created as pending — approve it later from the Agencies list."}
          </p>
        </div>
      </form>
    </Modal>
  );
}
