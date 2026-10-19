"use client";

/** Shared "send to someone" modal — used by both the custom-proposal and
 * trip-plan editors. Lets the agency pick any existing lead (not just
 * whichever one the item happens to be linked to) to auto-fill the
 * email/phone, or type a value manually for someone not yet in the
 * pipeline. */
import { useEffect, useState } from "react";
import { Button, ErrorNotice, Field, Input, Modal, Select } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import type { Lead } from "@/lib/b2bApi";

const MANUAL_OPTION = "manual";

export function SendModal({
  open, onClose, kind, leads, defaultLeadId, onSend,
}: {
  open: boolean;
  onClose: () => void;
  kind: "email" | "whatsapp";
  /** The agency's full lead list — not just whichever lead (if any) this
   * item happens to be linked to, so an agency can send it to anyone
   * already in their pipeline, not only the one person it was drafted for. */
  leads: Lead[];
  defaultLeadId: number | "";
  onSend: (value: string) => Promise<void>;
}) {
  const [leadId, setLeadId] = useState<number | typeof MANUAL_OPTION>(defaultLeadId || MANUAL_OPTION);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedLead = leadId === MANUAL_OPTION ? null : leads.find((l) => l.id === leadId) ?? null;

  useEffect(() => {
    if (!open) return;
    // Pre-fills from the linked lead (if any) each time the modal opens —
    // syncing to an external prop, not derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLeadId(defaultLeadId || MANUAL_OPTION);
    const lead = defaultLeadId ? leads.find((l) => l.id === defaultLeadId) : null;
    setValue((kind === "email" ? lead?.email : lead?.phone) || "");
  }, [open, defaultLeadId, leads, kind]);

  function pickLead(next: number | typeof MANUAL_OPTION) {
    setLeadId(next);
    if (next === MANUAL_OPTION) return;
    const lead = leads.find((l) => l.id === next);
    setValue((kind === "email" ? lead?.email : lead?.phone) || "");
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onSend(value.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={kind === "email" ? "Send by email" : "Send on WhatsApp"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={!value.trim()}>
            Send
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Send to" htmlFor="send-modal-lead" hint="Pick anyone already in your leads, or type an address/number below.">
          <Select
            id="send-modal-lead"
            value={leadId}
            onChange={(e) => pickLead(e.target.value === MANUAL_OPTION ? MANUAL_OPTION : Number(e.target.value))}
          >
            <option value={MANUAL_OPTION}>Type manually</option>
            {leads.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </Field>
        {selectedLead && kind === "email" && !selectedLead.email && (
          <p className="text-xs text-warning">This lead has no email on file — enter one below.</p>
        )}
        {selectedLead && kind === "whatsapp" && !selectedLead.phone && (
          <p className="text-xs text-warning">This lead has no phone number on file — enter one below.</p>
        )}

        {kind === "email" ? (
          <Field label="Email address" htmlFor="send-modal-value">
            <Input
              id="send-modal-value"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              type="email"
              placeholder="traveler@example.com"
            />
          </Field>
        ) : (
          <Field label="Phone number" htmlFor="send-modal-value">
            <PhoneInput id="send-modal-value" value={value} onChange={setValue} />
          </Field>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <ErrorNotice message={error} />
        </div>
      )}
    </Modal>
  );
}
