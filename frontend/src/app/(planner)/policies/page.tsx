"use client";

import Link from "next/link";
import PortalShell from "@/components/portal/PortalShell";
import { useSite } from "@/components/portal/SiteProvider";
import { useTenant } from "@/components/portal/TenantProvider";
import RichText from "@/components/portal/site/RichText";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** The agency's own policies (from its approved fields) next to the platform's documents, which it can't change. */
export default function PoliciesPage() {
  const { site, customized } = useSite();
  const tenant = useTenant();
  const { t } = useLanguage();
  const pol = customized ? site?.config?.policies : null;
  const sections = pol
    ? ([["cancellation", pol.cancellation], ["bookingConditions", pol.booking_conditions], ["termsAddendum", pol.terms_addendum], ["privacyNotice", pol.privacy_notice]] as const).filter(([, text]) => text)
    : [];
  const legal = site?.legal;
  return (
    <PortalShell>
      <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-6">
        <h1 className="site-heading font-display text-4xl tracking-tight">{t("site.policies")}</h1>
        <p className="mt-3 text-muted">{t("site.policiesIntro")}</p>
        {sections.length === 0 && <p className="mt-8 rounded-2xl border border-border bg-surface p-5 text-sm text-muted">{t("site.noPolicies")}</p>}
        {sections.map(([key, text]) => (
          <section key={key} className="mt-10">
            <h2 className="site-heading text-2xl font-semibold">{t(`site.${key}`)}</h2>
            <RichText text={text} className="mt-3 space-y-3 text-sm leading-relaxed text-muted" />
          </section>
        ))}
        {pol?.privacy_contact && (
          <p className="mt-8 text-sm">
            <span className="font-semibold">{t("site.privacyContact")}:</span> {pol.privacy_contact}
          </p>
        )}
        {legal && (
          <section className="mt-12 border-t border-border pt-8">
            <h2 className="site-heading text-2xl font-semibold">{t("site.platformDocs")}</h2>
            <ul className="mt-4 space-y-2 text-sm">
              {legal.links.map((l) => (
                <li key={l.kind}>
                  <Link href={tenant.href(l.href)} className="font-medium text-brand hover:underline">
                    {l.label}
                  </Link>
                  {l.version && l.effective_date && <span className="ms-2 text-muted">{t("site.version").replace("{version}", String(l.version)).replace("{date}", l.effective_date)}</span>}
                </li>
              ))}
            </ul>
            <h3 className="mt-8 font-semibold">{t("site.responsibilityTitle")}</h3>
            <p className="mt-1 text-sm text-muted">{legal.responsibility}</p>
            <h3 className="mt-6 font-semibold">{t("site.supplierTitle")}</h3>
            <p className="mt-1 text-sm text-muted">{legal.supplier_notice}</p>
          </section>
        )}
      </div>
    </PortalShell>
  );
}
