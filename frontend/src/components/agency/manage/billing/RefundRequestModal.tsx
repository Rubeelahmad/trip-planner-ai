"use client";

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button, ErrorNotice, Field, KeyValue, Modal, Skeleton, Spinner, Textarea } from "@/components/ui";
import { agencyApi, type Invoice, type RefundQuote } from "@/lib/b2bApi";
import { formatMoney, formatNumber } from "@/lib/format";

const REASON_MIN = 10;

/** Fetches a live quote the moment it opens (not reused from any stale
 * number elsewhere) — eligibility and the unused-credit proportion can
 * both have moved since the invoice was last loaded. See
 * app/platform/refunds.py's module docstring for the full calculation. */
export default function RefundRequestModal({
  invoice,
  onClose,
  onSubmitted,
}: {
  invoice: Invoice | null;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const [quote, setQuote] = useState<RefundQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!invoice) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicks off the quote fetch this effect exists for; the loading flag has to flip the instant the fetch starts, not on some later event
    setLoadingQuote(true);
    agencyApi
      .refundQuote(invoice.id)
      .then((q) => {
        if (!cancelled) setQuote(q);
      })
      .catch((err) => {
        if (!cancelled) setQuoteError(err instanceof Error ? err.message : "This invoice isn't eligible for a refund.");
      })
      .finally(() => {
        if (!cancelled) setLoadingQuote(false);
      });
    return () => {
      cancelled = true;
    };
    // `invoice` identity is what should re-trigger the fetch; the reset of
    // quote/error/reason below happens via the parent remounting this
    // component (see billing/page.tsx's `key={refunding?.id}`), not here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.id]);

  async function submit() {
    if (!invoice || reason.trim().length < REASON_MIN) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await agencyApi.requestRefund(invoice.id, reason.trim());
      onSubmitted();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Could not submit your request — please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={invoice !== null}
      onClose={onClose}
      title="Request a refund"
      description={invoice ? `${invoice.description} · #${invoice.id}` : ""}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            loading={submitting}
            disabled={!quote || reason.trim().length < REASON_MIN}
          >
            Submit request
          </Button>
        </>
      }
    >
      {loadingQuote ? (
        <div className="space-y-3 py-2" aria-busy="true">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : quoteError ? (
        <ErrorNotice message={quoteError} />
      ) : quote && invoice ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-background px-4 py-2">
            <KeyValue label="Unused credits">
              <span className="tabular-nums">{formatNumber(quote.credits_clawback)}</span>
            </KeyValue>
            <KeyValue label="Refund amount">
              <span className="tabular-nums">{formatMoney(quote.gross_refund_cents, invoice.currency)}</span>
            </KeyValue>
            <KeyValue label={`Estimated payment processing fee (${(quote.effective_fee_bps / 100).toFixed(1)}%)`}>
              <span className="tabular-nums text-danger">-{formatMoney(quote.fee_cents, invoice.currency)}</span>
            </KeyValue>
            <KeyValue label={`Service fee (${(quote.platform_fee_bps / 100).toFixed(1)}%)`}>
              <span className="tabular-nums text-danger">-{formatMoney(quote.platform_fee_cents, invoice.currency)}</span>
            </KeyValue>
            <KeyValue label="You'll receive">
              <span className="font-semibold tabular-nums text-success">
                {formatMoney(quote.net_refund_cents, invoice.currency)}
              </span>
            </KeyValue>
            {quote.tax_in_net_cents !== null && (
              <p className="pt-1 text-right text-[11px] text-muted">
                (includes {formatMoney(quote.tax_in_net_cents, invoice.currency)} tax — not an extra deduction, just
                part of the amount above)
              </p>
            )}
          </div>

          {quote.credits_clawback === 0 && (
            <p className="flex items-start gap-1.5 text-xs text-muted">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
              All {formatNumber(invoice.credits)} credits from this invoice have already been used, so there&apos;s
              nothing left to refund.
            </p>
          )}

          <p className="text-xs leading-relaxed text-muted">
            The estimated payment processing fee covers the payment provider&apos;s own non-refundable transaction fee
            (calculated from your original payment, not a flat guess); the service fee is Plan To Travel&apos;s own
            fixed fee for processing a refund — see our{" "}
            <a href="/refund-policy" target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline">
              refund policy
            </a>{" "}
            for details. The amount above is locked in the moment you submit this request — it&apos;s exactly what you&apos;ll
            receive, even if your credits balance changes before a super admin reviews it. Approving this request
            will deduct {formatNumber(quote.credits_clawback)} credits from your balance and refund the amount above
            to your original payment method.
          </p>

          <Field label="Why are you requesting this refund?" htmlFor="refund-reason">
            <Textarea
              id="refund-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder="Tell us what happened — this helps us review your request quickly."
            />
          </Field>

          {submitError && <ErrorNotice message={submitError} />}
        </div>
      ) : (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
    </Modal>
  );
}
