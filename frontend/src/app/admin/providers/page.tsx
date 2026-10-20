"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, CreditCard, Plug } from "lucide-react";
import { Button, Card, CardHeader, ErrorNotice, Field, Input, PageHeader, Select, Skeleton, Toggle } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, type AdminPaymentGatewayStatus, type ProviderStatus } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";

const GATEWAY_LABELS: Record<"stripe" | "paddle", string> = { stripe: "Stripe", paddle: "Paddle" };

/** Which of Stripe/Paddle new agency checkouts actually use — see
 * app/platform/routers/agency.py's _with_checkout_url, the one place this
 * branches. Switching here takes effect within seconds (no restart) and is
 * recorded in the audit log. Both can be configured (API keys set) at
 * once; the dropdown just says which one is live right now — e.g. Paddle
 * primary today (no business registration needed to accept real payments)
 * with Stripe configured but dormant, ready to switch to once that
 * registration happens. */
function PaymentGatewaySection({ status, onSaved }: { status: AdminPaymentGatewayStatus; onSaved: (updated: AdminPaymentGatewayStatus) => void }) {
  const [primary, setPrimary] = useState<"stripe" | "paddle">(status.primary);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = primary !== status.primary;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const updated = await adminApi.setPaymentGateway(primary);
      onSaved(updated);
      toast.success(`${GATEWAY_LABELS[updated.primary]} is now the primary payment gateway.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader
        icon={CreditCard}
        title="Payment gateway"
        description="Which processor new agency plan/credit-pack checkouts actually use. The other stays configured but dormant until you switch back."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Primary gateway" htmlFor="primary-gateway">
          <Select id="primary-gateway" value={primary} onChange={(e) => setPrimary(e.target.value as "stripe" | "paddle")}>
            <option value="paddle">Paddle</option>
            {/* <option value="stripe">Stripe</option> */}
          </Select>
        </Field>
        <div className="flex items-end gap-4 pb-2.5 text-xs">
          <span className={`flex items-center gap-1.5 ${status.paddle_enabled ? "text-success" : "text-muted"}`}>
            {status.paddle_enabled ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
            Paddle {status.paddle_enabled ? "configured" : "not configured"}
          </span>
          <span className={`flex items-center gap-1.5 ${status.stripe_enabled ? "text-success" : "text-muted"}`}>
            {status.stripe_enabled ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
            Stripe {status.stripe_enabled ? "configured" : "disabled — Paddle is the only gateway"}
          </span>
        </div>
      </div>

      {primary === "paddle" && !status.paddle_enabled && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          Paddle isn&apos;t configured yet (PADDLE_API_KEY/PADDLE_CLIENT_SIDE_TOKEN) — checkouts will fall back to manual
          invoice confirmation until it is.
        </p>
      )}
      {primary === "stripe" && !status.stripe_enabled && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          Stripe isn&apos;t configured yet (STRIPE_SECRET_KEY) — checkouts will fall back to manual invoice confirmation
          until it is.
        </p>
      )}

      {error && (
        <div className="mt-3">
          <ErrorNotice message={error} />
        </div>
      )}

      <div className="mt-4 flex justify-end border-t border-border pt-3">
        <Button size="sm" onClick={save} loading={busy} disabled={!dirty}>
          Save
        </Button>
      </div>
    </Card>
  );
}

/** A row per external provider (currently just Duffel Stays, the one
 * that's actually 403ing for this account) — flipping it off makes every
 * agency's hotel search show a clear "temporarily unavailable" message
 * instead of each one quietly degrading to mock data (see
 * app/tools/hotels.py's kill-switch check). */
function ProviderRow({ provider, onSaved }: { provider: ProviderStatus; onSaved: (updated: ProviderStatus) => void }) {
  const [enabled, setEnabled] = useState(provider.enabled);
  const [message, setMessage] = useState(provider.message ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = enabled !== provider.enabled || message !== (provider.message ?? "");

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const updated = await adminApi.updateProvider(provider.provider, { enabled, message: message.trim() || null });
      onSaved(updated);
      toast.success(`${provider.label} ${updated.enabled ? "re-enabled" : "disabled"}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            className={
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl " +
              (provider.enabled ? "bg-success/12 text-success" : "bg-danger/12 text-danger")
            }
          >
            {provider.enabled ? <CheckCircle2 className="h-4.5 w-4.5" /> : <AlertTriangle className="h-4.5 w-4.5" />}
          </span>
          <div>
            <p className="text-sm font-semibold">{provider.label}</p>
            <p className="mt-0.5 text-xs text-muted">
              {provider.enabled ? "Live — travelers see real results." : "Disabled — travelers see your message below instead."}
            </p>
          </div>
        </div>
        <Toggle checked={enabled} onChange={setEnabled} disabled={busy} />
      </div>

      {!enabled && (
        <div className="mt-4">
          <Field
            label="Message shown to travelers"
            htmlFor={`${provider.provider}-message`}
            hint="Optional — defaults to a generic 'temporarily unavailable' message if left blank."
          >
            <Input
              id={`${provider.provider}-message`}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={300}
              placeholder="Hotel search is paused for maintenance."
            />
          </Field>
        </div>
      )}

      {error && (
        <div className="mt-3">
          <ErrorNotice message={error} />
        </div>
      )}

      <div className="mt-4 flex items-center justify-between border-t border-border pt-3">
        <p className="text-[11px] text-muted">
          {provider.updated_at ? `Last changed ${new Date(provider.updated_at).toLocaleString()}` : "Never changed — default on."}
        </p>
        <Button size="sm" onClick={save} loading={busy} disabled={!dirty}>
          Save
        </Button>
      </div>
    </Card>
  );
}

function ProvidersSkeleton() {
  return (
    <div className="space-y-4">
      {Array.from({ length: 2 }, (_, i) => (
        <Card key={i}>
          <Skeleton className="h-5 w-48" />
          <Skeleton className="mt-2 h-3 w-64" />
        </Card>
      ))}
    </div>
  );
}

export default function AdminProvidersPage() {
  const providers = useApi(() => adminApi.providers(), []);
  const paymentGateway = useApi(() => adminApi.paymentGateway(), []);
  const rows = providers.data?.providers ?? [];

  function handleSaved(updated: ProviderStatus) {
    if (!providers.data) return;
    providers.setData({
      providers: providers.data.providers.map((p) => (p.provider === updated.provider ? updated : p)),
    });
  }

  return (
    <div>
      <PageHeader
        title="Provider status"
        description="Platform-wide kill switches and payment gateway selection — operational controls that affect every agency at once."
      />

      <div className="mb-8">
        {paymentGateway.error ? (
          <ErrorNotice message={paymentGateway.error} onRetry={paymentGateway.reload} />
        ) : !paymentGateway.data ? (
          <Card>
            <Skeleton className="h-5 w-48" />
            <Skeleton className="mt-2 h-3 w-64" />
          </Card>
        ) : (
          <PaymentGatewaySection status={paymentGateway.data} onSaved={paymentGateway.setData} />
        )}
      </div>

      {providers.error && (
        <div className="mb-4">
          <ErrorNotice message={providers.error} onRetry={providers.reload} />
        </div>
      )}

      {!providers.data ? (
        <ProvidersSkeleton />
      ) : rows.length === 0 ? (
        <Card>
          <p className="flex items-center gap-2 text-sm text-muted">
            <Plug className="h-4 w-4" /> No providers configured yet.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {rows.map((p) => (
            <ProviderRow key={p.provider} provider={p} onSaved={handleSaved} />
          ))}
        </div>
      )}
    </div>
  );
}
