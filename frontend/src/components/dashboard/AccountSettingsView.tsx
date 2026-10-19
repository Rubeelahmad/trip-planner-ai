"use client";

/** Personal account settings (profile photo/name, password, language/
 * theme preferences, account info) — shared by both `/admin/account` and
 * `/agency/account`. None of this is role- or tenant-scoped (see
 * lib/b2bApi.ts's `accountApi`, which hits `/api/auth/me*` — any
 * authenticated user regardless of role), so one component serves both
 * dashboards rather than maintaining two near-identical copies. */
import { useRef, useState } from "react";
import { Camera, KeyRound, Languages, Lock, Mail, Moon, ShieldCheck, User as UserIcon } from "lucide-react";
import { Avatar, Button, Card, CardHeader, ErrorNotice, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { accountApi } from "@/lib/b2bApi";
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
        <PreferencesSection />
        <AccountInfoSection />
      </div>
    </div>
  );
}
