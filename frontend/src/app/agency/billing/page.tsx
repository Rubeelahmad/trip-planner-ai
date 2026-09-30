"use client";

import { useEffect, useState } from "react";
import { Clock, Coins, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { Button, Card, EmptyState, ErrorNotice, Notice, PageHeader, Skeleton, Tabs } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useApi, useMutation } from "@/lib/useApi";
import { agencyApi, publicApi, type BillingType, type Invoice, type Plan } from "@/lib/b2bApi";
import { formatMoney } from "@/lib/format";
import { ConfirmModal, SectionHeading, ViewOnlyNotice } from "@/components/agency/manage/shared";
import { CreditsHero, CreditsHeroSkeleton, PlanCard } from "@/components/agency/manage/billing/BillingParts";
import { CheckoutModal, CreditHistoryTable, InvoicesTable } from "@/components/agency/manage/billing/BillingTables";

const PLAN_TABS: { value: BillingType; label: string; empty: string }[] = [
  { value: "monthly", label: "Monthly", empty: "No monthly plans are available right now." },
  { value: "annual", label: "Annual", empty: "No annual plans are available right now." },
  { value: "credits", label: "Credit packs", empty: "No credit packs are available right now." },
];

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
  const { agency: sessionAgency, isAgencyAdmin, refresh } = useDashboard();
  const billing = useApi(() => agencyApi.billing(), []);
  const pricing = useApi(() => publicApi.plans(), []);
  const usage = useApi(() => agencyApi.overview(30), []);

  const [tab, setTab] = useState<BillingType | null>(null);
  const [choosing, setChoosing] = useState<Plan | null>(null);
  const [cancelling, setCancelling] = useState<Invoice | null>(null);
  const checkout = useMutation(agencyApi.checkout);
  const payInvoice = useMutation(agencyApi.payInvoice);
  const cancel = useMutation(agencyApi.cancelInvoice);
  const stripeEnabled = pricing.data?.stripe_enabled ?? false;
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

  useEffect(() => {
    if (!stripeReturn) return;
    stripQueryParams();

    let cancelled = false;
    (async () => {
      if (stripeReturn.status === "cancelled") {
        toast.info("Checkout was cancelled — you can try again anytime.");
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
            toast.success("Payment confirmed — your credits have been added.");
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

  const agency = billing.data?.agency ?? sessionAgency;
  const plans = billing.data?.plans ?? [];
  const invoices = billing.data?.invoices ?? [];
  const transactions = billing.data?.transactions ?? [];
  const pending = invoices.filter((i) => i.status === "pending");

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
    setChoosing(null);
    if (alreadyPending.has(invoice.id)) {
      toast.info(`Invoice #${invoice.id} for ${plan.name} is already awaiting payment — no duplicate was created.`);
    } else {
      toast.success(`Invoice created — #${invoice.id} is awaiting payment`);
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
      else toast.error("Couldn't start checkout — please try again.");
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
    toast.success(`Invoice #${target.id} cancelled`);
    billing.reload();
  }

  const header = (
    <PageHeader
      title="Billing & credits"
      description="Your credit balance, plan and invoices. Credits are used when travellers run AI trip searches and download their plans."
      actions={
        isAgencyAdmin ? (
          <Button
            icon={Coins}
            onClick={() => {
              setTab("credits");
              scrollToPlans();
            }}
          >
            Buy credits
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
        <ViewOnlyNotice>Only your agency admin can buy plans or credit packs, or cancel invoices.</ViewOnlyNotice>
      )}

      {confirmingPayment && (
        <div className="mb-6">
          <Notice tone="brand" icon={Loader2} title="Confirming your payment…">
            This only takes a moment.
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
              title={`Invoice #${inv.id} — ${inv.description} (${formatMoney(inv.amount_cents, inv.currency)}) is awaiting payment.`}
              action={
                isAgencyAdmin ? (
                  <div className="flex gap-2">
                    {stripeEnabled && (
                      <Button
                        size="sm"
                        loading={payingInvoiceId === inv.id}
                        disabled={payingInvoiceId !== null && payingInvoiceId !== inv.id}
                        onClick={() => void resumeCheckout(inv)}
                      >
                        Pay now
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
                        Cancel
                      </Button>
                    )}
                  </div>
                ) : undefined
              }
            >
              {stripeEnabled
                ? "Pick up where you left off — paying takes you back to the same secure Stripe checkout."
                : "Our team will confirm your payment and your credits are added the moment it's confirmed."}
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
          title={<span id="plans-heading">Plans &amp; credit packs</span>}
          description="Subscriptions add credits every billing period. Credit packs are one-time top-ups you can buy whenever you need more."
          action={
            <Tabs
              value={activeTab}
              onChange={setTab}
              options={PLAN_TABS.map((t) => ({ value: t.value, label: t.label, count: plansByType(t.value).length }))}
            />
          }
        />

        {tabPlans.length === 0 ? (
          <Card>
            <EmptyState
              icon={Coins}
              title={PLAN_TABS.find((t) => t.value === activeTab)?.empty}
              description="Have a look at the other options, or contact the Plan To Travel team for a custom plan."
              action={
                <Button variant="secondary" onClick={() => setTab(activeTab === "credits" ? "monthly" : "credits")}>
                  {activeTab === "credits" ? "See monthly plans" : "See credit packs"}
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
          <span>
            {stripeEnabled
              ? "Pay securely by card via Stripe — your credits are added automatically the moment the payment goes through. Nothing is charged until you complete checkout."
              : "Payments are currently confirmed manually by the Plan To Travel team — choosing a plan creates an invoice, and your credits are added instantly once payment is confirmed. Nothing is charged automatically."}
          </span>
        </p>
      </section>

      <section className="mt-10 space-y-6">
        <InvoicesTable
          invoices={invoices}
          canManage={isAgencyAdmin}
          stripeEnabled={stripeEnabled}
          payBusyId={payingInvoiceId}
          onPayNow={(inv) => void resumeCheckout(inv)}
          onCancel={openCancel}
          onBrowsePlans={scrollToPlans}
        />
        <CreditHistoryTable transactions={transactions} />
      </section>

      <CheckoutModal
        plan={choosing}
        agency={agency}
        existingInvoice={choosing ? pending.find((i) => i.plan_id === choosing.id) : undefined}
        stripeEnabled={stripeEnabled}
        busy={checkout.busy}
        error={checkout.error}
        onClose={() => setChoosing(null)}
        onConfirm={confirmCheckout}
      />

      <ConfirmModal
        open={cancelling !== null}
        onClose={() => setCancelling(null)}
        title={cancelling ? `Cancel invoice #${cancelling.id}?` : ""}
        description={cancelling ? `${cancelling.description} · ${formatMoney(cancelling.amount_cents, cancelling.currency)}` : undefined}
        confirmLabel="Cancel invoice"
        cancelLabel="Keep invoice"
        confirmVariant="danger"
        confirmIcon={XCircle}
        busy={cancel.busy}
        error={cancel.error}
        onConfirm={confirmCancel}
      >
        <p>
          No credits will be added for this invoice once it&apos;s cancelled, and it can&apos;t be reopened. You can
          check out the same plan again at any time.
        </p>
        <p className="text-muted">
          Already paid it? Don&apos;t cancel — contact the Plan To Travel team so they can confirm your payment.
        </p>
      </ConfirmModal>
    </>
  );
}
