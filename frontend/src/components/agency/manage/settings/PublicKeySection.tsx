"use client";

import { useState } from "react";
import { KeyRound, RefreshCw, ShieldCheck } from "lucide-react";
import { Button, Card, CardHeader, CopyField, Notice } from "@/components/ui";
import { useMutation } from "@/lib/useApi";
import { agencyApi, type Agency } from "@/lib/b2bApi";
import { AdminOnlyHint, ConfirmModal } from "@/components/agency/manage/shared";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function PublicKeySection({
  agency,
  canManage,
  onRotated,
}: {
  agency: Agency;
  canManage: boolean;
  onRotated: (agency: Agency) => void;
}) {
  const { t } = useLanguage();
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
        title={t("settings.publicKey.title")}
        description={t("settings.publicKey.description")}
      />
      <CopyField value={agency.public_key} label={t("settings.publicKey.copyKey")} />
      <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <span>
          {t("settings.publicKey.safeToPublish")}
        </span>
      </p>

      <div className="mt-5 flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted">
          {t("settings.publicKey.rotateHint")}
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
            {t("settings.publicKey.rotateButton")}
          </Button>
        ) : (
          <AdminOnlyHint>{t("settings.publicKey.adminOnly")}</AdminOnlyHint>
        )}
      </div>

      <ConfirmModal
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t("settings.publicKey.confirmTitle")}
        description={t("settings.publicKey.confirmDescription")}
        confirmLabel={t("settings.publicKey.rotateButton")}
        confirmVariant="danger"
        confirmIcon={RefreshCw}
        busy={rotate.busy}
        error={rotate.error}
        onConfirm={confirmRotate}
      >
        <Notice tone="danger" title={t("settings.publicKey.noticeTitle")}>
          {t("settings.publicKey.noticeBodyPrefix")}{" "}
          <code className="font-mono text-xs">{agency.public_key}</code> {t("settings.publicKey.noticeBodySuffix")}
        </Notice>
        <p>
          {t("settings.publicKey.afterRotating")}
        </p>
      </ConfirmModal>
    </Card>
  );
}
