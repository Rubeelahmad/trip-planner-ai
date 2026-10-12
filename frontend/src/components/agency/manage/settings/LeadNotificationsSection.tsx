"use client";

import { useId, useState } from "react";
import { Mail } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Input, Toggle } from "@/components/ui";
import { useMutation } from "@/lib/useApi";
import { agencyApi, type Agency } from "@/lib/b2bApi";
import { AdminOnlyHint } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

type SettingsBody = Parameters<typeof agencyApi.updateSettings>[0];

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

interface Values {
  enabled: boolean;
  email: string;
}

function valuesFrom(agency: Agency): Values {
  return { enabled: agency.notify_new_leads, email: agency.lead_notification_email ?? "" };
}

function validate(v: Values, t: (key: string) => string) {
  const email = v.email.trim();
  const error = email && !EMAIL_RE.test(email) ? t("settings.leadNotifications.errorEmail") : null;
  return { error, next: { notify_new_leads: v.enabled, lead_notification_email: email || null } };
}

function changes(next: ReturnType<typeof validate>["next"], agency: Agency): SettingsBody {
  const body: SettingsBody = {};
  if (next.notify_new_leads !== agency.notify_new_leads) body.notify_new_leads = next.notify_new_leads;
  if ((next.lead_notification_email ?? null) !== (agency.lead_notification_email || null)) {
    body.lead_notification_email = next.lead_notification_email;
  }
  return body;
}

export default function LeadNotificationsSection({
  agency,
  canManage,
  onSaved,
}: {
  agency: Agency;
  canManage: boolean;
  onSaved: (agency: Agency) => void;
}) {
  const { t } = useLanguage();
  const uid = useId();
  const [values, setValues] = useState<Values>(() => valuesFrom(agency));
  const [touched, setTouched] = useState(false);
  const save = useMutation(agencyApi.updateSettings);

  const { error, next } = validate(values, t);
  const body = changes(next, agency);
  const dirty = Object.keys(body).length > 0;
  const showError = touched ? error : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (error || !dirty || !canManage) return;
    const res = await save.run(body);
    if (!res) return;
    setValues(valuesFrom(res.agency));
    setTouched(false);
    onSaved(res.agency);
  }

  return (
    <Card>
      <CardHeader
        icon={Mail}
        title={t("settings.leadNotifications.title")}
        description={t("settings.leadNotifications.description")}
      />
      <form onSubmit={submit} noValidate className="space-y-5">
        <fieldset disabled={!canManage || save.busy} className="space-y-5">
          <legend className="sr-only">{t("settings.leadNotifications.title")}</legend>

          <Toggle
            checked={values.enabled}
            onChange={(next) => setValues((v) => ({ ...v, enabled: next }))}
            label={t("settings.leadNotifications.toggleLabel")}
            disabled={!canManage || save.busy}
          />

          {values.enabled && (
            <Field
              label={t("settings.leadNotifications.emailLabel")}
              htmlFor={`${uid}-email`}
              error={showError}
              hint={t("settings.leadNotifications.emailHint").replace("{email}", agency.contact_email)}
            >
              <Input
                id={`${uid}-email`}
                icon={Mail}
                type="email"
                inputMode="email"
                value={values.email}
                onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
                onBlur={() => setTouched(true)}
                placeholder={agency.contact_email}
                error={showError}
                maxLength={254}
              />
            </Field>
          )}
        </fieldset>

        {save.error && <ErrorNotice message={save.error} />}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          {canManage ? (
            <>
              <span className="mr-auto text-[11px] text-muted" aria-live="polite">
                {dirty ? t("settings.branding.unsavedChanges") : t("settings.branding.allSaved")}
              </span>
              <Button type="submit" loading={save.busy} disabled={!dirty}>
                {t("settings.branding.save")}
              </Button>
            </>
          ) : (
            <AdminOnlyHint className="mr-auto">{t("settings.branding.adminOnly")}</AdminOnlyHint>
          )}
        </div>
      </form>
    </Card>
  );
}
