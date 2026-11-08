"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ChartLine, FileDown, LogIn, LogOut, Mail, Package, ShieldCheck, Users } from "lucide-react";
import { Avatar, Button, ErrorNotice, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import AuthLayout, { PanelPoint } from "@/components/portal/marketing/AuthLayout";
import { PasswordInput } from "@/components/portal/marketing/PasswordInput";
import { ROLE_LABELS, postLoginPath, useDocumentTitle, useStoredSession } from "@/components/portal/marketing/hooks";
import { emailError, normalizeEmail } from "@/components/portal/marketing/validation";
import { clearSession, login, verifyLoginCode, type SessionUser } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function LoginPage() {
  const { t } = useLanguage();
  useDocumentTitle(t("authPages.login.documentTitle"));
  const { ready, user } = useStoredSession();
  // Set once the person signs out of the remembered session on this page;
  // the stored-session snapshot then reads empty on the next render anyway.
  const [signedOut, setSignedOut] = useState(false);
  const showContinue = ready && user && !signedOut;

  return (
    <AuthLayout
      compactTagline={t("authPages.login.compactTagline")}
      panel={<LoginPanel />}
      panelFooter={
        <p className="opacity-85">
          {t("authPages.login.newToPlanner")}{" "}
          <Link href="/for-agencies" className="font-semibold underline underline-offset-4 hover:opacity-80">
            {t("authPages.login.seeHowAgencies")}
          </Link>
        </p>
      }
    >
      {showContinue ? (
        <ContinueCard
          user={user}
          onSignOut={() => {
            clearSession();
            setSignedOut(true);
            toast.info(t("authPages.login.signedOutToast"));
          }}
        />
      ) : (
        <LoginForm />
      )}
    </AuthLayout>
  );
}

function LoginPanel() {
  const { t } = useLanguage();
  return (
    <div className="max-w-md">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] opacity-80">{t("authPages.login.panelEyebrow")}</p>
      <h2 className="mt-3 text-3xl font-bold leading-tight tracking-tight xl:text-4xl">
        {t("authPages.login.panelHeadline")}
      </h2>
      <p className="mt-4 text-[15px] leading-relaxed opacity-90">
        {t("authPages.login.panelBody")}
      </p>
      <ul className="mt-9 space-y-5">
        <PanelPoint icon={ChartLine} title={t("authPages.login.panelPoint1Title")}>
          {t("authPages.login.panelPoint1Body")}
        </PanelPoint>
        <PanelPoint icon={Users} title={t("authPages.login.panelPoint2Title")}>
          {t("authPages.login.panelPoint2Body")}
        </PanelPoint>
        <PanelPoint icon={FileDown} title={t("authPages.login.panelPoint3Title")}>
          {t("authPages.login.panelPoint3Body")}
        </PanelPoint>
        <PanelPoint icon={Package} title={t("authPages.login.panelPoint4Title")}>
          {t("authPages.login.panelPoint4Body")}
        </PanelPoint>
      </ul>
    </div>
  );
}

function ContinueCard({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const { t } = useLanguage();
  const router = useRouter();
  const [going, setGoing] = useState(false);
  const firstName = user.full_name.split(/\s+/)[0] || user.full_name;

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
      <h1 className="text-2xl font-bold tracking-tight">
        {t("authPages.login.welcomeBackPrefix")} {firstName}
      </h1>
      <p className="mt-1.5 text-sm text-muted">{t("authPages.login.alreadySignedIn")}</p>

      <div className="mt-6 flex items-center gap-3 rounded-xl border border-border bg-background p-3.5">
        <Avatar name={user.full_name} className="h-11! w-11! text-sm!" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{user.full_name}</p>
          <p className="truncate text-xs text-muted">{user.email}</p>
        </div>
        <span className="hidden shrink-0 rounded-full bg-brand/10 px-2.5 py-1 text-[11px] font-semibold text-brand sm:inline">
          {ROLE_LABELS[user.role] ?? user.role}
        </span>
      </div>

      <Button
        size="lg"
        className="mt-6 w-full"
        loading={going}
        onClick={() => {
          setGoing(true);
          router.replace(postLoginPath(user.role));
        }}
      >
        {t("authPages.login.continueAsPrefix")} {firstName}
        {!going && <ArrowRight className="h-4 w-4" aria-hidden />}
      </Button>

      <div className="mt-4 flex flex-col items-center gap-1 text-center text-sm text-muted sm:flex-row sm:justify-center sm:gap-2">
        <span>{t("authPages.login.notYou")}</span>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center gap-1.5 rounded-md font-semibold text-foreground transition hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden />
          {t("authPages.login.signOutOther")}
        </button>
      </div>
    </div>
  );
}

