"use client";

import { useState } from "react";
import { CheckCircle2, MessageCircle, Settings2, Sparkles, UserRoundCheck, Users } from "lucide-react";
import { Button, Card, Drawer, ErrorNotice, Notice, PageHeader, Skeleton } from "@/components/ui";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import WhatsAppSection from "@/components/agency/manage/settings/WhatsAppSection";
import { WhatsAppInbox } from "@/components/agency/whatsapp/WhatsAppInbox";
import { agencyApi } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** WhatsApp leads. The integration lives here, next to the conversations it feeds: with no number connected the whole page is the
 * setup (what you get, and a button to ask the Plan To Travel team to connect it); once connected, a bar above the inbox opens the
 * integration settings (test message, follow-up template, ask for a change). */
export default function WhatsAppLeadsPage() {
  const { t } = useLanguage();
  const { isAgencyAdmin } = useDashboard();
  const status = useApi(() => agencyApi.whatsapp.get(), []);
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (status.error && !status.data) {
    return <ErrorNotice message={status.error} onRetry={status.reload} />;
  }
  if (!status.data) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const channel = status.data.channel;

  if (!channel) {
    const benefits = [
      { icon: Sparkles, text: t("waIntegration.benefit1") },
      { icon: UserRoundCheck, text: t("waIntegration.benefit2") },
      { icon: Users, text: t("waIntegration.benefit3") },
    ];
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title={t("waIntegration.setupTitle")} description={t("waIntegration.setupBody")} />
        <Card>
          <ul className="grid gap-3 sm:grid-cols-3">
            {benefits.map((b) => (
              <li key={b.text} className="flex items-start gap-3 rounded-2xl border border-border bg-surface p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand"><b.icon className="h-[18px] w-[18px]" aria-hidden /></span>
                <span className="text-sm leading-snug">{b.text}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <Notice tone="info" icon={MessageCircle} title={t("waIntegration.howTitle")}>
              {t("waIntegration.howBody")}
            </Notice>
          </div>
        </Card>
        <WhatsAppSection canManage={isAgencyAdmin} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-success/25 bg-success/8 px-4 py-2.5">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
          {t("waIntegration.connectedBar")}
          {channel.display_phone_number && <span className="font-normal text-muted" dir="ltr">· {channel.display_phone_number}</span>}
        </p>
        <Button size="sm" variant="secondary" icon={Settings2} onClick={() => setSettingsOpen(true)}>
          {t("waIntegration.settingsButton")}
        </Button>
      </div>
      <WhatsAppInbox heightClassName="h-[calc(100dvh-10.5rem)]" />
      <Drawer open={settingsOpen} onClose={() => { setSettingsOpen(false); status.reload(); }} title={t("waIntegration.drawerTitle")} subtitle={t("waIntegration.drawerSubtitle")}>
        <WhatsAppSection canManage={isAgencyAdmin} />
      </Drawer>
    </div>
  );
}
