"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import PortalShell from "@/components/portal/PortalShell";
import { useSite } from "@/components/portal/SiteProvider";
import { useTenant } from "@/components/portal/TenantProvider";
import SectionRenderer from "@/components/portal/site/SectionRenderer";
import { Spinner } from "@/components/ui";
import { siteApi, type SiteCustomPage } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useSiteSeo } from "@/lib/siteSeo";

/** An agency's own page (About, Contact, Terms of trip…). Only live, published pages exist for visitors. */
export default function CustomPage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params.slug ?? "").toLowerCase();
  const tenant = useTenant();
  const { previewToken, loading: siteLoading } = useSite();
  const { t } = useLanguage();
  const [state, setState] = useState<{ slug: string; page: SiteCustomPage | null } | null>(null);

  useEffect(() => {
    if (tenant.loading || siteLoading) return;
    let off = false;
    siteApi
      .publicPage(slug, previewToken)
      .then((r) => !off && setState({ slug, page: r.page }))
      .catch(() => !off && setState({ slug, page: null }));
    return () => {
      off = true;
    };
  }, [slug, previewToken, tenant.loading, siteLoading]);

  const current = state && state.slug === slug ? state : null;
  const page = current?.page ?? null;
  useSiteSeo(page ? { title: page.browser_title || page.title, description: page.seo_description, ogImage: page.og_image, noindex: page.noindex } : null);

  return (
    <PortalShell>
      {!current ? (
        <div className="flex flex-1 items-center justify-center py-24">
          <Spinner />
        </div>
      ) : !page ? (
        <div className="mx-auto max-w-lg px-6 py-24 text-center">
          <h1 className="font-display text-3xl">{t("site.notFoundTitle")}</h1>
          <p className="mt-3 text-muted">{t("site.notFoundBody")}</p>
          <Link href={tenant.href("/")} className="mt-6 inline-block font-semibold text-brand">
            {t("site.backHome")}
          </Link>
        </div>
      ) : (
        <>
          <div className="mx-auto w-full px-5 pt-12 sm:px-6" style={{ maxWidth: "var(--site-width, 1280px)" }}>
            <h1 className="site-heading font-display text-4xl tracking-tight sm:text-5xl" style={{ color: "var(--site-heading, inherit)" }}>
              {page.title}
            </h1>
          </div>
          <SectionRenderer sections={page.sections} />
        </>
      )}
    </PortalShell>
  );
}