function LoginForm() {
  const { t } = useLanguage();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string | null; password?: string | null }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const next = {
      email: emailError(t, email),
      password: password ? null : t("authPages.login.passwordRequired"),
    };
    setErrors(next);
    setFormError(null);
    if (next.email || next.password) {
      document.getElementById(next.email ? "login-email" : "login-password")?.focus();
      return;
    }

    setBusy(true);
    try {
      const result = await login(normalizeEmail(email), password);
      if ("mfaToken" in result) {
        setPassword("");
        setMfaToken(result.mfaToken);
        setBusy(false);
        return;
      }
      // Stay "busy" through the navigation so the form can't be resubmitted.
      router.replace(postLoginPath(result.session.user.role));
    } catch (err) {
      setBusy(false);
      setFormError(err instanceof Error ? err.message : t("authPages.login.genericError"));
      setPassword("");
      // The inputs are re-enabled on the next render — focus after it.
      setTimeout(() => document.getElementById("login-password")?.focus(), 0);
    }
  }

  if (mfaToken) return <MfaStep token={mfaToken} onBack={() => setMfaToken(null)} />;

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
      <span className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <LogIn className="h-5 w-5" aria-hidden />
      </span>
      <h1 className="text-2xl font-bold tracking-tight">{t("nav.signIn")}</h1>
      <p className="mt-1.5 text-sm text-muted">{t("authPages.login.subheading")}</p>

      <form onSubmit={onSubmit} noValidate className="mt-7 space-y-4">
        {formError && (
          <div role="alert">
            <ErrorNotice message={formError} />
          </div>
        )}

        <Field label={t("authPages.login.emailLabel")} htmlFor="login-email" error={errors.email}>
          <Input
            id="login-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            icon={Mail}
            placeholder={t("authPages.login.emailPlaceholder")}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errors.email) setErrors((s) => ({ ...s, email: null }));
            }}
            error={errors.email}
            aria-invalid={Boolean(errors.email)}
            disabled={busy}
            autoFocus
          />
        </Field>

        <Field label={t("authPages.login.passwordLabel")} htmlFor="login-password" error={errors.password}>
          <PasswordInput
            id="login-password"
            name="password"
            autoComplete="current-password"
            placeholder={t("authPages.login.passwordPlaceholder")}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (errors.password) setErrors((s) => ({ ...s, password: null }));
            }}
            error={errors.password}
            aria-invalid={Boolean(errors.password)}
            disabled={busy}
          />
        </Field>

        <Button type="submit" size="lg" loading={busy} className="w-full">
          {busy ? t("authPages.login.signingIn") : t("nav.signIn")}
        </Button>

        <p className="text-center text-sm">
          <Link href="/forgot-password" className="font-semibold text-brand hover:underline hover:underline-offset-4">
            {t("authPages.login.forgotPassword")}
          </Link>
        </p>
      </form>

      <div className="mt-7 border-t border-border pt-5 text-center text-sm text-muted">
        {t("authPages.login.newToPlanner")}{" "}
        <Link href="/signup" className="font-semibold text-brand hover:underline hover:underline-offset-4">
          {t("authPages.login.createAccount")}
        </Link>
      </div>
    </div>
  );
}

/** Second step for an account with two-factor sign-in: the 6-digit code from the authenticator app, or one of the saved recovery codes. */
function MfaStep({ token, onBack }: { token: string; onBack: () => void }) {
  const { t } = useLanguage();
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const session = await verifyLoginCode(token, code.trim());
      if (session.recovery_codes_left !== undefined) toast.info(t("authPages.login.mfaRecoveryLeft").replace("{n}", String(session.recovery_codes_left)));
      router.replace(postLoginPath(session.user.role));
    } catch (err) {
      setBusy(false);
      setCode("");
      setError(err instanceof Error ? err.message : t("authPages.login.genericError"));
      setTimeout(() => document.getElementById("login-mfa-code")?.focus(), 0);
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
      <span className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <ShieldCheck className="h-5 w-5" aria-hidden />
      </span>
      <h1 className="text-2xl font-bold tracking-tight">{t("authPages.login.mfaTitle")}</h1>
      <p className="mt-1.5 text-sm text-muted">{t("authPages.login.mfaBody")}</p>
      <form onSubmit={onSubmit} noValidate className="mt-7 space-y-4">
        {error && (
          <div role="alert">
            <ErrorNotice message={error} />
          </div>
        )}
        <Field label={t("authPages.login.mfaCodeLabel")} htmlFor="login-mfa-code">
          <Input
            id="login-mfa-code"
            name="code"
            inputMode="text"
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            disabled={busy}
            autoFocus
          />
        </Field>
        <p className="text-xs text-muted">{t("authPages.login.mfaRecoveryHint")}</p>
        <Button type="submit" size="lg" loading={busy} className="w-full" disabled={!code.trim()}>
          {t("authPages.login.mfaVerify")}
        </Button>
        <p className="text-center text-sm">
          <button type="button" onClick={onBack} className="font-semibold text-brand hover:underline hover:underline-offset-4">
            {t("authPages.login.mfaBack")}
          </button>
        </p>
      </form>
    </div>
  );
}
