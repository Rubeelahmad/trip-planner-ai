"use client";

import { Fragment } from "react";
import PortalShell from "@/components/portal/PortalShell";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Renders **bold** markers in policy copy as <strong> — lets translation
 * strings mark emphasis inline without needing a separate key per phrase. */
function B({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={i} className="font-semibold text-foreground">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        )
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-xl font-bold tracking-tight">{title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted">{children}</div>
    </section>
  );
}

export default function RefundPolicyPage() {
  const { t } = useLanguage();

  return (
    <PortalShell>
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <p className="text-sm font-semibold text-brand">{t("authPages.refundPolicy.legalLabel")}</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{t("authPages.refundPolicy.title")}</h1>
        <p className="mt-3 text-sm text-muted">
          {t("authPages.refundPolicy.lastUpdatedPrefix")} {t("authPages.refundPolicy.lastUpdatedValue")}
        </p>

        <p className="mt-6 text-sm leading-relaxed text-muted">{t("authPages.refundPolicy.intro")}</p>

        <Section title={t("authPages.refundPolicy.section1Title")}>
          <p><B text={t("authPages.refundPolicy.section1Para1")} /></p>
          <p>{t("authPages.refundPolicy.section1Para2")}</p>
          <p><B text={t("authPages.refundPolicy.section1Para3")} /></p>
        </Section>

        <Section title={t("authPages.refundPolicy.section2Title")}>
          <p>{t("authPages.refundPolicy.section2Para1")}</p>
          <p>{t("authPages.refundPolicy.section2Para2")}</p>
        </Section>

        <Section title={t("authPages.refundPolicy.section3Title")}>
          <p>{t("authPages.refundPolicy.section3Para1")}</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><B text={t("authPages.refundPolicy.section3Item1")} /></li>
            <li><B text={t("authPages.refundPolicy.section3Item2")} /></li>
          </ul>
          <p><B text={t("authPages.refundPolicy.section3Para2")} /></p>
          <p><B text={t("authPages.refundPolicy.section3Para3")} /></p>
        </Section>

        <Section title={t("authPages.refundPolicy.section4Title")}>
          <p>{t("authPages.refundPolicy.section4Para1")}</p>
          <p>{t("authPages.refundPolicy.section4Para2")}</p>
        </Section>

        <Section title={t("authPages.refundPolicy.section5Title")}>
          <p>{t("authPages.refundPolicy.section5Para1")}</p>
        </Section>

        <Section title={t("authPages.refundPolicy.section6Title")}>
          <p>{t("authPages.refundPolicy.section6Para1")}</p>
        </Section>

        <Section title={t("authPages.refundPolicy.section7Title")}>
          <p>
            {t("authPages.refundPolicy.section7Prefix")}{" "}
            <a href="mailto:admin@plantotravel.co" className="font-semibold text-brand hover:underline">
              admin@plantotravel.co
            </a>
            .
          </p>
        </Section>
      </div>
    </PortalShell>
  );
}
