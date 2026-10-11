"use client";

import { useId, useState } from "react";
import { CheckCircle2, Clock, Key, MessageCircle, Pencil, Phone, Plug, Send, ShieldCheck, Trash2, X } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Input } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { toast } from "@/components/ui/toast";
import { adminApi, type WhatsAppChannel } from "@/lib/b2bApi";
import { useMutation } from "@/lib/useApi";
import { formatDate } from "@/lib/format";

interface FormValues {
  phoneNumberId: string;
  accessToken: string;
  wabaId: string;
  displayPhoneNumber: string;
  appSecret: string;
}

const EMPTY: FormValues = { phoneNumberId: "", accessToken: "", wabaId: "", displayPhoneNumber: "", appSecret: "" };

/** Edit mode pre-fills whatever the backend is willing to hand back
 * (repo.public_whatsapp_channel never includes the access token or app
 * secret) — the two secret fields start blank, and leaving them blank on
 * save keeps whatever's already stored rather than clearing it. */
function valuesFromChannel(channel: WhatsAppChannel): FormValues {
  return {
    phoneNumberId: channel.phone_number_id,
    accessToken: "",
    wabaId: channel.waba_id ?? "",
    displayPhoneNumber: channel.display_phone_number ?? "",
    appSecret: "",
  };
}

/** The admin-side counterpart to the agency's own self-service WhatsApp
 * connect (agency/manage/settings/WhatsAppSection) — same underlying
 * channel, just entered by the platform team on the agency's behalf, e.g.
 * to fulfill a "please set this up for us" request. */
