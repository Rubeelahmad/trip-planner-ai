"use client";

import { useEffect, useState } from "react";
import { Clock, Coins, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { Button, Card, EmptyState, ErrorNotice, Notice, PageHeader, Skeleton, Tabs } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useApi, useMutation } from "@/lib/useApi";
import { agencyApi, publicApi, type BillingType, type Invoice, type Plan } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { formatDateTime, formatMoney } from "@/lib/format";
import { showPaymentResult } from "@/lib/paymentResult";
import { initPaddle, onPaddleCheckoutCompleted, openPaddleCheckout } from "@/lib/paddle";
import { ConfirmModal, SectionHeading, ViewOnlyNotice } from "@/components/agency/manage/shared";
import { CreditsHero, CreditsHeroSkeleton, PlanCard } from "@/components/agency/manage/billing/BillingParts";
import { CheckoutModal, CreditHistoryTable, InvoicesTable } from "@/components/agency/manage/billing/BillingTables";
import RefundRequestModal from "@/components/agency/manage/billing/RefundRequestModal";

function scrollToPlans() {
  document.getElementById("plans")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

interface StripeReturn {
  status: "success" | "cancelled";
  invoiceId: number;
}

/** Reads (and doesn't act on) the `?stripe=...&invoice=...` Stripe put on
 * the success/cancel redirect URL — safe to call during render (a lazy
 * useState initializer), never inside an effect body. */
function readStripeReturn(): StripeReturn | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const status = params.get("stripe");
  const invoiceId = Number(params.get("invoice"));
  if ((status === "success" || status === "cancelled") && Number.isFinite(invoiceId)) {
    return { status, invoiceId };
  }
  return null;
}

