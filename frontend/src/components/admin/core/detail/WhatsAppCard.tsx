"use client";

import { useId, useState } from "react";
import { CheckCircle2, Clock, Key, MessageCircle, Phone, Plug, ShieldCheck, Trash2, X } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Input } from "@/components/ui";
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
  const connect = useMutation(adminApi.connectAgencyWhatsApp);
  const disconnect = useMutation(adminApi.disconnectAgencyWhatsApp);
  const dismissRequest = useMutation(adminApi.dismissWhatsAppRequest);
  const [values, setValues] = useState<FormValues>(EMPTY);
  const uid = useId();
  const id = (f: string) => `${uid}-${f}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!values.phoneNumberId.trim() || !values.accessToken.trim() || !values.appSecret.trim()) return;
    const res = await connect.run(agencyId, {
      phone_number_id: values.phoneNumberId.trim(),
      access_token: values.accessToken.trim(),
      waba_id: values.wabaId.trim() || undefined,
      display_phone_number: values.displayPhoneNumber.trim() || undefined,
      app_secret: values.appSecret.trim(),
    });
    if (!res) return;
    onChanged(res.channel);
    setValues(EMPTY);
    toast.success(`WhatsApp connected for ${agencyName}.`);
  }

  async function disconnectNow() {
    const res = await disconnect.run(agencyId);
    if (!res) return;
    onChanged(null);
    toast.success("WhatsApp disconnected.");
  }

  async function dismiss() {
    const res = await dismissRequest.run(agencyId);
    if (!res) return;
    toast.success("Request dismissed.");
    onRequestDismissed();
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

      {channel ? (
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
          <Button size="sm" variant="ghost" icon={Trash2} loading={disconnect.busy} onClick={disconnectNow}>
            Disconnect
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3.5">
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
            <Field label="Access token" htmlFor={id("token")} hint="Use a permanent System User token.">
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
            <Field label="Display number" htmlFor={id("display")}>
              <Input
                id={id("display")}
                value={values.displayPhoneNumber}
                onChange={(e) => setValues((v) => ({ ...v, displayPhoneNumber: e.target.value }))}
                placeholder="+1 555 010 0000"
              />
            </Field>
            <Field label="App secret" htmlFor={id("secret")} hint="Required — enables inbound webhook signature verification.">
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
          <Button type="submit" size="sm" icon={Plug} loading={connect.busy} disabled={!values.phoneNumberId.trim() || !values.accessToken.trim()}>
            Connect WhatsApp
          </Button>
        </form>
      )}
    </Card>
  );
}
