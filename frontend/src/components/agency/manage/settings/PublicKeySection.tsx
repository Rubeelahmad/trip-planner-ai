"use client";

import { useState } from "react";
import { KeyRound, RefreshCw, ShieldCheck } from "lucide-react";
import { Button, Card, CardHeader, CopyField, Notice } from "@/components/ui";
import { useMutation } from "@/lib/useApi";
import { agencyApi, type Agency } from "@/lib/b2bApi";
import { AdminOnlyHint, ConfirmModal } from "@/components/agency/manage/shared";

export default function PublicKeySection({
  agency,
  canManage,
  onRotated,
}: {
  agency: Agency;
  canManage: boolean;
  onRotated: (agency: Agency) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const rotate = useMutation(agencyApi.rotateKey);

  async function confirmRotate() {
    const res = await rotate.run();
    if (!res) return;
    setConfirming(false);
    onRotated(res.agency);
  }

  return (
    <Card>
      <CardHeader
        icon={KeyRound}
        title="Public key"
        description="Identifies your agency in every snippet and link above."
      />
      <CopyField value={agency.public_key} label="Copy key" />
      <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <span>
          It&apos;s safe to publish — the key only opens your traveller-facing planner. It can&apos;t sign in to this
          dashboard or read your leads, billing or settings.
        </span>
      </p>

      <div className="mt-5 flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted">
          Rotate the key to retire every existing snippet and link at once — for example after moving to a new website.
        </p>
        {canManage ? (
          <Button
            variant="secondary"
            icon={RefreshCw}
            onClick={() => {
              rotate.setError(null);
              setConfirming(true);
            }}
          >
            Rotate key
          </Button>
        ) : (
          <AdminOnlyHint>Only your agency admin can rotate the key.</AdminOnlyHint>
        )}
      </div>

      <ConfirmModal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Rotate your public key?"
        description="A new key is generated straight away."
        confirmLabel="Rotate key"
        confirmVariant="danger"
        confirmIcon={RefreshCw}
        busy={rotate.busy}
        error={rotate.error}
        onConfirm={confirmRotate}
      >
        <Notice tone="danger" title="Existing snippets stop working immediately">
          Every website snippet, iframe, shared link and QR code that uses{" "}
          <code className="font-mono text-xs">{agency.public_key}</code> will show travellers &ldquo;This planner link
          isn&apos;t valid&rdquo; until you replace it.
        </Notice>
        <p>
          After rotating, copy the new snippets from this page and update your website, emails and social profiles.
          Your visitors, leads and credits are not affected.
        </p>
      </ConfirmModal>
    </Card>
  );
}