export default function AdminWhatsAppCard({
  agencyId,
  agencyName,
  channel,
  requestPending,
  onChanged,
  onRequestDismissed,
}: {
  agencyId: number;
  agencyName: string;
  channel: WhatsAppChannel | null;
  requestPending: boolean;
  onChanged: (channel: WhatsAppChannel | null) => void;
  onRequestDismissed: () => void;
}) {
  const connect = useMutation((body: Parameters<typeof adminApi.connectAgencyWhatsApp>[1]) => adminApi.connectAgencyWhatsApp(agencyId, body));
  const disconnect = useMutation(() => adminApi.disconnectAgencyWhatsApp(agencyId));
  const dismissRequest = useMutation(() => adminApi.dismissWhatsAppRequest(agencyId));
  const sendTest = useMutation((to: string) => adminApi.testAgencyWhatsApp(agencyId, to));
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [editing, setEditing] = useState(false);
  const [testTo, setTestTo] = useState("");
  const uid = useId();
  const id = (f: string) => `${uid}-${f}`;
  const wasEditing = Boolean(channel);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!values.phoneNumberId.trim()) return;
    if (!wasEditing && (!values.accessToken.trim() || !values.appSecret.trim())) return;
    const res = await connect.run({
      phone_number_id: values.phoneNumberId.trim(),
      access_token: values.accessToken.trim() || undefined,
      waba_id: values.wabaId.trim() || undefined,
      display_phone_number: values.displayPhoneNumber.trim() || undefined,
      app_secret: values.appSecret.trim() || undefined,
    });
    if (!res) return;
    onChanged(res.channel);
    setValues(EMPTY);
    setEditing(false);
    toast.success(wasEditing ? `WhatsApp settings updated for ${agencyName}.` : `WhatsApp connected for ${agencyName}.`);
  }

  function startEditing() {
    if (channel) setValues(valuesFromChannel(channel));
    setEditing(true);
  }

  function cancelEditing() {
    setValues(EMPTY);
    setEditing(false);
  }

  async function disconnectNow() {
    const res = await disconnect.run();
    if (!res) return;
    onChanged(null);
    toast.success("WhatsApp disconnected.");
  }

  async function dismiss() {
    const res = await dismissRequest.run();
    if (!res) return;
    toast.success("Request dismissed.");
    onRequestDismissed();
  }

  async function submitTest(e: React.FormEvent) {
    e.preventDefault();
    if (!testTo.trim()) return;
    const res = await sendTest.run(testTo.trim());
    if (!res) return;
    toast.success("Test message sent — ask the agency to check their WhatsApp.");
  }

  return (
    <Card>
      <CardHeader
        icon={MessageCircle}
        title="WhatsApp"
        description="Connect this agency's WhatsApp Business number on their behalf."
      />

      {requestPending && !channel && (
        <div className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-brand/25 bg-brand/8 p-3.5">
          <p className="flex items-start gap-2 text-xs text-foreground">
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
            {agencyName} requested WhatsApp setup — connect it below to fulfill it.
          </p>
          <Button size="sm" variant="ghost" icon={X} loading={dismissRequest.busy} onClick={dismiss}>
            Dismiss
          </Button>
        </div>
      )}

      {channel && !editing ? (
        <div className="space-y-3">
          <div className="flex items-start gap-3 rounded-xl border border-success/25 bg-success/8 p-3.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
            <div className="text-xs">
              <p className="font-semibold">
                Connected{channel.display_phone_number ? ` — ${channel.display_phone_number}` : ""}
              </p>
              <p className="mt-0.5 text-muted">
                Phone number ID <span className="font-mono">{channel.phone_number_id}</span> · connected{" "}
                {formatDate(channel.created_at)}
                {channel.has_app_secret && " · signature verification on"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" icon={Pencil} onClick={startEditing}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" icon={Trash2} loading={disconnect.busy} onClick={disconnectNow}>
              Disconnect
            </Button>
          </div>

          <div className="space-y-2.5 rounded-xl border border-border bg-surface/50 p-3.5">
            <p className="flex items-center gap-1.5 text-xs font-semibold">
              <Send className="h-3.5 w-3.5 text-brand" aria-hidden />
              Send a test message
            </p>
            <p className="text-[11px] text-muted">Confirm this connection actually works before telling {agencyName} it&apos;s done.</p>
            <form onSubmit={submitTest} className="flex flex-wrap items-end gap-2.5">
              <Field label="Recipient's WhatsApp number" htmlFor={id("testTo")} className="min-w-56 flex-1">
                <PhoneInput id={id("testTo")} value={testTo} onChange={setTestTo} />
              </Field>
              <Button type="submit" size="sm" icon={Send} loading={sendTest.busy} disabled={!testTo.trim()}>
                Send test
              </Button>
            </form>
            {sendTest.error && <ErrorNotice message={sendTest.error} />}
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3.5">
          {editing && (
            <p className="text-[11px] leading-relaxed text-muted">
              Leave the access token or app secret blank to keep the one already on file.
            </p>
          )}
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Phone number ID" htmlFor={id("phone")}>
              <Input
                id={id("phone")}
                icon={Phone}
                value={values.phoneNumberId}
                onChange={(e) => setValues((v) => ({ ...v, phoneNumberId: e.target.value }))}
                placeholder="123456789012345"
                required
              />
            </Field>
            <Field
              label="Access token"
              htmlFor={id("token")}
              hint={editing ? "Leave blank to keep the current token." : "Use a permanent System User token."}
            >
              <Input
                id={id("token")}
                icon={Key}
                type="password"
                value={values.accessToken}
                onChange={(e) => setValues((v) => ({ ...v, accessToken: e.target.value }))}
                placeholder={editing ? "••••••••" : "EAAG..."}
                required={!editing}
              />
            </Field>
            <Field label="Display number" htmlFor={id("display")}>
              <Input
                id={id("display")}
                value={values.displayPhoneNumber}
                onChange={(e) => setValues((v) => ({ ...v, displayPhoneNumber: e.target.value }))}
                placeholder="+1 555 010 0000"
              />
            </Field>
            <Field
              label="App secret"
              htmlFor={id("secret")}
              hint={editing ? "Leave blank to keep the current app secret." : "Required — enables inbound webhook signature verification."}
            >
              <Input
                id={id("secret")}
                icon={ShieldCheck}
                type="password"
                value={values.appSecret}
                onChange={(e) => setValues((v) => ({ ...v, appSecret: e.target.value }))}
                placeholder={editing ? "••••••••" : undefined}
                required={!editing}
              />
            </Field>
            <Field label="Business account ID" htmlFor={id("waba")} hint="Optional — not required to send or receive messages.">
              <Input
                id={id("waba")}
                value={values.wabaId}
                onChange={(e) => setValues((v) => ({ ...v, wabaId: e.target.value }))}
                placeholder="1857711068527512"
              />
            </Field>
          </div>
          {connect.error && <ErrorNotice message={connect.error} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              size="sm"
              icon={Plug}
              loading={connect.busy}
              disabled={!values.phoneNumberId.trim() || (!editing && (!values.accessToken.trim() || !values.appSecret.trim()))}
            >
              {editing ? "Save changes" : "Connect WhatsApp"}
            </Button>
            {editing && (
              <Button type="button" size="sm" variant="ghost" onClick={cancelEditing} disabled={connect.busy}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
    </Card>
  );
}
