"use client";

import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { AlertTriangle, Building2, CodeXml, Gift, Globe, Mail, ShieldCheck, User, UserPlus } from "lucide-react";
import { Button, Field, Input, Notice } from "@/components/ui";
import PhoneInput from "@/components/ui/PhoneInput";
import AuthLayout from "@/components/portal/marketing/AuthLayout";
import ButtonLink from "@/components/portal/marketing/ButtonLink";
import { PasswordInput, PasswordStrengthMeter } from "@/components/portal/marketing/PasswordInput";
import { useDocumentTitle, useStoredSession } from "@/components/portal/marketing/hooks";
import { emailError, lengthError, normalizeEmail, passwordError, phoneError, websiteError } from "@/components/portal/marketing/validation";
import { useApi } from "@/lib/useApi";
import { ApiError } from "@/lib/api";
import { homeForRole, publicApi, signup } from "@/lib/b2bApi";
import { formatNumber } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

type FieldName = "agencyName" | "website" | "phone" | "fullName" | "email" | "password" | "confirm";
type FormValues = Record<FieldName, string>;
type FormErrors = Partial<Record<FieldName, string | null>>;

const EMPTY: FormValues = { agencyName: "", website: "", phone: "", fullName: "", email: "", password: "", confirm: "" };

const FIELD_IDS: Record<FieldName, string> = {
  agencyName: "signup-agency-name",
  website: "signup-website",
  phone: "signup-phone",
  fullName: "signup-full-name",
  email: "signup-email",
  password: "signup-password",
  confirm: "signup-confirm",
};

/** Mirrors SignupRequest in app/platform/schemas.py. */
function validate(
  v: FormValues,
  t: (key: string) => string,
): FormErrors {
  return {
    agencyName: lengthError(t, v.agencyName, t("authPages.signup.agencyNameFieldLabel"), 2, 120),
    website: websiteError(t, v.website),
    phone: phoneError(t, v.phone),
    fullName: lengthError(t, v.fullName, t("authPages.signup.fullNameFieldLabel"), 2, 120),
    email: emailError(t, v.email),
    password: passwordError(t, v.password),
    confirm: !v.confirm
      ? t("authPages.signup.confirmRequired")
      : v.confirm !== v.password
        ? t("authPages.signup.passwordsDontMatch")
        : null,
  };
}

export default function SignupPage() {
  const { t } = useLanguage();
  useDocumentTitle(t("authPages.signup.documentTitle"));
  const plans = useApi(() => publicApi.plans(), []);
  // null while loading or if the plans endpoint failed — copy falls back to
  // "free trial credits" without a number rather than guessing one.
  const trialCredits = plans.data?.trial_credits ?? null;

  return (
    <AuthLayout
      wide
      compactTagline={t("authPages.signup.compactTagline")}
      panel={<NextStepsPanel trialCredits={trialCredits} loading={plans.loading && !plans.data} />}
      panelFooter={
        <p className="opacity-85">
          {t("authPages.signup.wantFullTour")}{" "}
          <Link href="/for-agencies" className="font-semibold underline underline-offset-4 hover:opacity-80">
            {t("authPages.signup.seeFeaturesPricing")}
          </Link>
        </p>
      }
    >
      <SignedInNotice />
      <SignupForm />
      <NextStepsCompact trialCredits={trialCredits} />
    </AuthLayout>
  );
}

function SignedInNotice() {
  const { t } = useLanguage();
  const { ready, user } = useStoredSession();
  if (!ready || !user) return null;
  return (
    <div className="mb-4">
      <Notice
        tone="brand"
        title={`${t("authPages.signup.signedInPrefix")} ${user.full_name}`}
        action={
          <ButtonLink href={homeForRole(user.role)} size="md" variant="secondary">
            {t("authPages.signup.goToDashboard")}
          </ButtonLink>
        }
      >
        {t("authPages.signup.signedInBody")}
      </Notice>
    </div>
  );
}

// --- "What happens next" ----------------------------------------------------------

interface Step {
  icon: typeof ShieldCheck;
  title: ReactNode;
  body: string;
}

function steps(trialCredits: number | null, loadingNumber: ReactNode, t: (key: string) => string): Step[] {
  const credits =
    loadingNumber ??
    (trialCredits !== null ? (
      <span className="tabular-nums">{formatNumber(trialCredits)}</span>
    ) : null);
  return [
    {
      icon: ShieldCheck,
      title: t("authPages.signup.step1Title"),
      body: t("authPages.signup.step1Body"),
    },
    {
      icon: Gift,
      title: credits ? (
        <>
          {t("authPages.signup.step2TitleWithCreditsPrefix")} {credits} {t("authPages.signup.step2TitleWithCreditsSuffix")}
        </>
      ) : (
        t("authPages.signup.step2TitleNoCredits")
      ),
      body: t("authPages.signup.step2Body"),
    },
    {
      icon: CodeXml,
      title: t("authPages.signup.step3Title"),
      body: t("authPages.signup.step3Body"),
    },
  ];
}

