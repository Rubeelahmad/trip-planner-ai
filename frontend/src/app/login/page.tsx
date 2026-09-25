"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ChartLine, FileDown, LogIn, LogOut, Mail, Package, Users } from "lucide-react";
import { Avatar, Button, ErrorNotice, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import AuthLayout, { PanelPoint } from "@/components/portal/marketing/AuthLayout";
import { PasswordInput } from "@/components/portal/marketing/PasswordInput";
import { ROLE_LABELS, postLoginPath, useDocumentTitle, useStoredSession } from "@/components/portal/marketing/hooks";
import { emailError, normalizeEmail } from "@/components/portal/marketing/validation";
import { clearSession, login, type SessionUser } from "@/lib/b2bApi";

export default function LoginPage() {
  useDocumentTitle("Sign in — Plan To Travel");
  const { ready, user } = useStoredSession();
  // Set once the person signs out of the remembered session on this page;
  // the stored-session snapshot then reads empty on the next render anyway.
  const [signedOut, setSignedOut] = useState(false);
  const showContinue = ready && user && !signedOut;

  return (
    <AuthLayout
      compactTagline="Sign in to your agency or platform dashboard."
      panel={<LoginPanel />}
      panelFooter={
        <p className="opacity-85">
          New to Plan To Travel?{" "}
          <Link href="/for-agencies" className="font-semibold underline underline-offset-4 hover:opacity-80">
            See how it works for agencies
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
            toast.info("You've been signed out.");
          }}
        />
      ) : (
        <LoginForm />
      )}
    </AuthLayout>
  );
}

function LoginPanel() {
  return (
    <div className="max-w-md">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] opacity-80">Agency dashboard</p>
      <h2 className="mt-3 text-3xl font-bold leading-tight tracking-tight xl:text-4xl">
        Every visitor, search and lead — in one place.
      </h2>
      <p className="mt-4 text-[15px] leading-relaxed opacity-90">
        See what travellers are planning on your website and follow up while they&apos;re still excited about the trip.
      </p>
      <ul className="mt-9 space-y-5">
        <PanelPoint icon={ChartLine} title="Visitor journeys & analytics">
          Sessions, AI searches, downloads and your top destinations at a glance.
        </PanelPoint>
        <PanelPoint icon={Users} title="A leads CRM built in">
          Trip details, a status pipeline, notes and CSV export for every lead.
        </PanelPoint>
        <PanelPoint icon={FileDown} title="Lead capture on every download">
          Travellers share their name, email and phone to download their itinerary PDF.
        </PanelPoint>
        <PanelPoint icon={Package} title="Your packages, promoted">
          Show your packages in your planner and on the Plan To Travel marketplace.
        </PanelPoint>
      </ul>
    </div>
  );
}

function ContinueCard({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const router = useRouter();
  const [going, setGoing] = useState(false);
  const firstName = user.full_name.split(/\s+/)[0] || user.full_name;

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
      <h1 className="text-2xl font-bold tracking-tight">Welcome back, {firstName}</h1>
      <p className="mt-1.5 text-sm text-muted">You&apos;re already signed in on this browser.</p>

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
        Continue as {firstName}
        {!going && <ArrowRight className="h-4 w-4" aria-hidden />}
      </Button>

      <div className="mt-4 flex flex-col items-center gap-1 text-center text-sm text-muted sm:flex-row sm:justify-center sm:gap-2">
        <span>Not you?</span>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center gap-1.5 rounded-md font-semibold text-foreground transition hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden />
          Sign out and use another account
        </button>
      </div>
    </div>
  );
}

function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string | null; password?: string | null }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const next = {
      email: emailError(email),
      password: password ? null : "Enter your password.",
    };
    setErrors(next);
    setFormError(null);
    if (next.email || next.password) {
      document.getElementById(next.email ? "login-email" : "login-password")?.focus();
      return;
    }

    setBusy(true);
    try {
      const session = await login(normalizeEmail(email), password);
      // Stay "busy" through the navigation so the form can't be resubmitted.
      router.replace(postLoginPath(session.user.role));
    } catch (err) {
      setBusy(false);
      setFormError(err instanceof Error ? err.message : "Could not sign you in. Please try again.");
      setPassword("");
      // The inputs are re-enabled on the next render — focus after it.
      setTimeout(() => document.getElementById("login-password")?.focus(), 0);
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
      <span className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <LogIn className="h-5 w-5" aria-hidden />
      </span>
      <h1 className="text-2xl font-bold tracking-tight">Sign in</h1>
      <p className="mt-1.5 text-sm text-muted">Welcome back. Sign in to your agency or platform dashboard.</p>

      <form onSubmit={onSubmit} noValidate className="mt-7 space-y-4">
        {formError && (
          <div role="alert">
            <ErrorNotice message={formError} />
          </div>
        )}

        <Field label="Email" htmlFor="login-email" error={errors.email}>
          <Input
            id="login-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            icon={Mail}
            placeholder="you@youragency.com"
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

        <Field label="Password" htmlFor="login-password" error={errors.password}>
          <PasswordInput
            id="login-password"
            name="password"
            autoComplete="current-password"
            placeholder="Your password"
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
          {busy ? "Signing in…" : "Sign in"}
        </Button>

        <p className="text-center text-xs text-muted">
          Forgot your password? A Plan To Travel administrator can reset it for you.
        </p>
      </form>

      <div className="mt-7 border-t border-border pt-5 text-center text-sm text-muted">
        New to Plan To Travel?{" "}
        <Link href="/signup" className="font-semibold text-brand hover:underline hover:underline-offset-4">
          Create your agency account
        </Link>
      </div>
    </div>
  );
}
