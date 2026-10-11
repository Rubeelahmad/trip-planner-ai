"use client";

import { useId, useState } from "react";
import { CheckCircle2, Clock, HelpCircle, MessageCircle, Send } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Notice, Skeleton, Textarea } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { toast } from "@/components/ui/toast";
import { agencyApi } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { AdminOnlyHint } from "@/components/agency/manage/shared";
import { formatDate } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Deliberately NOT self-service past "request" and "test": connecting,
 * editing, or disconnecting an agency's WhatsApp number is handled by
 * the Plan To Travel team from the platform admin dashboard
 * (AdminWhatsAppCard) — an agency here can only see its current status,
 * ask the team to connect/change a number, and send a real test message
 * to confirm an already-connected number actually works. This is a
 * deliberate product decision (credential handling stays centralized
 * with the platform team), not a missing feature. */
export default function WhatsAppSection({ canManage }: { canManage: boolean }) {
  const { t } = useLanguage();
  const { data, error, reload } = useApi(() => agencyApi.whatsapp.get(), []);
  const requestSetup = useMutation(agencyApi.whatsapp.requestSetup);
  const sendTest = useMutation(agencyApi.whatsapp.test);
  const [requestNote, setRequestNote] = useState("");
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [requestSent, setRequestSent] = useState(false);
  const [testTo, setTestTo] = useState("");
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
  const requestPending = data.request_pending || requestSent;

  async function submitRequest() {
    const res = await requestSetup.run(requestNote.trim() || undefined);
    if (!res) return;
    setShowRequestForm(false);
    setRequestNote("");
    setRequestSent(true);
    toast.success(t("settings.whatsapp.requestSentToast"));
  }

  async function submitTest(e: React.FormEvent) {
    e.preventDefault();
    if (!testTo.trim()) return;
    const res = await sendTest.run(testTo.trim());
    if (!res) return;
    toast.success(t("settings.whatsapp.testSuccessToast"));
  }

  return (
    <Card>
      <CardHeader
        icon={MessageCircle}
        title={t("settings.whatsapp.title")}
        description={t("settings.whatsapp.description")}
      />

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
            <div className="space-y-3 rounded-xl border border-border bg-surface/50 p-4">
              <p className="flex items-center gap-1.5 text-sm font-semibold">
                <Send className="h-4 w-4 text-brand" aria-hidden />
                {t("settings.whatsapp.testSectionTitle")}
              </p>
              <p className="text-xs text-muted">{t("settings.whatsapp.testSectionIntro")}</p>
              <form onSubmit={submitTest} className="flex flex-wrap items-end gap-3">
                <Field label={t("settings.whatsapp.testFieldLabel")} htmlFor={id("testTo")} className="min-w-56 flex-1">
                  <PhoneInput id={id("testTo")} value={testTo} onChange={setTestTo} />
                </Field>
                <Button type="submit" size="sm" icon={Send} loading={sendTest.busy} disabled={!testTo.trim()}>
                  {t("settings.whatsapp.testButton")}
                </Button>
              </form>
              {sendTest.error && <ErrorNotice message={sendTest.error} />}
            </div>
          ) : (
            <AdminOnlyHint>{t("settings.whatsapp.adminOnlyTest")}</AdminOnlyHint>
          )}

          <p className="text-xs leading-relaxed text-muted">{t("settings.whatsapp.managedByPlatform")}</p>
        </div>
      ) : (
        <div className="space-y-4">
          <Notice tone="info" title={t("settings.whatsapp.notConnectedTitle")}>
            {t("settings.whatsapp.notConnectedBody")}
          </Notice>

          {requestPending ? (
            <Notice tone="brand" icon={Clock} title={t("settings.whatsapp.requestSentTitle")}>
              {t("settings.whatsapp.requestSentBody")}
            </Notice>
          ) : canManage ? (
            <div>
              {!showRequestForm ? (
                <Button icon={HelpCircle} onClick={() => setShowRequestForm(true)}>
                  {t("settings.whatsapp.requestButton")}
                </Button>
              ) : (
                <div className="space-y-2.5 rounded-xl border border-border bg-surface/50 p-4">
                  <p className="text-xs text-muted">{t("settings.whatsapp.requestFormIntro")}</p>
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
            </div>
          ) : (
            <AdminOnlyHint>{t("settings.whatsapp.adminOnlyRequest")}</AdminOnlyHint>
          )}
        </div>
      )}
    </Card>
  );
}
