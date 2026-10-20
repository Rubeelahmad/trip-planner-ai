"use client";

import Link from "next/link";
import { LogoIcon } from "@/components/Logo";
import { useSite } from "@/components/portal/SiteProvider";
import { useTenant } from "@/components/portal/TenantProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/**
 * The part of an agency's footer the agency cannot change: the platform's legal documents (with their versions),
 * the "who is responsible for what" statement, the supplier fare-rules notice and the Plan To Travel credit. It reads
 * the server-built `legal` block, never the agency's configuration, so no footer or navigation setting can remove it.
 */
export default function LegalBlock() {
  const { site } = useSite();
  const { href } = useTenant();
  const { t } = useLanguage();
  const legal = site?.legal;
  return (
    <div className="border-t border-border/60">
      <div className="mx-auto max-w-7xl space-y-4 px-5 py-6 text-xs leading-relaxed text-muted sm:px-6">
        {legal && (
          <div className="grid gap-4 md:grid-cols-2">
            <p>
              <span className="block font-semibold text-foreground/80">{t("site.responsibilityTitle")}</span>
              {legal.responsibility}
            </p>
            <p>
              <span className="block font-semibold text-foreground/80">{t("site.supplierTitle")}</span>
              {legal.supplier_notice}
            </p>
          </div>
        )}
        <nav aria-label={t("site.legalNav")} className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link href={href("/policies")} className="font-medium hover:text-foreground">{t("site.agencyPolicies")}</Link>
          {(legal?.links ?? []).map((l) => (
            <Link key={l.kind} href={href(l.href)} className="hover:text-foreground">{l.label}</Link>
          ))}
          {!legal && (
            <>
              <Link href="/privacy" className="hover:text-foreground">{t("portal.linkPrivacyPolicy")}</Link>
              <Link href="/refund-policy" className="hover:text-foreground">{t("portal.linkRefundPolicy")}</Link>
            </>
          )}
          <Link href="/for-agencies" target="_blank" rel="noreferrer" className="ms-auto inline-flex items-center gap-1.5 hover:text-foreground">
            <LogoIcon className="h-4 w-4" />
            {t("site.poweredBy")} <span className="font-semibold">{legal?.powered_by ?? "Plan To Travel"}</span>
          </Link>
        </nav>
      </div>
    </div>
  );
}
