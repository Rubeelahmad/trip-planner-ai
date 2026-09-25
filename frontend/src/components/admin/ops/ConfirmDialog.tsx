"use client";

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button, ErrorNotice, Modal } from "@/components/ui";

/** A confirmation modal for consequential actions: states the consequence,
 * shows a busy state on the confirm button and the API error inline. */
export default function ConfirmDialog({
  title,
  description,
  children,
  confirmLabel,
  confirmIcon,
  cancelLabel = "Cancel",
  tone = "primary",
  busy,
  error,
  onConfirm,
  onClose,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  confirmLabel: string;
  confirmIcon?: LucideIcon;
  cancelLabel?: string;
  tone?: "primary" | "danger" | "success";
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title={title}
      description={description}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={tone} icon={confirmIcon} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {children}
        {error && <ErrorNotice message={error} />}
      </div>
    </Modal>
  );
}
