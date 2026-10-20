"use client";

import { useEffect, useId, useState } from "react";
import { MessageCirclePlus, Search } from "lucide-react";
import { Avatar, Button, ErrorNotice, Field, Input, Modal } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import { agencyApi, type Lead } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Start a chat with a lead who has a phone number, or with any new number (it becomes a lead).
 * Nothing is sent: the first message to someone who hasn't written to you is a template. */
export function NewChatModal({
  open,
  onClose,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  /** The chat exists now: select it. */
  onStarted: (conversationId: number) => void;
}) {
  const { t } = useLanguage();
  const uid = useId();
  const [q, setQ] = useState("");
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const id = setTimeout(() => {
      agencyApi
        .leads({ q: q.trim() || undefined, limit: 30 })
        .then((res) => !cancelled && setLeads(res.leads.filter((l) => l.phone).slice(0, 8)))
        .catch(() => !cancelled && setLeads([]));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [q, open]);

  async function start(body: { lead_id: number } | { phone: string; name?: string }) {
    setBusy(true);
    setError(null);
    try {
      const res = await agencyApi.whatsappInboxStart(body);
      onStarted(res.conversation_id);
      onClose();
      setPhone("");
      setName("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t("waInbox.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t("waInbox.newChat")} description={t("waInbox.newChatIntro")} icon={MessageCirclePlus}>
      <div className="space-y-5">
        <div>
          <p className="mb-1.5 text-xs font-semibold">{t("waInbox.newChatLead")}</p>
          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("waInbox.newChatSearch")}
              aria-label={t("waInbox.newChatSearch")}
              className="w-full rounded-xl border border-border bg-background py-2 pe-3 ps-9 text-sm outline-none focus:border-brand"
            />
          </div>
          <ul className="mt-2 max-h-52 space-y-1 overflow-y-auto">
            {leads === null ? (
              <li className="px-2 py-3 text-xs text-muted">…</li>
            ) : leads.length === 0 ? (
              <li className="px-2 py-3 text-xs text-muted">{t("waInbox.newChatNoLeads")}</li>
            ) : (
              leads.map((l) => (
                <li key={l.id}>
                  <button
                    disabled={busy}
                    onClick={() => void start({ lead_id: l.id })}
                    className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-start hover:bg-background"
                  >
                    <Avatar name={l.name} className="h-8 w-8" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{l.name}</span>
                      <span className="block truncate text-xs text-muted" dir="ltr">{l.phone}</span>
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>

        <div className="border-t border-border pt-4">
          <p className="mb-2 text-xs font-semibold">{t("waInbox.newChatNumber")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("waInbox.newChatNumberLabel")} htmlFor={`${uid}-phone`}>
              <PhoneInput id={`${uid}-phone`} value={phone} onChange={setPhone} />
            </Field>
            <Field label={t("waInbox.newChatName")} htmlFor={`${uid}-name`}>
              <Input id={`${uid}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </Field>
          </div>
          <Button className="mt-3" icon={MessageCirclePlus} loading={busy} disabled={!phone.trim()} onClick={() => void start({ phone, name: name.trim() || undefined })}>
            {t("waInbox.newChatStart")}
          </Button>
        </div>

        {error && <ErrorNotice message={error} />}
      </div>
    </Modal>
  );
}
