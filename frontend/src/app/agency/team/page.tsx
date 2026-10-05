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
import AddMemberModal, { getRoleInfo } from "@/components/agency/manage/team/AddMemberModal";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export default function AgencyTeamPage() {
  const { t } = useLanguage();
  const ROLE_INFO = getRoleInfo(t);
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
    const name = target.full_name || target.email;
    toast.success(
      nextActive
        ? t("team.reactivatedToast").replace("{name}", name)
        : t("team.deactivatedToast").replace("{name}", name)
    );
  }

  return (
    <>
      <PageHeader
        title={t("team.title")}
        description={t("team.description")}
        actions={
          isAgencyAdmin ? (
            <Button icon={UserPlus} onClick={() => setAdding(true)}>
              {t("team.addMember")}
            </Button>
          ) : (
            <Button icon={Lock} disabled title={t("team.addMemberAdminOnly")}>
              {t("team.addMember")}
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
        <div className="overflow-hidden rounded-2xl border border-border bg-surface" aria-busy="true" aria-label={t("team.loadingAriaLabel")}>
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
            title={t("team.emptyTitle")}
            description={t("team.emptyDesc")}
            action={
              isAgencyAdmin ? (
                <Button icon={UserPlus} onClick={() => setAdding(true)}>
                  {t("team.addFirstMember")}
                </Button>
              ) : (
                <p className="text-xs text-muted">{t("team.askAdminToAddTeammates")}</p>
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
                <TH>{t("team.colMember")}</TH>
                <TH>{t("team.colRole")}</TH>
                <TH>{t("team.colStatus")}</TH>
                <TH>{t("team.colLastSignIn")}</TH>
                <TH>{t("team.colJoined")}</TH>
                {isAgencyAdmin && <TH className="text-right">{t("team.colActions")}</TH>}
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
                                  {t("team.youBadge")}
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
                          {member.is_active ? t("team.statusActive") : t("team.statusDeactivated")}
                        </Badge>
                      </TD>
                      <TD>
                        {member.last_login_at ? (
                          <span title={formatDate(member.last_login_at)}>{timeAgo(member.last_login_at)}</span>
                        ) : (
                          <span className="text-muted">{t("team.never")}</span>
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
                              {member.is_active ? t("team.deactivate") : t("team.reactivate")}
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
        title={toggling?.is_active ? t("team.confirmDeactivateTitle") : t("team.confirmReactivateTitle")}
        description={toggling ? toggling.full_name || toggling.email : undefined}
        confirmLabel={toggling?.is_active ? t("team.deactivate") : t("team.reactivate")}
        confirmVariant={toggling?.is_active ? "danger" : "primary"}
        busy={toggle.busy}
        error={toggle.error}
        onConfirm={confirmToggle}
      >
        {toggling?.is_active ? (
          <p>{t("team.deactivateWarning")}</p>
        ) : (
          <p>{t("team.reactivateInfo")}</p>
        )}
      </ConfirmModal>
    </>
  );
}
