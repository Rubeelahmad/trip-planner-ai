"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { AlertTriangle, Check, CheckCircle2, Clock, Copy, Download, LifeBuoy, Loader2, X, XCircle } from "lucide-react";
import { useTenant } from "@/components/portal/TenantProvider";
import { onPaddleCheckoutFailed, openPaddleCheckout } from "@/lib/paddle";
import { closePaymentResult, getPaymentResult, showPaymentResult, subscribePaymentResult, type PaymentAction } from "@/lib/paymentResult";
import { downloadReceiptPdf } from "@/lib/receiptPdf";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "admin@plantotravel.co";

const TONE = {
  success: { bar: "from-emerald-500 to-teal-400", ring: "bg-emerald-500/10 text-emerald-500 ring-emerald-500/20", Icon: CheckCircle2 },
  pending: { bar: "from-amber-400 to-orange-400", ring: "bg-amber-500/10 text-amber-500 ring-amber-500/20", Icon: Clock },
  failed: { bar: "from-rose-500 to-red-400", ring: "bg-rose-500/10 text-rose-500 ring-rose-500/20", Icon: XCircle },
} as const;

function CopyReference({ value }: { value: string }) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard unavailable */
        }
      }}
      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand transition hover:bg-brand/10"
    >
      {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      {copied ? t("payResult.copied") : t("payResult.copy")}
    </button>
  );
}

