"use client";

/** Personal account settings (profile photo/name, password, language/
 * theme preferences, account info) — shared by both `/admin/account` and
 * `/agency/account`. None of this is role- or tenant-scoped (see
 * lib/b2bApi.ts's `accountApi`, which hits `/api/auth/me*` — any
 * authenticated user regardless of role), so one component serves both
 * dashboards rather than maintaining two near-identical copies. */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, KeyRound, Languages, Lock, LogOut, Mail, Moon, ShieldCheck, Smartphone, User as UserIcon } from "lucide-react";
import { Avatar, Button, Card, CardHeader, ErrorNotice, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { accountApi, clearSession } from "@/lib/b2bApi";
import { formatDateTime } from "@/lib/format";
import LanguageToggle from "@/components/LanguageToggle";
import ThemeToggle from "@/components/ThemeToggle";

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super admin",
  agency_admin: "Agency admin",
  agency_agent: "Agent",
};

function ProfileSection() {
  const { user, refresh } = useDashboard();
  const [fullName, setFullName] = useState(user.full_name);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirty = fullName.trim() !== user.full_name;

  async function handlePhotoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      await accountApi.uploadAvatar(file);
      await refresh();
      toast.success("Profile photo updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload that photo — please try again.");
    } finally {
      setUploading(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const name = fullName.trim();
    if (!name || name === user.full_name) return;
    setSaving(true);
    setError(null);
    try {
      await accountApi.updateProfile({ full_name: name });
      await refresh();
      toast.success("Profile updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save — please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader icon={UserIcon} title="Profile" description="Your name and photo, as shown across the dashboard." />
      <form onSubmit={save} className="space-y-5">
        <div className="flex items-center gap-4">
          <div className="relative">
            <Avatar name={user.full_name || user.email} src={user.avatar_url} className="h-16 w-16 text-lg" />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              aria-label="Change photo"
              title="Change photo"
              className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full border border-border bg-surface text-muted shadow-sm transition hover:border-brand/40 hover:text-brand disabled:opacity-60"
            >
              <Camera className="h-3.5 w-3.5" />
            </button>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={handlePhotoSelect} />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold">{user.full_name || user.email}</p>
            <p className="text-xs text-muted">{uploading ? "Uploading…" : "JPG, PNG, WEBP or GIF"}</p>
          </div>
        </div>

        <Field label="Full name" htmlFor="account-name">
          <Input id="account-name" value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={120} />
        </Field>

        <Field label="Email" htmlFor="account-email" hint="Your sign-in email — contact your agency admin to change it.">
          <div
            id="account-email"
            className="flex h-10 items-center gap-2 rounded-xl border border-border/80 bg-surface/80 px-3 text-sm text-muted"
          >
            <Mail className="h-4 w-4 shrink-0" aria-hidden />
            <span className="flex-1 truncate">{user.email}</span>
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </div>
        </Field>

        {error && <ErrorNotice message={error} />}

        <div className="flex justify-end border-t border-border pt-4">
          <Button type="submit" loading={saving} disabled={!dirty}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

function SecuritySection() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const tooShort = newPassword.length > 0 && newPassword.length < 8;
  const valid = currentPassword.length > 0 && newPassword.length >= 8 && newPassword === confirmPassword;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await accountApi.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Password changed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change your password — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader icon={KeyRound} title="Password" description="Change your own sign-in password." />
      <form onSubmit={save} className="space-y-5">
        <Field label="Current password" htmlFor="account-current-password">
          <Input
            id="account-current-password"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="New password" htmlFor="account-new-password" error={tooShort ? "At least 8 characters." : undefined}>
            <Input
              id="account-new-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              error={tooShort ? "At least 8 characters." : undefined}
            />
          </Field>
          <Field label="Confirm new password" htmlFor="account-confirm-password" error={mismatch ? "Doesn't match." : undefined}>
            <Input
              id="account-confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              error={mismatch ? "Doesn't match." : undefined}
            />
          </Field>
        </div>

        {error && <ErrorNotice message={error} />}

        <div className="flex justify-end border-t border-border pt-4">
          <Button type="submit" loading={busy} disabled={!valid}>
            Change password
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Two-step sign-in with an authenticator app. Turning it on or off, or making new recovery codes, needs the password (and a code) again, so a stolen
 * session cannot change it. The server enforces all of that; this is only the screen. */
function TwoFactorSection() {
  const [status, setStatus] = useState<{ enabled: boolean; recovery_codes_left: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "password" | "scan" | "disable" | "codes">("idle");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setStatus(await accountApi.mfaStatus());
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load this.");
    }
  }
  useEffect(() => {
    queueMicrotask(() => void load());
  }, []);

  function reset(next: typeof step = "idle") {
    setStep(next);
    setPassword("");
    setCode("");
    setError(null);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work — please try again.");
    } finally {
      setBusy(false);
    }
  }

  const startSetup = () => run(async () => {
    setSetup(await accountApi.mfaSetup(password));
    setPassword("");
    setStep("scan");
  });
  const confirmSetup = () => run(async () => {
    const r = await accountApi.mfaEnable(code.trim());
    setCodes(r.recovery_codes);
    reset("codes");
    await load();
    toast.success("Two-step sign-in is on.");
  });
  const turnOff = () => run(async () => {
    await accountApi.mfaDisable(password, code.trim());
    reset();
    await load();
    toast.success("Two-step sign-in is off.");
  });
  const newCodes = () => run(async () => {
    const r = await accountApi.mfaNewRecoveryCodes(password, code.trim());
    setCodes(r.recovery_codes);
    reset("codes");
    await load();
  });

  const [mode, setMode] = useState<"disable" | "codes">("disable");

  return (
    <Card>
      <CardHeader
        icon={Smartphone}
        title="Two-step sign-in"
        description="Ask for a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy) as well as your password."
      />
      {loadError && <ErrorNotice message={loadError} />}
      {!status && !loadError && <p className="text-sm text-muted">Loading…</p>}
      {status && step === "idle" && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            {status.enabled ? (
              <>
                <span className="font-semibold text-success">On.</span> {status.recovery_codes_left} recovery code{status.recovery_codes_left === 1 ? "" : "s"} left.
              </>
            ) : (
              <>
                <span className="font-semibold">Off.</span> Strongly recommended for anyone who can see bookings, customers or money.
              </>
            )}
          </p>
          {status.enabled ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => { setMode("codes"); reset("disable"); }}>New recovery codes</Button>
              <Button variant="secondary" onClick={() => { setMode("disable"); reset("disable"); }}>Turn off</Button>
            </div>
          ) : (
            <Button onClick={() => reset("password")}>Turn on</Button>
          )}
        </div>
      )}

      {step === "password" && (
        <form onSubmit={(e) => { e.preventDefault(); void startSetup(); }} className="space-y-4">
          <Field label="Confirm your password to begin" htmlFor="mfa-password">
            <Input id="mfa-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </Field>
          {error && <ErrorNotice message={error} />}
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="secondary" onClick={() => reset()}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!password}>Continue</Button>
          </div>
        </form>
      )}

      {step === "scan" && setup && (
        <form onSubmit={(e) => { e.preventDefault(); void confirmSetup(); }} className="space-y-4">
          <ol className="list-decimal space-y-2 ps-5 text-sm">
            <li>In your authenticator app choose <strong>Add account</strong> and <strong>Enter a setup key</strong>.</li>
            <li>
              Enter this key (account: your e-mail, type: time-based):
              <p className="mt-1 select-all break-all rounded-lg bg-foreground/5 p-3 font-mono text-sm tracking-wider">{setup.secret}</p>
            </li>
            <li>Type the 6-digit code the app shows.</li>
          </ol>
          <Field label="6-digit code" htmlFor="mfa-code">
            <Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          </Field>
          {error && <ErrorNotice message={error} />}
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="secondary" onClick={() => reset()}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={code.trim().length < 6}>Turn on</Button>
          </div>
        </form>
      )}

      {step === "disable" && (
        <form onSubmit={(e) => { e.preventDefault(); void (mode === "disable" ? turnOff() : newCodes()); }} className="space-y-4">
          <p className="text-sm text-muted">{mode === "disable" ? "To turn it off," : "To make new recovery codes (the old ones stop working),"} enter your password and a current code.</p>
          <Field label="Password" htmlFor="mfa-off-password">
            <Input id="mfa-off-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </Field>
          <Field label="Code (or a recovery code)" htmlFor="mfa-off-code">
            <Input id="mfa-off-code" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          {error && <ErrorNotice message={error} />}
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="secondary" onClick={() => reset()}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!password || code.trim().length < 4}>{mode === "disable" ? "Turn off" : "Make new codes"}</Button>
          </div>
        </form>
      )}

      {step === "codes" && codes && (
        <div className="space-y-4">
          <p className="text-sm">
            <strong>Save these recovery codes now.</strong> They are shown only once. Each works one time if you lose your phone. Keep them somewhere safe, not in this browser.
          </p>
          <ul className="grid grid-cols-2 gap-2 rounded-lg bg-foreground/5 p-4 font-mono text-sm">
            {codes.map((c) => <li key={c} className="select-all">{c}</li>)}
          </ul>
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(codes.join("\n")).then(() => toast.success("Copied."))}>Copy</Button>
            <Button onClick={() => { setCodes(null); reset(); }}>I have saved them</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** Ends every session of this user on every device (a lost laptop, a shared computer). */
function SignOutEverywhereSection() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!window.confirm("Sign out on every device, including this one?")) return;
    setBusy(true);
    try {
      await accountApi.signOutEverywhere();
      clearSession();
      router.replace("/login");
    } catch (err) {
      setBusy(false);
      toast.error(err instanceof Error ? err.message : "Could not sign you out everywhere.");
    }
  }
  return (
    <Card>
      <CardHeader icon={LogOut} title="Sign out everywhere" description="Lost a device or used a shared computer? End every signed-in session, then sign in again here." />
      <div className="flex justify-end">
        <Button variant="secondary" loading={busy} onClick={() => void go()}>Sign out on all devices</Button>
      </div>
    </Card>
  );
}

