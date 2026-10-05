"use client";

import { useId, useState } from "react";
import { CheckCircle2, Clock, HelpCircle, Key, MessageCircle, Phone, Plug, ShieldCheck, Trash2 } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Input, Notice, Skeleton, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { agencyApi } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { AdminOnlyHint, ConfirmModal } from "@/components/agency/manage/shared";
import { formatDate } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

interface FormValues {
  phoneNumberId: string;
  accessToken: string;
  wabaId: string;
  displayPhoneNumber: string;
  appSecret: string;
}

const EMPTY: FormValues = { phoneNumberId: "", accessToken: "", wabaId: "", displayPhoneNumber: "", appSecret: "" };

export default function WhatsAppSection({ canManage }: { canManage: boolean }) {
  const { t } = useLanguage();
  const { data, error, reload, setData } = useApi(() => agencyApi.whatsapp.get(), []);
  const connect = useMutation(agencyApi.whatsapp.connect);
  const disconnect = useMutation(agencyApi.whatsapp.disconnect);
  const requestSetup = useMutation(agencyApi.whatsapp.requestSetup);
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [requestNote, setRequestNote] = useState("");
  const [showRequestForm, setShowRequestForm] = useState(false);
  const uid = useId();
  const id = (f: string) => `${uid}-${f}`;

  if (error && !data) {
    return (
      <Card>
        <CardHeader icon={MessageCircle} title={t("settings.whatsapp.title")} description={t("settings.whatsapp.descriptionShort")} />
        <ErrorNotice message={error} onRetry={reload} />
      </Card>
    );
  }

  if (!data) {
    return (
      <Card>
        <CardHeader icon={MessageCircle} title={t("settings.whatsapp.title")} description={t("settings.whatsapp.descriptionShort")} />
        <Skeleton className="h-11 w-full" />
      </Card>
    );
  }

  const channel = data.channel;
  const webhookAvailable = data.webhook_available;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!values.phoneNumberId.trim() || !values.accessToken.trim() || !values.appSecret.trim()) return;
    const res = await connect.run({
      phone_number_id: values.phoneNumberId.trim(),
      access_token: values.accessToken.trim(),
      waba_id: values.wabaId.trim() || undefined,
      display_phone_number: values.displayPhoneNumber.trim() || undefined,
      app_secret: values.appSecret.trim(),
    });
    if (!res) return;
    setData({ channel: res.channel, webhook_available: webhookAvailable, request_pending: false });
    setValues(EMPTY);
    toast.success(t("settings.whatsapp.connectedToast"));
  }

  async function confirmDisconnect() {
    const res = await disconnect.run();
    if (!res) return;
    setConfirmingDisconnect(false);
    setData({ channel: null, webhook_available: webhookAvailable, request_pending: false });
    toast.success(t("settings.whatsapp.disconnectedToast"));
  }

  async function submitRequest() {
    const res = await requestSetup.run(requestNote.trim() || undefined);
    if (!res) return;
    setData({ channel: null, webhook_available: webhookAvailable, request_pending: true });
    setShowRequestForm(false);
    setRequestNote("");
    toast.success(t("settings.whatsapp.requestSentToast"));
  }

  return (
    <Card>
      <CardHeader
        icon={MessageCircle}
        title={t("settings.whatsapp.title")}
        description={t("settings.whatsapp.description")}
      />

      {!webhookAvailable && (
        <Notice tone="info" title={t("settings.whatsapp.notSetupTitle")}>
          {t("settings.whatsapp.notSetupBody")}
        </Notice>
      )}

      {!channel && data.request_pending && (
        <Notice tone="brand" icon={Clock} title={t("settings.whatsapp.requestSentTitle")}>
          {t("settings.whatsapp.requestSentBody")}
        </Notice>
      )}

      {channel ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-success/25 bg-success/8 p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden />
            <div className="text-sm">
              <p className="font-semibold">
                {t("settings.whatsapp.connected")}{channel.display_phone_number ? ` — ${channel.display_phone_number}` : ""}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {t("settings.whatsapp.phoneNumberIdLabel")} <span className="font-mono">{channel.phone_number_id}</span> · {t("settings.whatsapp.connectedAt")}{" "}
                {formatDate(channel.created_at)}
                {channel.has_app_secret && ` · ${t("settings.whatsapp.signatureVerificationOn")}`}
              </p>
            </div>
          </div>
          {canManage ? (
            <Button variant="ghost" icon={Trash2} onClick={() => setConfirmingDisconnect(true)}>
              {t("settings.whatsapp.disconnect")}
            </Button>
          ) : (
            <AdminOnlyHint>{t("settings.whatsapp.adminOnlyDisconnect")}</AdminOnlyHint>
          )}
        </div>
      ) : data.request_pending ? null : canManage ? (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-xs leading-relaxed text-muted">
            {t("settings.whatsapp.formIntro")}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("settings.whatsapp.fieldPhoneLabel")} htmlFor={id("phone")} hint={t("settings.whatsapp.fieldPhoneHint")}>
              <Input
                id={id("phone")}
                icon={Phone}
                value={values.phoneNumberId}
                onChange={(e) => setValues((v) => ({ ...v, phoneNumberId: e.target.value }))}
                placeholder="123456789012345"
                required
              />
            </Field>
            <Field label={t("settings.whatsapp.fieldTokenLabel")} htmlFor={id("token")} hint={t("settings.whatsapp.fieldTokenHint")}>
              <Input
                id={id("token")}
                icon={Key}
                type="password"
                value={values.accessToken}
                onChange={(e) => setValues((v) => ({ ...v, accessToken: e.target.value }))}
                placeholder="EAAG..."
                required
              />
            </Field>
            <Field label={t("settings.whatsapp.fieldDisplayLabel")} htmlFor={id("display")} hint={t("settings.whatsapp.fieldDisplayHint")}>
              <Input
                id={id("display")}
                value={values.displayPhoneNumber}
                onChange={(e) => setValues((v) => ({ ...v, displayPhoneNumber: e.target.value }))}
                placeholder="+1 555 010 0000"
              />
            </Field>
            <Field
              label={t("settings.whatsapp.fieldSecretLabel")}
              htmlFor={id("secret")}
              hint={t("settings.whatsapp.fieldSecretHint")}
            >
              <Input
                id={id("secret")}
                icon={ShieldCheck}
                type="password"
                value={values.appSecret}
                onChange={(e) => setValues((v) => ({ ...v, appSecret: e.target.value }))}
                required
              />
            </Field>
          </div>
          {connect.error && <ErrorNotice message={connect.error} />}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              icon={Plug}
              loading={connect.busy}
              disabled={!webhookAvailable || !values.phoneNumberId.trim() || !values.accessToken.trim()}
            >
              {t("settings.whatsapp.connectButton")}
            </Button>
            {!showRequestForm && (
              <button
                type="button"
                onClick={() => setShowRequestForm(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted underline-offset-2 hover:text-brand hover:underline"
              >
                <HelpCircle className="h-3.5 w-3.5" aria-hidden />
                {t("settings.whatsapp.preferWeSetup")}
              </button>
            )}
          </div>

          {showRequestForm && (
            <div className="space-y-2.5 rounded-xl border border-border bg-surface/50 p-4">
              <p className="text-xs text-muted">
                {t("settings.whatsapp.requestFormIntro")}
              </p>
              <Textarea
                value={requestNote}
                onChange={(e) => setRequestNote(e.target.value)}
                placeholder={t("settings.whatsapp.requestNotePlaceholder")}
                rows={2}
                maxLength={1000}
              />
              {requestSetup.error && <ErrorNotice message={requestSetup.error} />}
              <div className="flex gap-2">
                <Button size="sm" loading={requestSetup.busy} onClick={submitRequest}>
                  {t("settings.whatsapp.sendRequest")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setShowRequestForm(false)} disabled={requestSetup.busy}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          )}
        </form>
      ) : (
        <AdminOnlyHint>{t("settings.whatsapp.adminOnlyConnect")}</AdminOnlyHint>
      )}

      <ConfirmModal
        open={confirmingDisconnect}
        onClose={() => setConfirmingDisconnect(false)}
        title={t("settings.whatsapp.confirmDisconnectTitle")}
        description={t("settings.whatsapp.confirmDisconnectDescription")}
        confirmLabel={t("settings.whatsapp.disconnect")}
        confirmVariant="danger"
        confirmIcon={Trash2}
        busy={disconnect.busy}
        error={disconnect.error}
        onConfirm={confirmDisconnect}
      >
        <p>{t("settings.whatsapp.confirmDisconnectBody")}</p>
      </ConfirmModal>
    </Card>
  );
}
