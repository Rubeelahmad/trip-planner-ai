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

export default function PrivacyPolicyPage() {
  const { t } = useLanguage();

  return (
    <PortalShell>
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <p className="text-sm font-semibold text-brand">{t("authPages.privacy.legalLabel")}</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{t("authPages.privacy.title")}</h1>
        <p className="mt-3 text-sm text-muted">
          {t("authPages.privacy.lastUpdatedPrefix")} {t("authPages.privacy.lastUpdatedValue")}
        </p>

        <p className="mt-6 text-sm leading-relaxed text-muted">{t("authPages.privacy.intro")}</p>

        <Section title={t("authPages.privacy.section1Title")}>
          <p>
            <strong className="text-foreground">{t("authPages.privacy.section1Label1")}</strong>{" "}
            <B text={t("authPages.privacy.section1Body1")} />
          </p>
          <p>
            <strong className="text-foreground">{t("authPages.privacy.section1Label2")}</strong>{" "}
            <B text={t("authPages.privacy.section1Body2")} />
          </p>
          <p>
            <strong className="text-foreground">{t("authPages.privacy.section1Label3")}</strong>{" "}
            <B text={t("authPages.privacy.section1Body3")} />
          </p>
          <p>
            <strong className="text-foreground">{t("authPages.privacy.section1Label4")}</strong>{" "}
            <B text={t("authPages.privacy.section1Body4")} />
          </p>
        </Section>

        <Section title={t("authPages.privacy.section2Title")}>
          <p>{t("authPages.privacy.section2Intro")}</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>{t("authPages.privacy.section2Item1")}</li>
            <li>{t("authPages.privacy.section2Item2")}</li>
            <li>{t("authPages.privacy.section2Item3")}</li>
            <li>{t("authPages.privacy.section2Item4")}</li>
            <li>{t("authPages.privacy.section2Item5")}</li>
            <li>{t("authPages.privacy.section2Item6")}</li>
          </ul>
        </Section>

        <Section title={t("authPages.privacy.section3Title")}>
          <p><B text={t("authPages.privacy.section3Para1")} /></p>
          <p><B text={t("authPages.privacy.section3Para2")} /></p>
          <p><B text={t("authPages.privacy.section3Para3")} /></p>
        </Section>

        <Section title={t("authPages.privacy.section4Title")}>
          <p><B text={t("authPages.privacy.section4Para1")} /></p>
        </Section>

        <Section title={t("authPages.privacy.section5Title")}>
          <p>{t("authPages.privacy.section5Para1")}</p>
          <p>{t("authPages.privacy.section5Para2")}</p>
        </Section>

        <Section title={t("authPages.privacy.section6Title")}>
          <p>{t("authPages.privacy.section6Para1")}</p>
        </Section>

        <Section title={t("authPages.privacy.section7Title")}>
          <p>{t("authPages.privacy.section7Para1")}</p>
        </Section>

        <Section title={t("authPages.privacy.section8Title")}>
          <p>{t("authPages.privacy.section8Para1")}</p>
        </Section>

        <Section title={t("authPages.privacy.section9Title")}>
          <p>
            {t("authPages.privacy.section9Prefix")}{" "}
            <a href="mailto:privacy@plantotravel.com" className="font-semibold text-brand hover:underline">
              privacy@plantotravel.com
            </a>
            .
          </p>
        </Section>
      </div>
    </PortalShell>
  );
}
