"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, KeyRound, Mail, MailCheck } from "lucide-react";
import { Button, ErrorNotice, Field, Input } from "@/components/ui";
import AuthLayout from "@/components/portal/marketing/AuthLayout";
import { useDocumentTitle } from "@/components/portal/marketing/hooks";
import { emailError, normalizeEmail } from "@/components/portal/marketing/validation";
import { forgotPassword } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function ForgotPasswordPage() {
  const { t } = useLanguage();
  useDocumentTitle(t("authPages.recovery.forgotDocumentTitle"));
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const problem = emailError(t, email);
    setError(problem);
    setFormError(null);
    if (problem) {
      document.getElementById("forgot-email")?.focus();
      return;
    }
    setBusy(true);
    try {
      await forgotPassword(normalizeEmail(email));
      setSent(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("authPages.recovery.genericError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      compactTagline={t("authPages.login.compactTagline")}
      panel={
        <div className="max-w-md">
          <h2 className="text-3xl font-bold leading-tight tracking-tight xl:text-4xl">
            {t("authPages.recovery.panelHeadline")}
          </h2>
          <p className="mt-4 text-[15px] leading-relaxed opacity-90">{t("authPages.recovery.panelBody")}</p>
        </div>
      }
    >
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
        <span className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 text-brand">
          {sent ? <MailCheck className="h-5 w-5" aria-hidden /> : <KeyRound className="h-5 w-5" aria-hidden />}
        </span>

        {sent ? (
          <div role="status">
            <h1 className="text-2xl font-bold tracking-tight">{t("authPages.recovery.sentTitle")}</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">{t("authPages.recovery.sentBody")}</p>
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-bold tracking-tight">{t("authPages.recovery.forgotTitle")}</h1>
            <p className="mt-1.5 text-sm text-muted">{t("authPages.recovery.forgotBody")}</p>
            <form onSubmit={onSubmit} noValidate className="mt-7 space-y-4">
              {formError && (
                <div role="alert">
                  <ErrorNotice message={formError} />
                </div>
              )}
              <Field label={t("authPages.login.emailLabel")} htmlFor="forgot-email" error={error}>
                <Input
                  id="forgot-email"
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
                    if (error) setError(null);
                  }}
                  error={error}
                  aria-invalid={Boolean(error)}
                  disabled={busy}
                  autoFocus
                />
              </Field>
              <Button type="submit" size="lg" loading={busy} className="w-full">
                {busy ? t("authPages.recovery.sending") : t("authPages.recovery.sendLink")}
              </Button>
            </form>
          </>
        )}

        <div className="mt-7 border-t border-border pt-5 text-center text-sm">
          <Link href="/login" className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline hover:underline-offset-4">
            <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden />
            {t("authPages.recovery.backToSignIn")}
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
}
