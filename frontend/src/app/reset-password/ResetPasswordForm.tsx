"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, CircleCheck, KeyRound, TriangleAlert } from "lucide-react";
import { Button, ErrorNotice, Field } from "@/components/ui";
import AuthLayout from "@/components/portal/marketing/AuthLayout";
import { PasswordInput, PasswordStrengthMeter } from "@/components/portal/marketing/PasswordInput";
import { useDocumentTitle } from "@/components/portal/marketing/hooks";
import { passwordError } from "@/components/portal/marketing/validation";
import { resetPassword } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function ResetPasswordForm({ token }: { token: string }) {
  const { t } = useLanguage();
  useDocumentTitle(t("authPages.recovery.resetDocumentTitle"));
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ password?: string | null; confirm?: string | null }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const next = {
      password: passwordError(t, password),
      confirm: !confirm
        ? t("authPages.signup.confirmRequired")
        : confirm !== password
          ? t("authPages.signup.passwordsDontMatch")
          : null,
    };
    setErrors(next);
    setFormError(null);
    if (next.password || next.confirm) {
      document.getElementById(next.password ? "reset-password" : "reset-confirm")?.focus();
      return;
    }
    setBusy(true);
    try {
      await resetPassword(token, password);
      setDone(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("authPages.recovery.genericError"));
    } finally {
      setBusy(false);
    }
  }

  const missing = !token;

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
          {done ? (
            <CircleCheck className="h-5 w-5" aria-hidden />
          ) : missing ? (
            <TriangleAlert className="h-5 w-5" aria-hidden />
          ) : (
            <KeyRound className="h-5 w-5" aria-hidden />
          )}
        </span>

        {done ? (
          <div role="status">
            <h1 className="text-2xl font-bold tracking-tight">{t("authPages.recovery.doneTitle")}</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">{t("authPages.recovery.doneBody")}</p>
            <Link
              href="/login"
              className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white transition hover:opacity-90"
            >
              {t("nav.signIn")}
            </Link>
          </div>
        ) : missing ? (
          <div role="alert">
            <h1 className="text-2xl font-bold tracking-tight">{t("authPages.recovery.invalidTitle")}</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">{t("authPages.recovery.invalidBody")}</p>
            <Link href="/forgot-password" className="mt-5 inline-block text-sm font-semibold text-brand hover:underline hover:underline-offset-4">
              {t("authPages.recovery.requestNew")}
            </Link>
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-bold tracking-tight">{t("authPages.recovery.resetTitle")}</h1>
            <p className="mt-1.5 text-sm text-muted">{t("authPages.recovery.resetBody")}</p>
            <form onSubmit={onSubmit} noValidate className="mt-7 space-y-4">
              {formError && (
                <div role="alert">
                  <ErrorNotice message={formError} />
                  <Link href="/forgot-password" className="mt-2 inline-block text-sm font-semibold text-brand hover:underline hover:underline-offset-4">
                    {t("authPages.recovery.requestNew")}
                  </Link>
                </div>
              )}
              <Field label={t("authPages.recovery.newPasswordLabel")} htmlFor="reset-password" error={errors.password}>
                <PasswordInput
                  id="reset-password"
                  name="new-password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errors.password) setErrors((s) => ({ ...s, password: null }));
                  }}
                  error={errors.password}
                  aria-invalid={Boolean(errors.password)}
                  disabled={busy}
                  maxLength={200}
                  autoFocus
                />
                {!errors.password && <PasswordStrengthMeter id="reset-password-strength" value={password} />}
              </Field>
              <Field label={t("authPages.signup.confirmPasswordLabel")} htmlFor="reset-confirm" error={errors.confirm}>
                <PasswordInput
                  id="reset-confirm"
                  name="confirm-password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => {
                    setConfirm(e.target.value);
                    if (errors.confirm) setErrors((s) => ({ ...s, confirm: null }));
                  }}
                  error={errors.confirm}
                  aria-invalid={Boolean(errors.confirm)}
                  disabled={busy}
                  maxLength={200}
                />
              </Field>
              <Button type="submit" size="lg" loading={busy} className="w-full">
                {busy ? t("authPages.recovery.saving") : t("authPages.recovery.saveButton")}
              </Button>
            </form>
          </>
        )}

        {!done && (
          <div className="mt-7 border-t border-border pt-5 text-center text-sm">
            <Link href="/login" className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline hover:underline-offset-4">
              <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden />
              {t("authPages.recovery.backToSignIn")}
            </Link>
          </div>
        )}
      </div>
    </AuthLayout>
  );
}
