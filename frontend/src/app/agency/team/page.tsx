"use client";

import { useState } from "react";
import { Lock, ShieldCheck, UserPlus, Users, UsersRound } from "lucide-react";
import { Avatar, Badge, EmptyState, ErrorNotice, Button, PageHeader, Table, TD, TH, THead, TR } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { useApi, useMutation } from "@/lib/useApi";
import { agencyApi, type TeamMember } from "@/lib/b2bApi";
import { formatDate, timeAgo } from "@/lib/format";
import { ConfirmModal } from "@/components/agency/manage/shared";
import AddMemberModal, { ROLE_INFO } from "@/components/agency/manage/team/AddMemberModal";

export default function AgencyTeamPage() {
  const { user, isAgencyAdmin } = useDashboard();
  const { data, error, loading, reload, setData } = useApi(() => agencyApi.team(), []);
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState<TeamMember | null>(null);
  const toggle = useMutation(agencyApi.setTeamMemberActive);

  const members = data?.members ?? [];

  function handleAdded(member: TeamMember) {
    setData((prev) => ({ members: [...(prev?.members ?? []), member] }));
    setAdding(false);
  }

  async function confirmToggle() {
    if (!toggling) return;
    const target = toggling;
    const nextActive = !target.is_active;
    const updated = await toggle.run(target.id, nextActive);
    if (!updated) return;
    setData((prev) => ({
      members: (prev?.members ?? []).map((m) => (m.id === updated.id ? updated : m)),
    }));
    setToggling(null);
    toast.success(nextActive ? `${target.full_name || target.email} was reactivated` : `${target.full_name || target.email} was deactivated`);
  }

  return (
    <>
      <PageHeader
        title="Team"
        description="Everyone who can sign in to your Plan To Travel dashboard."
        actions={
          isAgencyAdmin ? (
            <Button icon={UserPlus} onClick={() => setAdding(true)}>
              Add member
            </Button>
          ) : (
            <Button icon={Lock} disabled title="Only your agency admin can add team members">
              Add member
            </Button>
          )
        }
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-2">
        <div className="flex items-start gap-3 rounded-2xl border border-border bg-surface p-4">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <ShieldCheck className="h-4 w-4" />
          </span>
          <div className="text-sm">
            <p className="font-semibold">{ROLE_INFO.agency_admin.label} — {ROLE_INFO.agency_admin.summary}</p>
            <p className="mt-0.5 text-xs text-muted">{ROLE_INFO.agency_admin.detail}</p>
          </div>
        </div>
        <div className="flex items-start gap-3 rounded-2xl border border-border bg-surface p-4">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <Users className="h-4 w-4" />
          </span>
          <div className="text-sm">
            <p className="font-semibold">{ROLE_INFO.agency_agent.label} — {ROLE_INFO.agency_agent.summary}</p>
            <p className="mt-0.5 text-xs text-muted">{ROLE_INFO.agency_agent.detail}</p>
          </div>
        </div>
      </div>

      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="overflow-hidden rounded-2xl border border-border bg-surface" aria-busy="true" aria-label="Loading team">
          <div className="animate-pulse divide-y divide-border">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-4">
                <div className="h-8 w-8 shrink-0 rounded-full bg-foreground/10" />
                <div className="h-3 w-40 rounded bg-foreground/10" />
              </div>
            ))}
          </div>
        </div>
      ) : members.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface">
          <EmptyState
            icon={UsersRound}
            title="It's just you so far"
            description="Add colleagues so they can help manage leads, packages and enquiries."
            action={
              isAgencyAdmin ? (
                <Button icon={UserPlus} onClick={() => setAdding(true)}>
                  Add your first team member
                </Button>
              ) : (
                <p className="text-xs text-muted">Ask your agency admin to add teammates.</p>
              )
            }
          />
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4">
              <ErrorNotice message={error} onRetry={reload} />
            </div>
          )}
          <div className="overflow-hidden rounded-2xl border border-border bg-surface">
            <Table>
              <THead>
                <TH>Member</TH>
                <TH>Role</TH>
                <TH>Status</TH>
                <TH>Last sign-in</TH>
                <TH>Joined</TH>
                {isAgencyAdmin && <TH className="text-right">Actions</TH>}
              </THead>
              <tbody>
                {members.map((member) => {
                  const isSelf = member.id === user.id;
                  const roleInfo = member.role === "agency_admin" ? ROLE_INFO.agency_admin : ROLE_INFO.agency_agent;
                  return (
                    <TR key={member.id}>
                      <TD>
                        <div className="flex items-center gap-2.5">
                          <Avatar name={member.full_name || member.email} />
                          <div className="min-w-0">
                            <p className="flex items-center gap-1.5 truncate text-sm font-semibold">
                              {member.full_name || member.email}
                              {isSelf && (
                                <Badge tone="brand" className="shrink-0">
                                  You
                                </Badge>
                              )}
                            </p>
                            <p className="truncate text-xs text-muted">{member.email}</p>
                          </div>
                        </div>
                      </TD>
                      <TD>
                        <Badge tone={member.role === "agency_admin" ? "brand" : "neutral"}>{roleInfo.label}</Badge>
                      </TD>
                      <TD>
                        <Badge tone={member.is_active ? "success" : "danger"} dot>
                          {member.is_active ? "Active" : "Deactivated"}
                        </Badge>
                      </TD>
                      <TD>
                        {member.last_login_at ? (
                          <span title={formatDate(member.last_login_at)}>{timeAgo(member.last_login_at)}</span>
                        ) : (
                          <span className="text-muted">Never</span>
                        )}
                      </TD>
                      <TD>{formatDate(member.created_at)}</TD>
                      {isAgencyAdmin && (
                        <TD className="text-right">
                          {isSelf ? (
                            <span className="text-xs text-muted">—</span>
                          ) : (
                            <Button
                              variant={member.is_active ? "danger" : "secondary"}
                              size="sm"
                              onClick={() => {
                                toggle.setError(null);
                                setToggling(member);
                              }}
                            >
                              {member.is_active ? "Deactivate" : "Reactivate"}
                            </Button>
                          )}
                        </TD>
                      )}
                    </TR>
                  );
                })}
              </tbody>
            </Table>
          </div>
        </>
      )}

      {adding && <AddMemberModal onClose={() => setAdding(false)} onAdded={handleAdded} />}

      <ConfirmModal
        open={toggling !== null}
        onClose={() => setToggling(null)}
        title={toggling?.is_active ? "Deactivate this team member?" : "Reactivate this team member?"}
        description={toggling ? toggling.full_name || toggling.email : undefined}
        confirmLabel={toggling?.is_active ? "Deactivate" : "Reactivate"}
        confirmVariant={toggling?.is_active ? "danger" : "primary"}
        busy={toggle.busy}
        error={toggle.error}
        onConfirm={confirmToggle}
      >
        {toggling?.is_active ? (
          <p>They&apos;ll be signed out immediately and won&apos;t be able to sign back in until reactivated.</p>
        ) : (
          <p>They&apos;ll be able to sign in again with their existing email and password.</p>
        )}
      </ConfirmModal>
    </>
  );
}
