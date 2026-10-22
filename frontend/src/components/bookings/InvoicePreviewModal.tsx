"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, FileText, RefreshCw } from "lucide-react";
import { Button, ErrorNotice, Modal, Notice, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/useApi";
import { invoiceUrl, mintInvoiceLink, type BookingsMode } from "./bookingParts";

/** In-page PDF preview. Mount it only while it is open: every mount mints a fresh signed link (they expire after 15 minutes,
 * so a link is never reused from an earlier open). */
export function InvoicePreviewModal({
  mode, invoiceId, invoiceNumber, onClose,
}: {
  mode: BookingsMode;
  invoiceId: number;
  invoiceNumber?: string;
  onClose: () => void;
}) {
  const link = useApi(() => mintInvoiceLink(mode, invoiceId), [mode, invoiceId]);
  const [expiredUrl, setExpiredUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const ready = link.data && !link.loading ? link.data : null;
  const url = ready ? invoiceUrl(ready) : null;
  const readyUrl = ready?.url ?? null;
  const ttl = ready?.expires_in_seconds ?? 0;

  useEffect(() => {
    if (!readyUrl) return;
    const timer = setTimeout(() => setExpiredUrl(readyUrl), Math.max(ttl - 10, 1) * 1000);
    return () => clearTimeout(timer);
  }, [readyUrl, ttl]);

  const expired = !!readyUrl && expiredUrl === readyUrl;
  const failed = !!readyUrl && failedUrl === readyUrl;
  const number = ready?.invoice_number ?? invoiceNumber ?? "Invoice";

  function download() {
    if (!url) return;
    // The filename comes from the server (Content-Disposition); `download` is a hint the browser uses for same-origin links.
    const a = document.createElement("a");
    a.href = url;
    a.download = `${number}.pdf`;
    a.target = "_blank";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const usable = !!url && !expired;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      icon={FileText}
      title={number}
      description="PDF preview. The secure link expires after 15 minutes."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button variant="secondary" icon={Download} disabled={!usable} onClick={download}>Download</Button>
          <Button icon={ExternalLink} disabled={!usable} onClick={() => url && window.open(url, "_blank", "noopener")}>Open in new tab</Button>
        </>
      }
    >
      {link.error && !ready ? (
        <ErrorNotice message={link.error} onRetry={link.reload} />
      ) : !ready ? (
        <Skeleton className="h-[60dvh] w-full" />
      ) : expired ? (
        <Notice tone="warning" title="This preview link has expired" action={<Button size="sm" icon={RefreshCw} onClick={link.reload}>Get a new link</Button>}>
          For security, invoice links only work for 15 minutes.
        </Notice>
      ) : (
        <div className="space-y-3">
          {failed && (
            <Notice tone="warning" title="The preview could not be shown here">
              Your browser blocked the embedded preview. Use Open in new tab or Download instead.
            </Notice>
          )}
          <iframe
            key={ready.url}
            src={url ?? undefined}
            title={`Invoice ${number}`}
            className="h-[60dvh] w-full rounded-xl border border-border bg-background"
            onError={() => setFailedUrl(ready.url)}
          />
          <p className="text-xs text-muted">If the page above stays blank, the link may have expired or your browser may be blocking embedded PDFs: open it in a new tab.</p>
        </div>
      )}
    </Modal>
  );
}
