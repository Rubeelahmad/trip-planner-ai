"use client";

import { useId, useState } from "react";
import { CheckCircle2, Clock, HelpCircle, Key, MessageCircle, Phone, Plug, ShieldCheck, Trash2 } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Input, Notice, Skeleton, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { agencyApi } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { AdminOnlyHint, ConfirmModal } from "@/components/agency/manage/shared";
import { formatDate } from "@/lib/format";

interface FormValues {
  phoneNumberId: string;
  accessToken: string;
  wabaId: string;
  displayPhoneNumber: string;
  appSecret: string;
}

const EMPTY: FormValues = { phoneNumberId: "", accessToken: "", wabaId: "", displayPhoneNumber: "", appSecret: "" };

export default function WhatsAppSection({ canManage }: { canManage: boolean }) {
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
        <CardHeader icon={MessageCircle} title="WhatsApp" description="Let travellers message your AI planner directly on WhatsApp." />
        <ErrorNotice message={error} onRetry={reload} />
      </Card>
    );
  }

  if (!data) {
    return (
      <Card>
        <CardHeader icon={MessageCircle} title="WhatsApp" description="Let travellers message your AI planner directly on WhatsApp." />
        <Skeleton className="h-11 w-full" />
      </Card>
    );
  }

  const channel = data.channel;
  const webhookAvailable = data.webhook_available;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!values.phoneNumberId.trim() || !values.accessToken.trim()) return;
    const res = await connect.run({
      phone_number_id: values.phoneNumberId.trim(),
      access_token: values.accessToken.trim(),
      waba_id: values.wabaId.trim() || undefined,
      display_phone_number: values.displayPhoneNumber.trim() || undefined,
      app_secret: values.appSecret.trim() || undefined,
    });
    if (!res) return;
    setData({ channel: res.channel, webhook_available: webhookAvailable, request_pending: false });
    setValues(EMPTY);
    toast.success("WhatsApp connected — messages to your number now reach your AI planner.");
  }

  async function confirmDisconnect() {
    const res = await disconnect.run();
    if (!res) return;
    setConfirmingDisconnect(false);
    setData({ channel: null, webhook_available: webhookAvailable, request_pending: false });
    toast.success("WhatsApp disconnected.");
  }

  async function submitRequest() {
    const res = await requestSetup.run(requestNote.trim() || undefined);
    if (!res) return;
    setData({ channel: null, webhook_available: webhookAvailable, request_pending: true });
    setShowRequestForm(false);
    setRequestNote("");
    toast.success("Request sent — our team will reach out to connect your number.");
  }

  return (
    <Card>
      <CardHeader
        icon={MessageCircle}
        title="WhatsApp"
        description="Let travellers message your AI planner directly on WhatsApp — every conversation becomes a lead."
      />

      {!webhookAvailable && (
        <Notice tone="info" title="Not set up on this platform yet">
          Contact Plan To Travel support to enable WhatsApp for your account before connecting a number.
        </Notice>
      )}

      {!channel && data.request_pending && (
        <Notice tone="brand" icon={Clock} title="Request sent">
          Our team will connect your WhatsApp number and let you know once it&apos;s live.
        </Notice>
      )}

      {channel ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-success/25 bg-success/8 p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden />
            <div className="text-sm">
              <p className="font-semibold">
                Connected{channel.display_phone_number ? ` — ${channel.display_phone_number}` : ""}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                Phone number ID <span className="font-mono">{channel.phone_number_id}</span> · connected{" "}
                {formatDate(channel.created_at)}
                {channel.has_app_secret && " · signature verification on"}
              </p>
            </div>
          </div>
          {canManage ? (
            <Button variant="ghost" icon={Trash2} onClick={() => setConfirmingDisconnect(true)}>
              Disconnect
            </Button>
          ) : (
            <AdminOnlyHint>Only your agency admin can disconnect WhatsApp.</AdminOnlyHint>
          )}
        </div>
      ) : data.request_pending ? null : canManage ? (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-xs leading-relaxed text-muted">
            Get these values from your Meta Business App&apos;s WhatsApp &gt; API Setup page. Your AI planner replies
            to whichever number you connect here.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Phone number ID" htmlFor={id("phone")} hint="From Meta's API Setup page, not the phone number itself.">
              <Input
                id={id("phone")}
                icon={Phone}
                value={values.phoneNumberId}
                onChange={(e) => setValues((v) => ({ ...v, phoneNumberId: e.target.value }))}
                placeholder="123456789012345"
                required
              />
            </Field>
            <Field label="Access token" htmlFor={id("token")} hint="A permanent token — a temporary 24-hour one will stop working.">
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
            <Field label="Display number" htmlFor={id("display")} hint="Optional — shown to your team, not sent anywhere.">
              <Input
                id={id("display")}
                value={values.displayPhoneNumber}
                onChange={(e) => setValues((v) => ({ ...v, displayPhoneNumber: e.target.value }))}
                placeholder="+1 555 010 0000"
              />
            </Field>
            <Field label="App secret" htmlFor={id("secret")} hint="Optional — verifies incoming messages really came from Meta.">
              <Input
                id={id("secret")}
                icon={ShieldCheck}
                type="password"
                value={values.appSecret}
                onChange={(e) => setValues((v) => ({ ...v, appSecret: e.target.value }))}
                placeholder="Optional"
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
              Connect WhatsApp
            </Button>
            {!showRequestForm && (
              <button
                type="button"
                onClick={() => setShowRequestForm(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted underline-offset-2 hover:text-brand hover:underline"
              >
                <HelpCircle className="h-3.5 w-3.5" aria-hidden />
                Prefer we set this up for you?
              </button>
            )}
          </div>

          {showRequestForm && (
            <div className="space-y-2.5 rounded-xl border border-border bg-surface/50 p-4">
              <p className="text-xs text-muted">
                Our team will create the Meta app, connect your number and paste in the credentials for you —
                just tell us anything useful (your WhatsApp Business number, timeline).
              </p>
              <Textarea
                value={requestNote}
                onChange={(e) => setRequestNote(e.target.value)}
                placeholder="Optional note for our team…"
                rows={2}
                maxLength={1000}
              />
              {requestSetup.error && <ErrorNotice message={requestSetup.error} />}
              <div className="flex gap-2">
                <Button size="sm" loading={requestSetup.busy} onClick={submitRequest}>
                  Send request
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setShowRequestForm(false)} disabled={requestSetup.busy}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </form>
      ) : (
        <AdminOnlyHint>Only your agency admin can connect WhatsApp.</AdminOnlyHint>
      )}

      <ConfirmModal
        open={confirmingDisconnect}
        onClose={() => setConfirmingDisconnect(false)}
        title="Disconnect WhatsApp?"
        description="Travellers messaging your number will stop reaching your AI planner until you reconnect it."
        confirmLabel="Disconnect"
        confirmVariant="danger"
        confirmIcon={Trash2}
        busy={disconnect.busy}
        error={disconnect.error}
        onConfirm={confirmDisconnect}
      >
        <p>You can reconnect the same or a different number at any time — nothing else about your account changes.</p>
      </ConfirmModal>
    </Card>
  );
}