function stripQueryParams() {
  const url = new URL(window.location.href);
  url.searchParams.delete("stripe");
  url.searchParams.delete("invoice");
  url.searchParams.delete("session_id");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

/** The plan with the lowest price per credit in a group (only when there's a real choice). */
function bestValueId(plans: Plan[]): number | null {
  const priced = plans.filter((p) => p.included_credits > 0);
  if (priced.length < 2) return null;
  const best = priced.reduce((a, b) =>
    b.price_cents / b.included_credits < a.price_cents / a.included_credits ? b : a
  );
  return best.id;
}

export default function AgencyBillingPage() {
  const { t } = useLanguage();
  const PLAN_TABS: { value: BillingType; label: string; empty: string }[] = [
    { value: "monthly", label: t("billing.monthly"), empty: t("billing.noMonthly") },
    { value: "annual", label: t("billing.annual"), empty: t("billing.noAnnual") },
    { value: "credits", label: t("billing.creditPacks"), empty: t("billing.noCreditPacks") },
  ];
  const { agency: sessionAgency, isAgencyAdmin, refresh } = useDashboard();
  const billing = useApi(() => agencyApi.billing(), []);
  const pricing = useApi(() => publicApi.plans(), []);
  const usage = useApi(() => agencyApi.overview(30), []);
  const refundRequests = useApi(() => agencyApi.refundRequests(), []);

  const [tab, setTab] = useState<BillingType | null>(null);
  const [choosing, setChoosing] = useState<Plan | null>(null);
  const [cancelling, setCancelling] = useState<Invoice | null>(null);
  const [refunding, setRefunding] = useState<Invoice | null>(null);
  const checkout = useMutation(agencyApi.checkout);
  const payInvoice = useMutation(agencyApi.payInvoice);
  const cancel = useMutation(agencyApi.cancelInvoice);
  const paymentGateway = pricing.data?.payment_gateway;
  const canPayOnline = (paymentGateway?.stripe_enabled || paymentGateway?.paddle_enabled) ?? false;
  // Tracks which specific pending invoice's "Pay now" button is mid-request
  // — checkout.busy alone can't tell rows apart since it's one shared flag
  // for the mutation, and both the summary banner and the invoices table
  // below can each trigger this for a different row.
  const [payingInvoiceId, setPayingInvoiceId] = useState<number | null>(null);

  // Confirms payment right after returning from Stripe Checkout, instead
  // of leaving the invoice showing "pending" until the webhook happens to
  // arrive first — see sync-stripe on the backend. Read once, lazily, as
  // part of the initial render (not in an effect body); the effect below
  // only ever *acts* on the value, never sets it synchronously.
  const [stripeReturn, setStripeReturn] = useState<StripeReturn | null>(readStripeReturn);
  const [confirmingPayment, setConfirmingPayment] = useState(false);

  /** The success card for a paid invoice: what was bought, the reference, a receipt and where to see the invoice. */
  function showInvoicePaid(inv: Invoice) {
    const amount = formatMoney(inv.amount_cents, inv.currency);
    const when = formatDateTime(inv.paid_at ?? new Date().toISOString());
    const reference = inv.paddle_transaction_id ?? inv.stripe_payment_intent_id ?? undefined;
    showPaymentResult({
      status: "success",
      title: t("payResult.successTitle"),
      message: inv.credits > 0 ? `${t("payResult.successMessage")} ${inv.credits} ${t("payResult.creditsAdded").toLowerCase()}.` : t("payResult.successMessage"),
      details: [
        { label: t("payResult.invoice"), value: `#${inv.id}` },
        { label: t("payResult.description"), value: inv.description },
        { label: t("payResult.amountPaid"), value: amount },
        ...(inv.credits > 0 ? [{ label: t("payResult.creditsAdded"), value: `+${inv.credits}` }] : []),
        { label: t("payResult.date"), value: when },
      ],
      reference,
      note: t("payResult.receiptEmailed"),
      receipt: {
        receiptNo: `INV-${inv.id}`,
        date: when,
        billedTo: (billing.data?.agency ?? sessionAgency)?.name ?? "",
        description: inv.description,
        amount,
        credits: inv.credits > 0 ? inv.credits : undefined,
        reference,
        status: "Paid",
      },
      actions: [
        {
          label: t("payResult.viewInvoices"),
          kind: "primary",
          onClick: () => setTimeout(() => document.getElementById("invoices")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80),
        },
      ],
    });
  }

  function showPaymentPending(invoiceId?: number) {
    showPaymentResult({
      status: "pending",
      title: t("payResult.pendingTitle"),
      message: t("payResult.pendingMessage"),
      reference: invoiceId ? `${t("payResult.invoice")} #${invoiceId}` : undefined,
      note: t("payResult.receiptEmailed"),
      actions: [{ label: t("payResult.viewInvoices"), kind: "primary", onClick: () => setTimeout(() => document.getElementById("invoices")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80) }],
    });
  }

  function showConfirming() {
    showPaymentResult({ status: "pending", dismissible: false, title: t("payResult.confirmingTitle"), message: t("payResult.confirmingMessage") });
  }


  useEffect(() => {
    if (!stripeReturn) return;
    stripQueryParams();

    let cancelled = false;
    (async () => {
      if (stripeReturn.status === "cancelled") {
        toast.info(t("billing.checkoutCancelled"));
        if (!cancelled) setStripeReturn(null);
        return;
      }

      setConfirmingPayment(true);
      // A short poll in case the webhook hasn't landed yet — sync-stripe
      // itself checks the real status with Stripe on every call, so this
      // converges the moment Stripe reports the payment as settled.
      for (let attempt = 0; attempt < 6 && !cancelled; attempt++) {
        const updated = await agencyApi.syncStripeInvoice(stripeReturn.invoiceId).catch(() => null);
        if (cancelled) return;
        if (updated && updated.status !== "pending") {
          if (updated.status === "paid") {
            showInvoicePaid(updated);
          }
          billing.reload();
          void refresh();
          break;
        }
        if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (!cancelled) {
        setConfirmingPayment(false);
        setStripeReturn(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // billing/refresh are stable identities from useApi/useDashboard; only
    // the return value itself should re-trigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripeReturn]);

  // Loads Paddle.js and registers the checkout-completed handler once the
  // client-side token is known — unlike Stripe's redirect-and-poll flow
  // above, Paddle's overlay reports completion via this in-page event, so
  // there's no URL to parse and no page reload to react to.
  useEffect(() => {
    if (!paymentGateway?.paddle_enabled || !paymentGateway.paddle_client_side_token) return;
    void initPaddle(paymentGateway.paddle_client_side_token, paymentGateway.paddle_environment);
  }, [paymentGateway?.paddle_enabled, paymentGateway?.paddle_client_side_token, paymentGateway?.paddle_environment]);

  useEffect(() => {
    return onPaddleCheckoutCompleted((invoiceId) => {
      setConfirmingPayment(true);
      showConfirming();
      agencyApi
        .syncPaddleInvoice(invoiceId)
        .then((updated) => {
          if (updated.status === "paid") showInvoicePaid(updated);
          else showPaymentPending(invoiceId);
          billing.reload();
          void refresh();
        })
        .catch(() => {
          // Paddle reported the payment; our confirmation call failed. The webhook settles it, so say that rather than "failed".
          showPaymentPending(invoiceId);
        })
        .finally(() => setConfirmingPayment(false));
    });
    // billing/refresh/t are stable identities; this only needs to register once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const agency = billing.data?.agency ?? sessionAgency;
  const plans = billing.data?.plans ?? [];
  const invoices = billing.data?.invoices ?? [];
  const transactions = billing.data?.transactions ?? [];
  const pending = invoices.filter((i) => i.status === "pending");
  const refundRequestsByInvoice = new Map((refundRequests.data?.requests ?? []).map((r) => [r.invoice_id, r]));

  const plansByType = (type: BillingType) => plans.filter((p) => p.billing_type === type);
  const defaultTab: BillingType =
    agency?.plan_billing_type && plansByType(agency.plan_billing_type).length > 0
      ? agency.plan_billing_type
      : (PLAN_TABS.find((t) => plansByType(t.value).length > 0)?.value ?? "monthly");
  const activeTab = tab ?? defaultTab;
  const tabPlans = plansByType(activeTab);
  const bestId = bestValueId(tabPlans);

  function openCheckout(plan: Plan) {
    checkout.setError(null);
    setChoosing(plan);
  }

  async function confirmCheckout() {
    if (!choosing) return;
    const plan = choosing;
    const alreadyPending = new Set(pending.map((i) => i.id));
    const invoice = await checkout.run(plan.id);
    if (!invoice) return;
    if (invoice.checkout_url) {
      // Hand off to Stripe's hosted payment page — the invoice already
      // exists (pending) and carries the session id, so returning here
      // (success or cancelled) or re-opening this same plan before paying
      // both pick up the same in-progress checkout rather than starting over.
      window.location.assign(invoice.checkout_url);
      return;
    }
    if (invoice.paddle_transaction_id) {
      // Opens Paddle's inline overlay on top of this same page — no
      // redirect. The onPaddleCheckoutCompleted handler above (registered
      // once on mount) takes it from here once the buyer finishes paying.
      setChoosing(null);
      openPaddleCheckout(invoice.paddle_transaction_id);
      return;
    }
    setChoosing(null);
    if (invoice.status === "paid") {
      // Reopening a plan whose prior Paddle transaction was already paid
      // (see the backend's AlreadyPaidError handling) — settled server-side
      // just now, nothing left for this buyer to do.
      showInvoicePaid(invoice);
      billing.reload();
      void refresh();
      return;
    }
    if (alreadyPending.has(invoice.id)) {
      toast.info(`${t("billing.invoiceAlreadyPending1")} #${invoice.id} ${t("billing.invoiceAlreadyPending2")} ${plan.name} ${t("billing.invoiceAlreadyPending3")}`);
    } else {
      toast.success(`${t("billing.invoiceCreated")} — #${invoice.id} ${t("billing.awaitingPayment")}`);
    }
    billing.reload();
    void refresh();
  }

  async function resumeCheckout(invoice: Invoice) {
    payInvoice.setError(null);
    setPayingInvoiceId(invoice.id);
    try {
      const updated = await payInvoice.run(invoice.id);
      if (updated?.checkout_url) window.location.assign(updated.checkout_url);
      else if (updated?.paddle_transaction_id) openPaddleCheckout(updated.paddle_transaction_id);
      else if (updated?.status === "paid") {
        showInvoicePaid(updated);
        billing.reload();
        void refresh();
      } else toast.error(t("billing.checkoutStartFailed"));
    } finally {
      setPayingInvoiceId(null);
    }
  }

  function openCancel(invoice: Invoice) {
    cancel.setError(null);
    setCancelling(invoice);
  }

  async function confirmCancel() {
    if (!cancelling) return;
    const target = cancelling;
    const res = await cancel.run(target.id);
    if (!res) return;
    setCancelling(null);
    toast.success(`${t("billing.invoice")} #${target.id} ${t("billing.cancelled")}`);
    billing.reload();
  }

  const header = (
    <PageHeader
      title={t("billing.title")}
      description={t("billing.description")}
      actions={
        isAgencyAdmin ? (
          <Button
            icon={Coins}
            onClick={() => {
              setTab("credits");
              scrollToPlans();
            }}
          >
            {t("billing.buyCredits")}
          </Button>
        ) : undefined
      }
    />
  );

  if (billing.error && !billing.data) {
    return (
      <>
        {header}
        <ErrorNotice message={billing.error} onRetry={billing.reload} />
      </>
    );
  }

  if (!billing.data || !agency) {
    return (
      <>
        {header}
        <div className="space-y-6" aria-busy="true" aria-label="Loading billing">
          <CreditsHeroSkeleton />
          <Card>
            <Skeleton className="mb-4 h-5 w-40" />
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <Skeleton className="h-72" />
              <Skeleton className="h-72" />
              <Skeleton className="h-72" />
            </div>
          </Card>
        </div>
      </>
    );
  }

  return (
    <>
      {header}

      {!isAgencyAdmin && (
        <ViewOnlyNotice>{t("billing.viewOnlyNotice")}</ViewOnlyNotice>
      )}

      {confirmingPayment && (
        <div className="mb-6">
          <Notice tone="brand" icon={Loader2} title={t("billing.confirmingPayment")}>
            {t("billing.confirmingPaymentBody")}
          </Notice>
        </div>
      )}

      {billing.error && (
        <div className="mb-4">
          <ErrorNotice message={billing.error} onRetry={billing.reload} />
        </div>
      )}

      {pending.length > 0 && !confirmingPayment && (
        <div className="mb-6 space-y-3">
          {pending.map((inv) => (
            <Notice
              key={inv.id}
              tone="warning"
              icon={Clock}
              title={`${t("billing.invoice")} #${inv.id} — ${inv.description} (${formatMoney(inv.amount_cents, inv.currency)}) ${t("billing.awaitingPayment")}`}
              action={
                isAgencyAdmin ? (
                  <div className="flex gap-2">
                    {canPayOnline && (
                      <Button
                        size="sm"
                        loading={payingInvoiceId === inv.id}
                        disabled={payingInvoiceId !== null && payingInvoiceId !== inv.id}
                        onClick={() => void resumeCheckout(inv)}
                      >
                        {t("billing.payNow")}
                      </Button>
                    )}
                    {inv.source === "agency" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={XCircle}
                        disabled={payingInvoiceId === inv.id}
                        onClick={() => openCancel(inv)}
                      >
                        {t("common.cancel")}
                      </Button>
                    )}
                  </div>
                ) : undefined
              }
            >
              {canPayOnline ? t("billing.pickUpWhereLeftOff") : t("billing.teamWillConfirm")}
            </Notice>
          ))}
        </div>
      )}

      <CreditsHero
        agency={agency}
        usedLast30={usage.data?.current.credits_used}
        usageLoading={usage.loading && !usage.data}
        usageError={usage.data ? null : usage.error}
        pricing={pricing.data}
        pricingError={pricing.error}
        onRetryPricing={pricing.reload}
      />

      <section className="mt-10" aria-labelledby="plans-heading">
        <SectionHeading
          id="plans"
          title={<span id="plans-heading">{t("billing.plansHeading")}</span>}
          description={t("billing.plansDescription")}
          action={
            <Tabs
              value={activeTab}
              onChange={setTab}
              options={PLAN_TABS.map((pt) => ({ value: pt.value, label: pt.label, count: plansByType(pt.value).length }))}
            />
          }
        />

        {tabPlans.length === 0 ? (
          <Card>
            <EmptyState
              icon={Coins}
              title={PLAN_TABS.find((tab) => tab.value === activeTab)?.empty}
              description={t("billing.emptyPlansDescription")}
              action={
                <Button variant="secondary" onClick={() => setTab(activeTab === "credits" ? "monthly" : "credits")}>
                  {activeTab === "credits" ? t("billing.seeMonthlyPlans") : t("billing.seeCreditPacks")}
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {tabPlans.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                isCurrent={agency.plan_id === plan.id}
                bestValue={bestId === plan.id}
                pendingInvoice={pending.find((i) => i.plan_id === plan.id)}
                canManage={isAgencyAdmin}
                onChoose={() => openCheckout(plan)}
              />
            ))}
          </div>
        )}

        <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-muted">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
          <span>{canPayOnline ? t("billing.stripeNote") : t("billing.manualNote")}</span>
        </p>
      </section>

      <section id="invoices" className="mt-10 scroll-mt-24 space-y-6">
        <InvoicesTable
          invoices={invoices}
          canManage={isAgencyAdmin}
          canPayOnline={canPayOnline}
          payBusyId={payingInvoiceId}
          refundRequestsByInvoice={refundRequestsByInvoice}
          refundEligible={agency.refund_eligible}
          onPayNow={(inv) => void resumeCheckout(inv)}
          onCancel={openCancel}
          onRequestRefund={setRefunding}
          onBrowsePlans={scrollToPlans}
        />
        <CreditHistoryTable transactions={transactions} />
      </section>

      <RefundRequestModal
        key={refunding?.id}
        invoice={refunding}
        onClose={() => setRefunding(null)}
        onSubmitted={() => {
          setRefunding(null);
          toast.success("Refund request submitted — our team will review it shortly.");
          refundRequests.reload();
        }}
      />

      <CheckoutModal
        plan={choosing}
        agency={agency}
        existingInvoice={choosing ? pending.find((i) => i.plan_id === choosing.id) : undefined}
        canPayOnline={canPayOnline}
        busy={checkout.busy}
        error={checkout.error}
        onClose={() => setChoosing(null)}
        onConfirm={confirmCheckout}
      />

      <ConfirmModal
        open={cancelling !== null}
        onClose={() => setCancelling(null)}
        title={cancelling ? `${t("billing.cancelInvoiceQ")} #${cancelling.id}?` : ""}
        description={cancelling ? `${cancelling.description} · ${formatMoney(cancelling.amount_cents, cancelling.currency)}` : undefined}
        confirmLabel={t("billing.cancelInvoice")}
        cancelLabel={t("billing.keepInvoice")}
        confirmVariant="danger"
        confirmIcon={XCircle}
        busy={cancel.busy}
        error={cancel.error}
        onConfirm={confirmCancel}
      >
        <p>{t("billing.cancelInvoiceBody1")}</p>
        <p className="text-muted">{t("billing.cancelInvoiceBody2")}</p>
      </ConfirmModal>
    </>
  );
}
