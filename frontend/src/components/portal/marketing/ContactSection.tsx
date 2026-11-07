"use client";

import { useState, useSyncExternalStore } from "react";
import { CalendarClock, Mail, MapPin, Phone } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Section, SectionHeading } from "@/components/portal/marketing/LandingSections";
import DemoRequestModal from "@/components/portal/marketing/DemoRequestModal";
import Reveal from "@/components/portal/marketing/Reveal";
import { useTenant } from "@/components/portal/TenantProvider";
import { Button } from "@/components/ui";
import { PLATFORM_EMAIL, PLATFORM_PHONE } from "@/lib/platformContact";
import { isMainSiteHost } from "@/lib/siteUrl";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

function ContactCard({ icon: Icon, label, value, href }: { icon: LucideIcon; label: string; value: React.ReactNode; href?: string }) {
  const body = (
    <>
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-muted">{label}</span>
        <span className="mt-0.5 block break-words text-sm font-semibold">{value}</span>
      </span>
    </>
  );
  const cls = "flex items-center gap-4 rounded-2xl border border-border bg-surface p-4 shadow-sm";
  return href ? (
    <a href={href} className={`${cls} transition hover:border-brand/40`}>{body}</a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

const noSubscription = () => () => {};
/** The current host, read without an effect: empty on the server, so the section only appears once the browser has confirmed it. */
function useHostname(): string {
  return useSyncExternalStore(noSubscription, () => window.location.hostname, () => "");
}

/** Contact details and a demo booking: the platform's own, so it appears on the main website only. It renders nothing when an
 * agency tenant is resolved or the page is served from any host other than the platform's (an agency's custom domain); the
 * agency's own contact details show in its footer instead. */
export default function ContactSection() {
  const tenant = useTenant();
  const { t } = useLanguage();
  const [demoOpen, setDemoOpen] = useState(false);
  const hostname = useHostname();
  if (tenant.loading || tenant.agency || !isMainSiteHost(hostname)) return null;

  return (
    <Section id="contact" labelledBy="contact-heading" className="bg-surface/50">
      <SectionHeading id="contact-heading" eyebrow={t("forAgencies.contact.eyebrow")} title={t("forAgencies.contact.title")} description={t("forAgencies.contact.description")} />

      <div className="mt-10 grid gap-4 lg:mt-14 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:gap-6">
        <Reveal className="grid gap-3">
          <ContactCard icon={Mail} label={t("forAgencies.contact.email")} value={PLATFORM_EMAIL} href={`mailto:${PLATFORM_EMAIL}`} />
          {PLATFORM_PHONE && (
            <ContactCard icon={Phone} label={t("forAgencies.contact.phone")} value={<span dir="ltr">{PLATFORM_PHONE}</span>} href={`tel:${PLATFORM_PHONE.replace(/\s/g, "")}`} />
          )}
          <ContactCard icon={MapPin} label={t("forAgencies.contact.location")} value={t("portal.location")} />
        </Reveal>

        <Reveal delay={100} className="flex flex-col justify-center rounded-3xl border border-brand/20 bg-brand/5 p-6 sm:p-8">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand text-brand-foreground">
            <CalendarClock className="h-6 w-6" aria-hidden />
          </span>
          <h3 className="font-display mt-4 text-2xl">{t("forAgencies.contact.demoTitle")}</h3>
          <p className="mt-2 text-sm leading-relaxed text-muted">{t("forAgencies.contact.demoBody")}</p>
          <Button className="mt-5 self-start" onClick={() => setDemoOpen(true)}>
            {t("forAgencies.contact.demoCta")}
          </Button>
        </Reveal>
      </div>

      {demoOpen && <DemoRequestModal onClose={() => setDemoOpen(false)} />}
    </Section>
  );
}