function NextStepsPanel({ trialCredits, loading }: { trialCredits: number | null; loading: boolean }) {
  const { t } = useLanguage();
  const pulse = loading ? (
    <span aria-hidden className="inline-block h-4 w-7 animate-pulse rounded-md bg-brand-foreground/25 align-middle" />
  ) : null;
  return (
    <div className="max-w-md">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] opacity-80">{t("authPages.signup.panelEyebrow")}</p>
      <h2 className="mt-3 text-3xl font-bold leading-tight tracking-tight xl:text-4xl">
        {t("authPages.signup.panelHeadline")}
      </h2>
      <p className="mt-4 text-[15px] leading-relaxed opacity-90">
        {t("authPages.signup.panelBody")}
      </p>

      <p className="mt-10 text-sm font-semibold">{t("billing.whatHappensNext")}</p>
      <ol className="mt-4 space-y-6">
        {steps(trialCredits, pulse, t).map((step, i, all) => (
          <li key={i} className="relative flex gap-4">
            {/* The line connecting this step's number to the next one. */}
            {i < all.length - 1 && (
              <span aria-hidden className="absolute -bottom-6 left-[17.5px] top-9 w-px bg-brand-foreground/30" />
            )}
            <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-foreground text-sm font-bold text-brand shadow-sm">
              {i + 1}
            </span>
            <div className="pt-1">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <step.icon className="h-4 w-4 opacity-80" aria-hidden />
                {step.title}
              </p>
              <p className="mt-1 text-[13px] leading-relaxed opacity-85">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The same steps under the form on phones/tablets, where the panel is hidden. */
function NextStepsCompact({ trialCredits }: { trialCredits: number | null }) {
  const { t } = useLanguage();
  return (
    <section aria-labelledby="next-steps-heading" className="mt-6 rounded-2xl border border-border bg-surface/60 p-5 lg:hidden">
      <h2 id="next-steps-heading" className="text-sm font-semibold">
        {t("billing.whatHappensNext")}
      </h2>
      <ol className="mt-4 space-y-4">
        {steps(trialCredits, null, t).map((step, i) => (
          <li key={i} className="flex gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-bold text-brand">
              {i + 1}
            </span>
            <div>
              <p className="text-sm font-semibold">{step.title}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

// --- form ---------------------------------------------------------------------------

function SignupForm() {
  const { t } = useLanguage();
  const router = useRouter();
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<{ message: string; emailTaken: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const bind = (name: FieldName) => ({
    id: FIELD_IDS[name],
    name,
    value: values[name],
    disabled: busy,
    error: errors[name],
    "aria-invalid": Boolean(errors[name]),
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setValues((s) => ({ ...s, [name]: value }));
      if (errors[name]) setErrors((s) => ({ ...s, [name]: null }));
    },
  });

  function setField(name: FieldName, value: string) {
    setValues((s) => ({ ...s, [name]: value }));
    if (errors[name]) setErrors((s) => ({ ...s, [name]: null }));
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const next = validate(values, t);
    setErrors(next);
    setFormError(null);
    const firstInvalid = (Object.keys(FIELD_IDS) as FieldName[]).find((k) => next[k]);
    if (firstInvalid) {
      document.getElementById(FIELD_IDS[firstInvalid])?.focus();
      return;
    }

    setBusy(true);
    try {
      await signup({
        agency_name: values.agencyName.trim(),
        website: values.website.trim(),
        contact_phone: values.phone.trim(),
        full_name: values.fullName.trim(),
        email: normalizeEmail(values.email),
        password: values.password,
      });
      // The dashboard shows the "pending approval" banner. Stay busy through
      // the navigation so the form can't be submitted twice.
      router.replace("/agency");
    } catch (err) {
      setBusy(false);
      const message = err instanceof Error ? err.message : t("authPages.signup.genericError");
      const emailTaken = err instanceof ApiError && err.status === 409;
      setFormError({ message, emailTaken });
      if (emailTaken) {
        setErrors((s) => ({ ...s, email: t("authPages.signup.emailTakenError") }));
        setTimeout(() => document.getElementById(FIELD_IDS.email)?.focus(), 0);
      }
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
      <span className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <UserPlus className="h-5 w-5" aria-hidden />
      </span>
      <h1 className="text-2xl font-bold tracking-tight">{t("authPages.signup.heading")}</h1>
      <p className="mt-1.5 text-sm text-muted">
        {t("authPages.signup.subheading")}
      </p>

      <form onSubmit={onSubmit} noValidate className="mt-7">
        {formError && (
          <div
            role="alert"
            className="mb-5 flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-3.5 text-sm text-danger"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="flex-1">
              {formError.message}
              {formError.emailTaken && (
                <>
                  {" "}
                  <Link href="/login" className="font-semibold underline underline-offset-2">
                    {t("authPages.signup.signInInstead")}
                  </Link>
                </>
              )}
            </span>
          </div>
        )}

        <FormSection title={t("authPages.signup.sectionYourAgency")}>
          <Field label={t("authPages.signup.agencyNameFieldLabel")} htmlFor={FIELD_IDS.agencyName} error={errors.agencyName}>
            <Input {...bind("agencyName")} icon={Building2} autoComplete="organization" placeholder={t("authPages.signup.agencyNamePlaceholder")} maxLength={120} autoFocus />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("authPages.signup.websiteLabel")}
              htmlFor={FIELD_IDS.website}
              error={errors.website}
              hint={t("authPages.signup.websiteHint")}
            >
              <Input
                {...bind("website")}
                icon={Globe}
                type="url"
                inputMode="url"
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t("settings.branding.websitePlaceholder")}
                maxLength={500}
              />
            </Field>
            <Field label={t("authPages.signup.contactPhoneLabel")} htmlFor={FIELD_IDS.phone} error={errors.phone}>
              <PhoneInput
                id={FIELD_IDS.phone}
                value={values.phone}
                onChange={(v) => setField("phone", v)}
                error={Boolean(errors.phone)}
              />
            </Field>
          </div>
        </FormSection>

        <FormSection title={t("authPages.signup.sectionYourLogin")} className="mt-7">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("authPages.signup.fullNameFieldLabel")} htmlFor={FIELD_IDS.fullName} error={errors.fullName}>
              <Input {...bind("fullName")} icon={User} autoComplete="name" placeholder={t("authPages.signup.fullNamePlaceholder")} maxLength={120} />
            </Field>
            <Field label={t("authPages.signup.workEmailLabel")} htmlFor={FIELD_IDS.email} error={errors.email}>
              <Input
                {...bind("email")}
                icon={Mail}
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t("authPages.login.emailPlaceholder")}
                maxLength={254}
              />
            </Field>
          </div>
          <Field label={t("authPages.signup.passwordLabel")} htmlFor={FIELD_IDS.password} error={errors.password}>
            <PasswordInput
              {...bind("password")}
              autoComplete="new-password"
              placeholder={t("authPages.signup.passwordPlaceholder")}
              aria-describedby="signup-password-strength"
              maxLength={200}
            />
            {!errors.password && <PasswordStrengthMeter id="signup-password-strength" value={values.password} />}
          </Field>
          <Field label={t("authPages.signup.confirmPasswordLabel")} htmlFor={FIELD_IDS.confirm} error={errors.confirm}>
            <PasswordInput {...bind("confirm")} autoComplete="new-password" placeholder={t("authPages.signup.confirmPasswordPlaceholder")} maxLength={200} />
          </Field>
        </FormSection>

        <Button type="submit" size="lg" loading={busy} className="mt-7 w-full">
          {busy ? t("authPages.signup.creatingAccount") : t("authPages.signup.createAccountButton")}
        </Button>
        <p className="mt-3 text-center text-xs text-muted">
          {t("authPages.signup.pendingNotePrefix")}{" "}
          <span className="font-semibold text-foreground">{t("authPages.signup.pendingNoteWord")}</span>{" "}
          {t("authPages.signup.pendingNoteSuffix")}
        </p>
      </form>

      <div className="mt-7 border-t border-border pt-5 text-center text-sm text-muted">
        {t("authPages.signup.alreadyHaveAccount")}{" "}
        <Link href="/login" className="font-semibold text-brand hover:underline hover:underline-offset-4">
          {t("nav.signIn")}
        </Link>
      </div>
    </div>
  );
}

function FormSection({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={clsx("space-y-4", className)}>
      <legend className="mb-4 flex w-full items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-muted">
        {title}
        <span aria-hidden className="h-px flex-1 bg-border" />
      </legend>
      {children}
    </fieldset>
  );
}