function ActionButton({ action, onDone }: { action: PaymentAction; onDone: () => void }) {
  const primary = (action.kind ?? "secondary") === "primary";
  const cls = clsx(
    "inline-flex h-11 items-center justify-center rounded-xl px-5 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
    primary ? "bg-brand text-brand-foreground shadow-md shadow-brand/25 hover:bg-brand-hover" : "border border-border bg-surface text-foreground hover:border-brand/40 hover:text-brand"
  );
  const run = () => {
    action.onClick?.();
    if (action.closes !== false) onDone();
  };
  if (action.href) {
    return (
      <Link href={action.href} onClick={run} className={cls}>
        {action.label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={run} className={cls}>
      {action.label}
    </button>
  );
}

/**
 * The one place a payment outcome is shown: a clear success, "confirming" or failure card with the reference, the
 * amount and what was bought, a receipt download, and the next step. Replaces Paddle's own plain success screen
 * (see lib/paddle.ts). Also listens for failed checkouts itself, so every flow gets a proper failure modal without
 * each page having to handle it. Mounted once per shell.
 */
export default function PaymentResultHost() {
  const { t } = useLanguage();
  const tenant = useTenant();
  const result = useSyncExternalStore(subscribePaymentResult, getPaymentResult, () => null);
  const [mounted, setMounted] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const pathname = usePathname();

  // A "confirming" card can't be dismissed by hand, so it must end when the page moves on to the real result.
  useEffect(() => {
    const current = getPaymentResult();
    if (current && current.dismissible === false) closePaymentResult();
  }, [pathname]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- document.body only exists on the client; one-time mount gate
    setMounted(true);
  }, []);

  const supportEmail = tenant.agency?.contact_email || CONTACT_EMAIL;

  useEffect(() => {
    return onPaddleCheckoutFailed((f) => {
      const reference = f.invoiceId ? `${t("payResult.invoice")} #${f.invoiceId}` : (f.transactionId ?? undefined);
      const txn = f.transactionId;
      showPaymentResult({
        status: "failed",
        title: t("payResult.failedTitle"),
        message: f.detail ? `${t("payResult.failedMessage")} ${f.detail}` : t("payResult.failedMessage"),
        reference,
        tips: [t("payResult.tip1"), t("payResult.tip2"), t("payResult.tip3"), t("payResult.tip4")],
        actions: [
          ...(txn ? [{ label: t("payResult.tryAgain"), kind: "primary" as const, onClick: () => { try { openPaddleCheckout(txn); } catch { /* not loaded */ } } }] : []),
          { label: t("payResult.contactSupport"), href: `mailto:${supportEmail}?subject=${encodeURIComponent(`${t("payResult.supportSubject")} ${reference ?? ""}`.trim())}`, closes: false },
        ],
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the handler only needs the translator and support address at the moment it fires
  }, [supportEmail]);

  useEffect(() => {
    if (!result || result.dismissible === false) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closePaymentResult();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [result]);

  if (!mounted || !result) return null;
  const tone = TONE[result.status];
  const dismissible = result.dismissible !== false;
  const actions = result.actions ?? [];
  const title = result.titleKey ? t(result.titleKey) : result.title;
  const message = result.messageKey ? t(result.messageKey) : result.message;

  return createPortal(
    <div
      className="modal-backdrop fixed inset-0 z-[2000] flex items-end justify-center bg-[#0e0a1a]/65 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="pay-result-title"
      aria-describedby="pay-result-message"
      onMouseDown={dismissible ? closePaymentResult : undefined}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="modal-card relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-2xl shadow-black/30 sm:max-w-md sm:rounded-3xl"
      >
        <div aria-hidden className={clsx("h-1.5 w-full shrink-0 bg-linear-to-r", tone.bar)} />
        {dismissible && (
          <button
            type="button"
            onClick={closePaymentResult}
            aria-label={t("payResult.close")}
            className="absolute end-3 top-4 flex h-9 w-9 items-center justify-center rounded-full text-muted transition hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        )}

        <div className="scrollbar-brand flex-1 overflow-y-auto px-6 pb-2 pt-8 text-center">
          <span className={clsx("mx-auto flex h-16 w-16 items-center justify-center rounded-full ring-8", tone.ring)}>
            {result.dismissible === false ? <Loader2 className="h-8 w-8 animate-spin" aria-hidden /> : <tone.Icon className="h-8 w-8" aria-hidden />}
          </span>
          <h2 id="pay-result-title" className="font-display mt-5 text-2xl font-semibold tracking-tight">
            {title}
          </h2>
          <p id="pay-result-message" className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            {message}
          </p>

          {(result.details?.length || result.reference) && (
            <dl className="mt-6 divide-y divide-border rounded-2xl border border-border bg-foreground/[0.025] text-start text-sm">
              {result.details?.map((d) => (
                <div key={d.label} className="flex items-start justify-between gap-4 px-4 py-2.5">
                  <dt className="shrink-0 text-muted">{d.label}</dt>
                  <dd className="min-w-0 break-words text-end font-semibold">{d.value}</dd>
                </div>
              ))}
              {result.reference && (
                <div className="flex items-center justify-between gap-3 px-4 py-2">
                  <dt className="shrink-0 text-muted">{t("payResult.reference")}</dt>
                  <dd className="flex min-w-0 items-center gap-1">
                    <span className="truncate font-mono text-xs font-semibold" title={result.reference}>
                      {result.reference}
                    </span>
                    <CopyReference value={result.reference} />
                  </dd>
                </div>
              )}
            </dl>
          )}

          {result.tips && result.tips.length > 0 && (
            <div className="mt-5 rounded-2xl border border-border p-4 text-start">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden />
                {t("payResult.tipsTitle")}
              </p>
              <ul className="mt-2 list-disc space-y-1 ps-5 text-[13px] leading-relaxed text-muted">
                {result.tips.map((tip) => (
                  <li key={tip}>{tip}</li>
                ))}
              </ul>
            </div>
          )}

          {result.note && <p className="mt-4 text-xs leading-relaxed text-muted">{result.note}</p>}
          {result.status === "failed" && result.reference && (
            <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted">
              <LifeBuoy className="h-3.5 w-3.5" aria-hidden />
              {t("payResult.needHelp")}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2 px-6 pb-6 pt-4">
          {result.receipt && (
            <button
              type="button"
              disabled={receiptBusy}
              onClick={async () => {
                setReceiptBusy(true);
                try {
                  await downloadReceiptPdf(result.receipt!);
                } finally {
                  setReceiptBusy(false);
                }
              }}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface text-sm font-semibold transition hover:border-brand/40 hover:text-brand disabled:opacity-60"
            >
              {receiptBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
              {t("payResult.downloadReceipt")}
            </button>
          )}
          {actions.map((a) => (
            <ActionButton key={a.label} action={a} onDone={closePaymentResult} />
          ))}
          {dismissible && actions.length === 0 && (
            <button type="button" onClick={closePaymentResult} className="inline-flex h-11 items-center justify-center rounded-xl bg-brand text-sm font-semibold text-brand-foreground shadow-md shadow-brand/25 hover:bg-brand-hover">
              {t("payResult.done")}
            </button>
          )}
          {dismissible && actions.length > 0 && (
            <button type="button" onClick={closePaymentResult} className="h-10 rounded-xl text-sm font-semibold text-muted transition hover:text-foreground">
              {t("payResult.close")}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
