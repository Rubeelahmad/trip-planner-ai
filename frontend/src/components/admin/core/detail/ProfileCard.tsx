"use client";

import { useState } from "react";
import { Building2, Globe, Languages, Mail, Save } from "lucide-react";
import { Button, Card, CardHeader, Field, Input, Select } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { toast } from "@/components/ui/toast";
import { adminApi, type Agency } from "@/lib/b2bApi";
import { emailError, lengthError, normalizeUrl, phoneError, urlError } from "../utils";

interface Values {
  name: string;
  contact_email: string;
  contact_phone: string;
  website: string;
  default_language: "en" | "ar";
}

type Errors = Partial<Record<keyof Values, string>>;

function valuesFrom(agency: Agency): Values {
  return {
    name: agency.name,
    contact_email: agency.contact_email,
    contact_phone: agency.contact_phone ?? "",
    website: agency.website ?? "",
    default_language: agency.default_language,
  };
}

type Patch = Parameters<typeof adminApi.updateAgency>[1];

/** Only the fields that actually changed — phone/website can be cleared (null). */
function diff(values: Values, agency: Agency): Patch {
  const patch: Patch = {};
  const name = values.name.trim();
  if (name !== agency.name) patch.name = name;
  const email = values.contact_email.trim().toLowerCase();
  if (email !== agency.contact_email) patch.contact_email = email;
  const phone = values.contact_phone.trim() || null;
  if (phone !== (agency.contact_phone || null)) patch.contact_phone = phone;
  const website = normalizeUrl(values.website);
  if (website !== (agency.website || null)) patch.website = website;
  if (values.default_language !== agency.default_language) patch.default_language = values.default_language;
  return patch;
}

/**
 * Edits the agency's public profile. Seeded from props once — the parent
 * keys it by agency id — and re-seeded from the saved agency after a save.
 */
export default function ProfileCard({ agency, onSaved }: { agency: Agency; onSaved: (agency: Agency) => void }) {
  const [values, setValues] = useState<Values>(() => valuesFrom(agency));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const patch = diff(values, agency);
  const dirty = Object.keys(patch).length > 0;

  function update(key: keyof Values, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const found: Errors = {};
    const nameErr = lengthError(values.name, "Agency name", 2, 120);
    const emailErr = emailError(values.contact_email);
    const phoneErr = phoneError(values.contact_phone);
    const siteErr = urlError(values.website);
    if (nameErr) found.name = nameErr;
    if (emailErr) found.contact_email = emailErr;
    if (phoneErr) found.contact_phone = phoneErr;
    if (siteErr) found.website = siteErr;
    setErrors(found);
    if (Object.keys(found).length || !dirty) return;

    setBusy(true);
    try {
      const updated = await adminApi.updateAgency(agency.id, patch);
      setValues(valuesFrom(updated));
      onSaved(updated);
      toast.success("Profile saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the profile.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader icon={Building2} title="Profile" description="Shown to travellers on their planner" />
      <form onSubmit={save} noValidate className="space-y-4">
        <Field label="Agency name" htmlFor="profile-name" error={errors.name}>
          <Input
            id="profile-name"
            value={values.name}
            onChange={(e) => update("name", e.target.value)}
            error={errors.name}
            maxLength={120}
          />
        </Field>
        <Field label="Contact email" htmlFor="profile-email" error={errors.contact_email}>
          <Input
            id="profile-email"
            type="email"
            icon={Mail}
            value={values.contact_email}
            onChange={(e) => update("contact_email", e.target.value)}
            error={errors.contact_email}
          />
        </Field>
        <Field label="Contact phone" htmlFor="profile-phone" error={errors.contact_phone} hint="Leave blank to remove it.">
          <PhoneInput
            id="profile-phone"
            value={values.contact_phone}
            onChange={(v) => update("contact_phone", v)}
            error={Boolean(errors.contact_phone)}
          />
        </Field>
        <Field label="Website" htmlFor="profile-website" error={errors.website} hint="Leave blank to remove it.">
          <Input
            id="profile-website"
            icon={Globe}
            inputMode="url"
            value={values.website}
            onChange={(e) => update("website", e.target.value)}
            error={errors.website}
            placeholder="acme-travel.com"
          />
        </Field>
        <Field
          label="Default language"
          htmlFor="profile-language"
          hint="What a first-time traveler sees on this agency's widget before picking one themselves."
        >
          <div className="relative">
            <Languages className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Select
              id="profile-language"
              value={values.default_language}
              onChange={(e) => setValues((v) => ({ ...v, default_language: e.target.value as "en" | "ar" }))}
              className="pl-9"
            >
              <option value="en">English</option>
              <option value="ar">Arabic</option>
            </Select>
          </div>
        </Field>
        <div className="flex items-center justify-end gap-2 pt-1">
          {dirty && (
            <Button
              variant="ghost"
              onClick={() => {
                setValues(valuesFrom(agency));
                setErrors({});
              }}
              disabled={busy}
            >
              Discard
            </Button>
          )}
          <Button type="submit" icon={Save} loading={busy} disabled={!dirty}>
            Save changes
          </Button>
        </div>
      </form>
    </Card>
  );
}
