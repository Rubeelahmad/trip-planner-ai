"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowLeft, BedDouble, CalendarDays, CircleCheck, Clock, LifeBuoy, Loader2, LogOut, Mail, Plane, ShieldCheck, TicketX, Users } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { useDocumentTitle } from "@/components/portal/marketing/hooks";
import { emailError, normalizeEmail } from "@/components/portal/marketing/validation";
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Input, Modal, Notice, Skeleton, Tabs, Textarea, type BadgeTone } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import {
  getPass,
  manageApi,
  setPass,
  type BookingDetail,
  type BookingFilter,
  type BookingStatus,
  type BookingSummary,
  type CancellationQuote,
  type CancellationResult,
} from "@/lib/manageBookingApi";
import { formatDate, formatMoney } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const FILTERS: BookingFilter[] = ["all", "upcoming", "completed", "cancelled", "refund_processing", "refund_completed"];
const STATUS_TONE: Record<BookingStatus, BadgeTone> = { upcoming: "info", completed: "success", cancelled: "neutral", refund_processing: "warning", awaiting_payment: "warning" };

function message(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export default function ManageBookingClient() {
  const { t } = useLanguage();
  useDocumentTitle(t("manageBooking.documentTitle"));
  const [signedIn, setSignedIn] = useState<boolean>(() => Boolean(getPass()));
  const [openRef, setOpenRef] = useState<string | null>(null);

  const signOut = useCallback(() => {
    setPass(null);
    setSignedIn(false);
    setOpenRef(null);
  }, []);

  return (
    <PortalShell>
      <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-8 text-center">
          <h1 className="font-display text-3xl sm:text-4xl">{t("manageBooking.heroTitle")}</h1>
          <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-muted sm:text-base">{t("manageBooking.heroBody")}</p>
        </header>
        {!signedIn ? (
          <Lookup onVerified={() => setSignedIn(true)} />
        ) : openRef ? (
          <Detail reference={openRef} onBack={() => setOpenRef(null)} onExpired={signOut} />
        ) : (
          <Dashboard onOpen={setOpenRef} onSignOut={signOut} />
        )}
      </div>
    </PortalShell>
  );
}

// ---------------------------------------------------------------- reference + e-mail, then the one-time code

function Lookup({ onVerified }: { onVerified: () => void }) {
  const { t } = useLanguage();
  const [reference, setReference] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    if (reference.trim().length < 3) return setError(t("manageBooking.errReference"));
    if (emailError(t, email)) return setError(t("manageBooking.errEmail"));
    setBusy(true);
    setError(null);
    try {
      await manageApi.requestCode(reference.trim(), normalizeEmail(email));
      setSent(true);
      setCode("");
    } catch (err) {
      setError(message(err, t("manageBooking.errGeneric")));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(code.trim())) return setError(t("manageBooking.errCode"));
    setBusy(true);
    setError(null);
    try {
      const res = await manageApi.verify(reference.trim(), normalizeEmail(email), code.trim());
      setPass(res.token);
      onVerified();
    } catch (err) {
      setError(message(err, t("manageBooking.badCode")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mx-auto max-w-lg p-6 sm:p-8">
      <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        {sent ? <Mail className="h-5 w-5" aria-hidden /> : <TicketX className="h-5 w-5" aria-hidden />}
      </span>
      <h2 className="text-xl font-bold">{sent ? t("manageBooking.codeTitle") : t("manageBooking.lookupTitle")}</h2>
      {error && <div className="mt-4" role="alert"><ErrorNotice message={error} /></div>}
      {!sent ? (
        <form onSubmit={sendCode} noValidate className="mt-5 space-y-4">
          <Field label={t("manageBooking.referenceLabel")} htmlFor="mb-ref">
            <Input id="mb-ref" value={reference} onChange={(e) => setReference(e.target.value.toUpperCase())} placeholder="PTT-XXXXXXXX" autoComplete="off" autoCapitalize="characters" maxLength={200} />
          </Field>
          <Field label={t("manageBooking.emailLabel")} htmlFor="mb-email">
            <Input id="mb-email" type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Button type="submit" size="lg" loading={busy} className="w-full">{busy ? t("manageBooking.sending") : t("manageBooking.sendCode")}</Button>
          <p className="flex items-start gap-2 text-xs leading-relaxed text-muted">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            {t("manageBooking.secureNote")}
          </p>
        </form>
      ) : (
        <form onSubmit={verify} noValidate className="mt-5 space-y-4">
          <p className="text-sm leading-relaxed text-muted" role="status">{t("manageBooking.codeSent")}</p>
          <Field label={t("manageBooking.codeLabel")} htmlFor="mb-code">
            <Input id="mb-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="text-center text-xl tracking-[0.4em]" autoFocus />
          </Field>
          <Button type="submit" size="lg" loading={busy} className="w-full">{busy ? t("manageBooking.verifying") : t("manageBooking.verify")}</Button>
          <button type="button" onClick={() => void sendCode()} disabled={busy} className="w-full text-center text-sm font-semibold text-brand hover:underline disabled:opacity-60">
            {t("manageBooking.resend")}
          </button>
        </form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- the customer's bookings

function when(b: BookingSummary): string {
  if (b.product === "hotel") return [b.check_in && formatDate(b.check_in), b.check_out && formatDate(b.check_out)].filter(Boolean).join(" → ");
  return [b.departure_date && formatDate(b.departure_date), b.return_date && formatDate(b.return_date)].filter(Boolean).join(" → ");
}

function Dashboard({ onOpen, onSignOut }: { onOpen: (ref: string) => void; onSignOut: () => void }) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState<BookingFilter>("all");
  const [items, setItems] = useState<BookingSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    manageApi
      .bookings(filter)
      .then((res) => {
        if (alive) {
          setItems(res.items);
          setError(null);
        }
      })
      .catch((e) => {
        if (!alive) return;
        if (e && typeof e === "object" && "status" in e && (e as { status: number }).status === 401) onSignOut();
        else setError(message(e, t("manageBooking.errGeneric")));
      });
    return () => {
      alive = false;
    };
  }, [filter, onSignOut, t]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">{t("manageBooking.yourBookings")}</h2>
        <Button variant="ghost" size="sm" icon={LogOut} onClick={onSignOut}>{t("manageBooking.signOut")}</Button>
      </div>
      <div className="overflow-x-auto">
        <Tabs<BookingFilter> value={filter} onChange={(v) => { setItems(null); setFilter(v); }} options={FILTERS.map((f) => ({ value: f, label: t(`manageBooking.filter_${f}`) }))} />
      </div>
      {error && <ErrorNotice message={error} />}
      {items === null && !error ? (
        <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
      ) : items && items.length === 0 ? (
        <Card><EmptyState icon={TicketX} title={t("manageBooking.emptyTitle")} description={t("manageBooking.emptyBody")} /></Card>
      ) : (
        <ul className="space-y-3">
          {items?.map((b) => (
            <li key={b.reference}>
              <button type="button" onClick={() => onOpen(b.reference)} className="flex w-full items-start gap-4 rounded-2xl border border-border bg-surface p-4 text-start shadow-sm transition hover:border-brand/50">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                  {b.product === "hotel" ? <BedDouble className="h-5 w-5" aria-hidden /> : <Plane className="h-5 w-5" aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-semibold">{b.title}</span>
                    <Badge tone={STATUS_TONE[b.status]}>{t(`manageBooking.status_${b.status}`)}</Badge>
                  </span>
                  <span className="mt-1 block text-xs text-muted">{b.reference} · {when(b)}</span>
                  <span className="mt-1 block text-xs text-muted">{b.brand.name}</span>
                </span>
                <span className="shrink-0 text-end text-sm font-semibold tabular-nums">{formatMoney(b.total_minor, b.currency)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- one booking

function Row({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-4 py-1.5 text-sm ${strong ? "border-t border-border pt-3 font-bold" : ""} ${muted ? "text-muted" : ""}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function Detail({ reference, onBack, onExpired }: { reference: string; onBack: () => void; onExpired: () => void }) {
  const { t } = useLanguage();
  const [data, setData] = useState<BookingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<"instant" | "request" | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const load = useCallback(() => {
    manageApi
      .booking(reference)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if (e && typeof e === "object" && "status" in e && (e as { status: number }).status === 401) onExpired();
        else setError(message(e, t("manageBooking.errGeneric")));
      });
  }, [reference, onExpired, t]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="space-y-4"><Button variant="ghost" icon={ArrowLeft} onClick={onBack}>{t("manageBooking.back")}</Button><ErrorNotice message={error} onRetry={load} /></div>;
  if (!data) return <Skeleton className="h-96 w-full" />;
  const b = data.breakdown;
  const action = data.actions[0];

  return (
    <div className="space-y-4">
      <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>{t("manageBooking.back")}</Button>
      {result && <Notice tone="success" icon={CircleCheck} title={t("manageBooking.doneTitle")}>{result}</Notice>}

      <Card className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{data.product === "hotel" ? t("manageBooking.hotel") : t("manageBooking.flight")} · {data.reference}</p>
            <h2 className="mt-1 text-xl font-bold">{data.title}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4" aria-hidden />{when(data) || "—"}</span>
              {data.travellers ? <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4" aria-hidden />{data.travellers}</span> : null}
              <span className="inline-flex items-center gap-1.5"><Clock className="h-4 w-4" aria-hidden />{t("manageBooking.bookedOn")} {formatDate(data.booked_at)}</span>
            </p>
          </div>
          <Badge tone={STATUS_TONE[data.status]}>{t(`manageBooking.status_${data.status}`)}</Badge>
        </div>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-muted">{t("manageBooking.payment")}</dt><dd className="font-semibold capitalize">{data.payment_status.replace(/_/g, " ")}</dd></div>
          <div><dt className="text-xs text-muted">{t("manageBooking.supplier")}</dt><dd className="font-semibold capitalize">{data.supplier_status.replace(/_/g, " ")}</dd></div>
          <div><dt className="text-xs text-muted">{t("manageBooking.refund")}</dt><dd className="font-semibold capitalize">{data.refund_status.replace(/_/g, " ")}</dd></div>
        </dl>
      </Card>

      <Card className="p-5 sm:p-6">
        <h3 className="text-sm font-bold">{t("manageBooking.priceTitle")}</h3>
        <div className="mt-2 divide-y divide-border/60">
          <Row label={t("manageBooking.rowSupplier")} value={formatMoney(b.supplier_minor, data.currency)} />
          {b.agency_markup_minor > 0 && <Row label={t("manageBooking.rowMarkup")} value={formatMoney(b.agency_markup_minor, data.currency)} />}
          {b.platform_fee_minor > 0 && <Row label={t("manageBooking.rowFee")} value={formatMoney(b.platform_fee_minor, data.currency)} />}
          {b.tax_minor > 0 && <Row label={t("manageBooking.rowTax")} value={formatMoney(b.tax_minor, data.currency)} />}
          {b.payment_fee_minor > 0 && <Row label={t("manageBooking.rowPaymentFee")} value={formatMoney(b.payment_fee_minor, data.currency)} />}
        </div>
        <Row label={t("manageBooking.rowTotal")} value={formatMoney(b.total_minor, data.currency)} strong />
        {data.refunded_minor > 0 && <Row label={t("manageBooking.rowRefunded")} value={formatMoney(data.refunded_minor, data.currency)} muted />}
      </Card>

      {data.refunds.length > 0 && (
        <Card className="p-5 sm:p-6">
          <h3 className="text-sm font-bold">{t("manageBooking.refundsTitle")}</h3>
          <ul className="mt-2 space-y-2 text-sm">
            {data.refunds.map((r, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-foreground/4 px-3 py-2">
                <span><Badge tone={r.status === "succeeded" ? "success" : r.status === "failed" || r.status === "rejected" ? "danger" : "warning"}>{r.status.replace(/_/g, " ")}</Badge><span className="ms-2 text-xs text-muted">{formatDate(r.created_at)}</span></span>
                <span className="font-semibold tabular-nums">{formatMoney(r.approved_minor ?? r.requested_minor, data.currency)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="p-5 sm:p-6">
        <h3 className="text-sm font-bold">{t("manageBooking.actionsTitle")}</h3>
        {action ? (
          <div className="mt-3">
            <Button variant="secondary" icon={TicketX} onClick={() => setCancelling(action.mode)}>{action.mode === "instant" ? t("manageBooking.cancelFlight") : t("manageBooking.requestCancel")}</Button>
            {action.reason && <p className="mt-2 text-xs text-muted">{t(action.reason.startsWith("Hotel") ? "manageBooking.reasonHotel" : "manageBooking.reasonManual")}</p>}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">{t("manageBooking.noActions")}</p>
        )}
        {(data.support.email || data.support.phone) && (
          <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-4 text-xs text-muted">
            <LifeBuoy className="h-4 w-4 text-brand" aria-hidden />
            {t("manageBooking.needHelp")}
            {data.support.email && <a href={`mailto:${data.support.email}`} className="font-semibold text-brand hover:underline">{data.support.email}</a>}
            {data.support.phone && <a href={`tel:${data.support.phone.replace(/\s/g, "")}`} dir="ltr" className="font-semibold text-brand hover:underline">{data.support.phone}</a>}
          </p>
        )}
      </Card>

      {cancelling === "instant" && <CancelFlight booking={data} onClose={() => setCancelling(null)} onDone={(text) => { setCancelling(null); setResult(text); load(); }} />}
      {cancelling === "request" && <RequestCancel booking={data} onClose={() => setCancelling(null)} onDone={(text) => { setCancelling(null); setResult(text); load(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- cancelling

function useCountdown(iso: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!iso) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [iso]);
  return iso ? Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000)) : 0;
}

function CancelFlight({ booking, onClose, onDone }: { booking: BookingDetail; onClose: () => void; onDone: (text: string) => void }) {
  const { t } = useLanguage();
  const [quote, setQuote] = useState<CancellationQuote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const left = useCountdown(quote?.expires_at ?? null);

  useEffect(() => {
    let alive = true;
    manageApi.quote(booking.reference).then((q) => alive && setQuote(q)).catch((e) => alive && setError(message(e, t("manageBooking.errGeneric"))));
    return () => {
      alive = false;
    };
  }, [booking.reference, t]);

  const bd = quote?.breakdown;
  const expired = Boolean(quote) && left <= 0;
  const money = (minor: number) => formatMoney(minor, booking.currency);

  async function confirm() {
    if (!quote || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res: CancellationResult = await manageApi.confirm(booking.reference, quote.quote_token);
      toast.success(res.message);
      onDone(res.message);
    } catch (e) {
      setError(message(e, t("manageBooking.errGeneric")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t("manageBooking.cancelTitle")} size="lg"
      footer={<><Button variant="secondary" onClick={onClose} disabled={busy}>{t("manageBooking.keep")}</Button>
        <Button onClick={() => void confirm()} loading={busy} disabled={!quote || !agree || expired || (bd?.customer_refund_minor ?? 0) <= 0}>{busy ? t("manageBooking.confirming") : t("manageBooking.confirmCancel")}</Button></>}>
      <div className="space-y-4">
        {error && <div role="alert"><ErrorNotice message={error} /></div>}
        {!quote && !error && <p className="flex items-center gap-2 text-sm text-muted" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t("manageBooking.loadingQuote")}</p>}
        {bd && (
          <>
            <p className="text-sm leading-relaxed text-muted">{t("manageBooking.cancelIntro")}</p>
            <div className="rounded-2xl border border-border p-4">
              <Row label={t("manageBooking.qSupplier")} value={money(bd.supplier_refund_minor)} />
              {bd.agency_markup_refund_minor > 0 && <Row label={t("manageBooking.qMarkup")} value={money(bd.agency_markup_refund_minor)} />}
              {bd.tax_refund_minor > 0 && <Row label={t("manageBooking.qTax")} value={money(bd.tax_refund_minor)} />}
              {bd.supplier_penalty_minor > 0 && <Row label={t("manageBooking.qPenalty")} value={`− ${money(bd.supplier_penalty_minor)}`} muted />}
              {bd.platform_fee_retained_minor > 0 && <Row label={t("manageBooking.qFee")} value={`− ${money(bd.platform_fee_retained_minor)}`} muted />}
              {bd.payment_fee_retained_minor > 0 && <Row label={t("manageBooking.qPaymentFee")} value={`− ${money(bd.payment_fee_retained_minor)}`} muted />}
              <Row label={t("manageBooking.qReceive")} value={money(bd.customer_refund_minor)} strong />
            </div>
            <p className="text-xs leading-relaxed text-muted">{t("manageBooking.qNote")}</p>
            {bd.customer_refund_minor <= 0 ? (
              <Notice tone="warning" title={t("manageBooking.nothingBack")}>{t("manageBooking.nothingBackBody")}</Notice>
            ) : expired ? (
              <Notice tone="warning" title={t("manageBooking.quoteExpired")}>{t("manageBooking.quoteExpiredBody")}</Notice>
            ) : (
              <p className="text-xs text-muted" role="timer">{t("manageBooking.validFor")} {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>{t("manageBooking.understand")}</span>
            </label>
          </>
        )}
      </div>
    </Modal>
  );
}

function RequestCancel({ booking, onClose, onDone }: { booking: BookingDetail; onClose: () => void; onDone: (text: string) => void }) {
  const { t } = useLanguage();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hotel = booking.product === "hotel";

  async function send() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await manageApi.request(booking.reference, reason.trim());
      toast.success(res.message);
      onDone(res.message);
    } catch (e) {
      setError(message(e, t("manageBooking.errGeneric")));
    } finally {
      setBusy(false);
    }
  }

  const title = useMemo(() => (hotel ? t("manageBooking.requestTitleHotel") : t("manageBooking.requestTitle")), [hotel, t]);
  return (
    <Modal open onClose={onClose} title={title} size="md"
      footer={<><Button variant="secondary" onClick={onClose} disabled={busy}>{t("manageBooking.keep")}</Button><Button onClick={() => void send()} loading={busy}>{t("manageBooking.sendRequest")}</Button></>}>
      <div className="space-y-4">
        {error && <div role="alert"><ErrorNotice message={error} /></div>}
        <p className="text-sm leading-relaxed text-muted">{hotel ? t("manageBooking.requestBodyHotel") : t("manageBooking.requestBody")}</p>
        <Field label={t("manageBooking.reasonLabel")} htmlFor="mb-reason">
          <Textarea id="mb-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={800} rows={3} />
        </Field>
      </div>
    </Modal>
  );
}
