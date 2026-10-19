"use client";

import { useState } from "react";
import { CircleCheck, KeyRound, UserRoundCheck, UserRoundX, UsersRound } from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNotice,
  Modal,
  Notice,
  Table,
  TD,
  TH,
  THead,
  TR,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, type TeamMember } from "@/lib/b2bApi";
import { formatDateTime, timeAgo } from "@/lib/format";
import { CopyRow, PasswordField, type ConfirmSpec } from "../shared";
import { passwordError } from "../utils";

const ROLE_LABELS: Record<TeamMember["role"], { label: string; hint: string }> = {
  agency_admin: { label: "Admin", hint: "Full access" },
  agency_agent: { label: "Agent", hint: "Read-only" },
  super_admin: { label: "Platform admin", hint: "Plan To Travel" },
};

function ResetPasswordModal({ user, onClose }: { user: TeamMember | null; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  function close() {
    if (busy) return;
    setPassword("");
    setError(null);
    setApiError(null);
    setDone(null);
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    const err = passwordError(password);
    setError(err);
    setApiError(null);
    if (err) return;
    setBusy(true);
    try {
      await adminApi.resetPassword(user.id, password);
      toast.success(`Password reset for ${user.full_name || user.email}`);
      setDone(password);
    } catch (ex) {
      setApiError(ex instanceof Error ? ex.message : "Could not reset the password.");
    } finally {
      setBusy(false);
    }
  }

  const name = user ? user.full_name || user.email : "";

  return (
    <Modal
      open={user !== null}
      onClose={close}
      title={done ? "Password reset" : `Reset password for ${name}`}
      description={done ? "Share the new password with them securely." : "Set a new password they'll use to sign in."}
      footer={
        done ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" form="reset-password-form" loading={busy} icon={KeyRound}>
              Reset password
            </Button>
          </>
        )
      }
    >
      {done && user ? (
        <div className="space-y-4">
          <Notice tone="success" icon={CircleCheck} title="Their old password no longer works">
            This is the only time the new password is shown — copy it now.
          </Notice>
          <div className="space-y-3 rounded-2xl border border-border bg-background/60 p-4">
            <CopyRow label="Email" value={user.email} />
            <CopyRow label="New password" value={done} mono />
          </div>
        </div>
      ) : (
        <form id="reset-password-form" onSubmit={submit} noValidate className="space-y-4">
          {apiError && <ErrorNotice message={apiError} />}
          <PasswordField
            id="reset-password"
            label="New password"
            value={password}
            onChange={(v) => {
              setPassword(v);
              if (error) setError(null);
            }}
            error={error}
          />
        </form>
      )}
    </Modal>
  );
}

export default function UsersCard({
  users,
  agencyName,
  onConfirm,
  onChanged,
}: {
  users: TeamMember[];
  agencyName: string;
  onConfirm: (spec: ConfirmSpec) => void;
  onChanged: () => void;
}) {
  const [resetting, setResetting] = useState<TeamMember | null>(null);
  const activeAdmins = users.filter((u) => u.is_active && u.role === "agency_admin").length;

  function toggleSpec(user: TeamMember): ConfirmSpec {
    const name = user.full_name || user.email;
    if (user.is_active) {
      const lastAdmin = user.role === "agency_admin" && activeAdmins <= 1;
      return {
        title: `Deactivate ${name}?`,
        icon: UserRoundX,
        tone: "danger",
        confirmLabel: "Deactivate",
        body: (
          <>
            <p>
              They&apos;re signed out straight away and can&apos;t sign in to {agencyName}&apos;s dashboard until
              you reactivate them. Their past activity is kept.
            </p>
            {lastAdmin && (
              <p className="mt-2 font-medium text-danger">
                They&apos;re the agency&apos;s only active admin — nobody at {agencyName} will be able to manage
                billing, packages, settings or the team.
              </p>
            )}
          </>
        ),
        run: async () => {
          await adminApi.setUserActive(user.id, false);
          toast.success(`${name} deactivated`);
          onChanged();
        },
      };
    }
    return {
      title: `Reactivate ${name}?`,
      icon: UserRoundCheck,
      tone: "success",
      confirmLabel: "Reactivate",
      body: <p>They can sign in to {agencyName}&apos;s dashboard again with their existing password.</p>,
      run: async () => {
        await adminApi.setUserActive(user.id, true);
        toast.success(`${name} reactivated`);
        onChanged();
      },
    };
  }

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="px-5 pt-5">
        <CardHeader
          icon={UsersRound}
          title="Dashboard users"
          description="People who sign in to this agency's dashboard"
        />
      </div>
      {users.length === 0 ? (
        <EmptyState
          icon={UsersRound}
          className="py-10"
          title="No dashboard users"
          description="This agency has no logins yet."
        />
      ) : (
        <Table className="sm:[&_table]:min-w-180">
          <THead>
            <TH>User</TH>
            <TH>Role</TH>
            <TH>Last sign-in</TH>
            <TH>Status</TH>
            <TH>
              <span className="sr-only">Actions</span>
            </TH>
          </THead>
          <tbody>
            {users.map((u) => {
              const role = ROLE_LABELS[u.role];
              return (
                <TR key={u.id} className={u.is_active ? undefined : "opacity-70"}>
                  <TD>
                    <div className="flex items-center gap-3">
                      <Avatar name={u.full_name || u.email} />
                      <div className="min-w-0">
                        <p className="max-w-55 truncate font-semibold">{u.full_name || "—"}</p>
                        <p className="max-w-55 truncate text-xs text-muted">{u.email}</p>
                      </div>
                    </div>
                  </TD>
                  <TD>
                    <span className="text-sm font-medium">{role.label}</span>
                    <p className="text-[11px] text-muted">{role.hint}</p>
                  </TD>
                  <TD>
                    {u.last_login_at ? (
                      <span className="whitespace-nowrap text-xs text-muted" title={formatDateTime(u.last_login_at)}>
                        {timeAgo(u.last_login_at)}
                      </span>
                    ) : (
                      <span className="text-xs text-muted">Never</span>
                    )}
                  </TD>
                  <TD>
                    {u.is_active ? (
                      <Badge tone="success" dot>
                        Active
                      </Badge>
                    ) : (
                      <Badge tone="neutral" dot>
                        Deactivated
                      </Badge>
                    )}
                  </TD>
                  <TD className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={KeyRound}
                        onClick={() => setResetting(u)}
                        aria-label={`Reset password for ${u.full_name || u.email}`}
                      >
                        Reset password
                      </Button>
                      <Button
                        size="sm"
                        variant={u.is_active ? "ghost" : "success"}
                        icon={u.is_active ? UserRoundX : UserRoundCheck}
                        onClick={() => onConfirm(toggleSpec(u))}
                        aria-label={`${u.is_active ? "Deactivate" : "Reactivate"} ${u.full_name || u.email}`}
                      >
                        {u.is_active ? "Deactivate" : "Reactivate"}
                      </Button>
                    </div>
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </Table>
      )}
      <ResetPasswordModal user={resetting} onClose={() => setResetting(null)} />
    </Card>
  );
}