function PreferencesSection() {
  return (
    <Card>
      <CardHeader icon={Moon} title="Preferences" description="Personal display settings — saved to this browser." />
      <div className="divide-y divide-border">
        <div className="flex items-center justify-between py-3 first:pt-0 last:pb-0">
          <div className="flex items-center gap-2.5">
            <Languages className="h-4 w-4 text-muted" />
            <div>
              <p className="text-sm font-medium">Language</p>
              <p className="text-xs text-muted">Switches the whole dashboard between English and Arabic.</p>
            </div>
          </div>
          <LanguageToggle />
        </div>
        <div className="flex items-center justify-between py-3 first:pt-0 last:pb-0">
          <div className="flex items-center gap-2.5">
            <Moon className="h-4 w-4 text-muted" />
            <div>
              <p className="text-sm font-medium">Theme</p>
              <p className="text-xs text-muted">Light or dark mode for the dashboard.</p>
            </div>
          </div>
          <ThemeToggle />
        </div>
      </div>
    </Card>
  );
}

function AccountInfoSection() {
  const { user } = useDashboard();
  return (
    <Card>
      <CardHeader icon={ShieldCheck} title="Account" description="Details about this login." />
      <dl className="grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Role</dt>
          <dd className="mt-1 text-sm font-medium">{ROLE_LABELS[user.role] ?? user.role}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Member since</dt>
          <dd className="mt-1 text-sm font-medium">{formatDateTime(user.created_at)}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Last sign-in</dt>
          <dd className="mt-1 text-sm font-medium">{user.last_login_at ? formatDateTime(user.last_login_at) : "—"}</dd>
        </div>
      </dl>
    </Card>
  );
}

export default function AccountSettingsView() {
  // Single-column form page, not a table — its own narrower cap so it
  // doesn't stretch its Cards/inputs edge-to-edge across the dashboard
  // shell's wide (table-oriented) content column.
  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted">Your personal profile, password and preferences.</p>
      </div>
      <div className="space-y-6">
        <ProfileSection />
        <SecuritySection />
        <TwoFactorSection />
        <SignOutEverywhereSection />
        <PreferencesSection />
        <AccountInfoSection />
      </div>
    </div>
  );
}
