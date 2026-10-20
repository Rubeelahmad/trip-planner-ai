"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import PortalShell from "@/components/portal/PortalShell";
import RichText from "@/components/portal/site/RichText";
import { Spinner } from "@/components/ui";
import { siteApi } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

type Doc = { kind: string; version: number; title: string; body: string; effective_date: string };

/** A platform legal document (Terms, Privacy, billing, acceptable use) at its current version. Platform-controlled. */
export default function LegalDocumentPage() {
  const { kind } = useParams<{ kind: string }>();
  const { t } = useLanguage();
  const [state, setState] = useState<{ kind: string; doc: Doc | null } | null>(null);

  useEffect(() => {
    let off = false;
    siteApi
      .legal(String(kind))
      .then((doc) => !off && setState({ kind: String(kind), doc }))
      .catch(() => !off && setState({ kind: String(kind), doc: null }));
    return () => {
      off = true;
    };
  }, [kind]);

  const current = state && state.kind === String(kind) ? state : null;
  return (
    <PortalShell>
      <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-6">
        {!current ? (
          <div className="flex justify-center py-24">
            <Spinner />
          </div>
        ) : !current.doc ? (
          <p className="text-muted">{t("site.notFoundBody")}</p>
        ) : (
          <>
            <h1 className="site-heading font-display text-4xl tracking-tight">{current.doc.title}</h1>
            <p className="mt-2 text-sm text-muted">{t("site.version").replace("{version}", String(current.doc.version)).replace("{date}", current.doc.effective_date)}</p>
            <RichText text={current.doc.body} className="mt-8 space-y-4 text-sm leading-relaxed" />
          </>
        )}
      </div>
    </PortalShell>
  );
}
