"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Building2,
  CalendarClock,
  CircleCheck,
  Cpu,
  Globe,
  Hotel,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Network,
  type LucideIcon,
} from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import HeroScene from "@/components/portal/HeroScene";
import DemoRequestModal from "@/components/portal/marketing/DemoRequestModal";
import Reveal from "@/components/portal/marketing/Reveal";
import { Section, SectionHeading } from "@/components/portal/marketing/LandingSections";
import { useDocumentTitle } from "@/components/portal/marketing/hooks";
import { emailError, normalizeEmail } from "@/components/portal/marketing/validation";
import { Button, ErrorNotice, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { publicApi } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { PLATFORM_EMAIL, PLATFORM_PHONE } from "@/lib/platformContact";

const BUSINESS_TYPES = ["travel_agency", "independent_advisor", "travel_management_company", "travel_technology", "other"];
const INTERESTS = [
  "ai_travel_planner",
  "ai_sales_agent",
  "whatsapp_automation",
  "agency_website",
  "flight_hotel_booking",
  "complete_platform",
  "custom_automation",
];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const CARDS: { icon: LucideIcon; key: string }[] = [
  { icon: Cpu, key: "Ai" },
  { icon: MessageCircle, key: "Sales" },
  { icon: Globe, key: "Sites" },
  { icon: Hotel, key: "Booking" },
  { icon: Building2, key: "Ops" },
  { icon: Network, key: "Agents" },
];

export default function ContactPageClient() {
  const { t } = useLanguage();
  useDocumentTitle(t("contactPage.documentTitle"));
  const [demoOpen, setDemoOpen] = useState(false);

  return (
    <PortalShell>
      <Hero onDemo={() => setDemoOpen(true)} />
      <What />
      <Who />
      <Agencies onDemo={() => setDemoOpen(true)} />
      <ContactForm onDemo={() => setDemoOpen(true)} />
      {demoOpen && <DemoRequestModal onClose={() => setDemoOpen(false)} />}
    </PortalShell>
  );
}

function Hero({ onDemo }: { onDemo: () => void }) {
  const { t } = useLanguage();
  return (
    <section className="relative overflow-hidden text-white" aria-labelledby="contact-hero">
      <HeroScene scene="city" shade="left" />
      <div className="relative mx-auto max-w-4xl px-5 pb-20 pt-16 text-center sm:px-6 sm:pb-28 sm:pt-24">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-white/80">{t("contactPage.heroEyebrow")}</p>
        <h1 id="contact-hero" className="font-display mt-4 text-4xl leading-tight sm:text-5xl">{t("contactPage.heroTitle")}</h1>
        <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-white/85 sm:text-lg">{t("contactPage.heroBody")}</p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={onDemo}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-white px-6 text-sm font-semibold text-[#1a1424] shadow-md transition hover:bg-white/90"
          >
            <CalendarClock className="h-4 w-4" aria-hidden />
            {t("contactPage.ctaDemo")}
          </button>
          <a
            href="#message"
            className="inline-flex h-12 items-center justify-center rounded-xl border-2 border-white/60 px-6 text-sm font-semibold text-white transition hover:bg-white hover:text-[#1a1424]"
          >
            {t("contactPage.ctaContact")}
          </a>
        </div>
      </div>
    </section>
  );
}

function What() {
  const { t } = useLanguage();
  return (
    <Section id="what" labelledBy="what-heading">
      <SectionHeading id="what-heading" eyebrow={t("contactPage.whatEyebrow")} title={t("contactPage.whatTitle")} description={t("contactPage.whatDescription")} />
      <div className="mx-auto mt-10 grid max-w-6xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {CARDS.map(({ icon: Icon, key }, i) => (
          <Reveal key={key} delay={i * 60}>
            <article className="h-full rounded-2xl border border-border bg-surface p-6 shadow-sm">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand">
                <Icon className="h-5 w-5" aria-hidden />
              </span>
              <h3 className="mt-4 text-base font-bold">{t(`contactPage.card${key}Title`)}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{t(`contactPage.card${key}Body`)}</p>
            </article>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}

function Who() {
  const { t } = useLanguage();
  const items = ["whoAgencies", "whoAdvisors", "whoCompanies", "whoTech", "whoAi"];
  return (
    <Section id="who" labelledBy="who-heading" className="bg-surface/50">
      <SectionHeading id="who-heading" eyebrow={t("contactPage.whoEyebrow")} title={t("contactPage.whoTitle")} />
      <ul className="mx-auto mt-8 flex max-w-4xl flex-wrap justify-center gap-3">
        {items.map((k) => (
          <li key={k} className="rounded-full border border-border bg-surface px-5 py-2.5 text-sm font-semibold shadow-sm">
            {t(`contactPage.${k}`)}
          </li>
        ))}
      </ul>
      <div className="mt-8 text-center">
        <Link href="/for-agencies" className="inline-flex items-center gap-2 text-sm font-semibold text-brand hover:underline hover:underline-offset-4">
          {t("contactPage.whoCta")}
          <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
        </Link>
      </div>
    </Section>
  );
}

function Agencies({ onDemo }: { onDemo: () => void }) {
  const { t } = useLanguage();
  return (
    <Section id="agencies" labelledBy="agencies-heading" className="bg-surface/50">
      <SectionHeading id="agencies-heading" eyebrow={t("contactPage.agencyEyebrow")} title={t("contactPage.agencyTitle")} description={t("contactPage.agencyIntro")} />
      <div className="mx-auto mt-10 grid max-w-6xl gap-6 lg:grid-cols-2">
        <Reveal>
          <ul className="space-y-3">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <li key={n} className="flex items-start gap-3 text-sm leading-relaxed">
                <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-brand" aria-hidden />
                {t(`contactPage.agencyCap${n}`)}
              </li>
            ))}
          </ul>
        </Reveal>
        <Reveal delay={100}>
          <div className="rounded-3xl border border-brand/20 bg-brand/5 p-6 sm:p-8">
            <h3 className="font-display text-xl">{t("contactPage.stepsTitle")}</h3>
            <ol className="mt-4 space-y-3">
              {[1, 2, 3, 4, 5].map((n) => (
                <li key={n} className="flex items-start gap-3 text-sm leading-relaxed">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-brand-foreground">{n}</span>
                  {t(`contactPage.step${n}`)}
                </li>
              ))}
            </ol>
            <Button className="mt-6" onClick={onDemo}>
              {t("contactPage.agencyCta")}
            </Button>
          </div>
        </Reveal>
      </div>
    </Section>
  );
}

interface FormState {
  name: string;
  email: string;
  company: string;
  phone: string;
  type: string;
  interest: string;
  message: string;
  website: string; // honeypot, hidden from people
}
const EMPTY: FormState = { name: "", email: "", company: "", phone: "", type: "", interest: "", message: "", website: "" };

function ContactForm({ onDemo }: { onDemo: () => void }) {
  const { t } = useLanguage();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<"name" | "email" | "message", string>>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const set = (k: keyof FormState, v: string) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (k in errors) setErrors((e) => ({ ...e, [k]: undefined }));
  };

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const next = {
      name: form.name.trim().length < 2 ? t("contactPage.errName") : undefined,
      email: emailError(t, form.email) ? t("contactPage.errEmail") : undefined,
      message: form.message.trim().length < 10 ? t("contactPage.errMessage") : undefined,
    };
    setErrors(next);
    setApiError(null);
    const first = (["name", "email", "message"] as const).find((k) => next[k]);
    if (first) {
      document.getElementById(`contact-${first}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      await publicApi.sendContactMessage({
        name: form.name.trim(),
        email: normalizeEmail(form.email),
        company: form.company.trim() || null,
        phone: form.phone.trim() || null,
        business_type: form.type || null,
        interest: form.interest || null,
        message: form.message.trim(),
        website: form.website || null,
      });
      setSent(true);
      toast.success(t("contactPage.sentTitle"));
    } catch {
      setApiError(t("contactPage.errSend"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="message" labelledBy="contact-heading">
      <SectionHeading id="contact-heading" eyebrow={t("contactPage.contactEyebrow")} title={t("contactPage.contactTitle")} description={t("contactPage.contactBody")} />
      <div className="mx-auto mt-10 grid max-w-6xl gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="space-y-4">
          <a href={`mailto:${PLATFORM_EMAIL}`} className="flex items-center gap-4 rounded-2xl border border-border bg-surface p-4 shadow-sm transition hover:border-brand/40">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand"><Mail className="h-5 w-5" aria-hidden /></span>
            <span>
              <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-muted">{t("contactPage.emailLabel")}</span>
              <span className="block break-all text-sm font-semibold">{PLATFORM_EMAIL}</span>
            </span>
          </a>
          {PLATFORM_PHONE && (
            <a href={`tel:${PLATFORM_PHONE.replace(/\s/g, "")}`} className="flex items-center gap-4 rounded-2xl border border-border bg-surface p-4 shadow-sm transition hover:border-brand/40">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand"><Phone className="h-5 w-5" aria-hidden /></span>
              <span>
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-muted">{t("contactPage.phoneLabel")}</span>
                <span dir="ltr" className="block text-sm font-semibold">{PLATFORM_PHONE}</span>
              </span>
            </a>
          )}
          <div className="flex items-center gap-4 rounded-2xl border border-border bg-surface p-4 shadow-sm">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand"><MapPin className="h-5 w-5" aria-hidden /></span>
            <span>
              <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-muted">{t("contactPage.locationLabel")}</span>
              <span className="block text-sm font-semibold">{t("portal.location")}</span>
            </span>
          </div>
          <div id="demo" className="scroll-mt-28 rounded-2xl border border-brand/20 bg-brand/5 p-5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand text-brand-foreground"><Bot className="h-5 w-5" aria-hidden /></span>
            <h3 className="font-display mt-3 text-lg">{t("contactPage.demoTitle")}</h3>
            <p className="mt-1 text-sm text-muted">{t("contactPage.demoBody")}</p>
            <Button className="mt-4" onClick={onDemo}>{t("contactPage.ctaDemo")}</Button>
          </div>
        </div>

        <div className="rounded-3xl border border-border bg-surface p-6 shadow-sm sm:p-8">
          {sent ? (
            <div role="status" className="py-8 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand/10 text-brand"><CircleCheck className="h-6 w-6" aria-hidden /></span>
              <h3 className="font-display mt-4 text-2xl">{t("contactPage.sentTitle")}</h3>
              <p className="mt-2 text-sm text-muted">{t("contactPage.sentBody")}</p>
            </div>
          ) : (
            <form onSubmit={onSubmit} noValidate className="space-y-4">
              {apiError && <div role="alert"><ErrorNotice message={apiError} /></div>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t("contactPage.formName")} htmlFor="contact-name" error={errors.name}>
                  <Input id="contact-name" autoComplete="name" value={form.name} onChange={(e) => set("name", e.target.value)} error={errors.name} maxLength={120} disabled={busy} />
                </Field>
                <Field label={t("contactPage.formEmail")} htmlFor="contact-email" error={errors.email}>
                  <Input id="contact-email" type="email" inputMode="email" autoComplete="email" value={form.email} onChange={(e) => set("email", e.target.value)} error={errors.email} disabled={busy} />
                </Field>
                <Field label={t("contactPage.formCompany")} htmlFor="contact-company">
                  <Input id="contact-company" autoComplete="organization" value={form.company} onChange={(e) => set("company", e.target.value)} maxLength={120} disabled={busy} />
                </Field>
                <Field label={t("contactPage.formPhone")} htmlFor="contact-phone">
                  <Input id="contact-phone" type="tel" autoComplete="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} maxLength={40} disabled={busy} />
                </Field>
                <Field label={t("contactPage.formType")} htmlFor="contact-type">
                  <Select id="contact-type" value={form.type} onChange={(e) => set("type", e.target.value)} disabled={busy}>
                    <option value="">{t("contactPage.formChoose")}</option>
                    {BUSINESS_TYPES.map((v) => <option key={v} value={v}>{t(`contactPage.type${cap(v)}`)}</option>)}
                  </Select>
                </Field>
                <Field label={t("contactPage.formInterest")} htmlFor="contact-interest">
                  <Select id="contact-interest" value={form.interest} onChange={(e) => set("interest", e.target.value)} disabled={busy}>
                    <option value="">{t("contactPage.formChoose")}</option>
                    {INTERESTS.map((v) => <option key={v} value={v}>{t(`contactPage.interest${cap(v)}`)}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label={t("contactPage.formMessage")} htmlFor="contact-message" error={errors.message}>
                <Textarea id="contact-message" value={form.message} onChange={(e) => set("message", e.target.value)} error={errors.message} maxLength={3000} rows={5} disabled={busy} />
              </Field>
              {/* Honeypot: invisible to people and to screen readers, irresistible to form-filling bots. */}
              <div aria-hidden className="absolute -start-[9999px] h-0 w-0 overflow-hidden">
                <label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set("website", e.target.value)} /></label>
              </div>
              <Button type="submit" size="lg" loading={busy} className="w-full sm:w-auto">
                {busy ? t("contactPage.formSending") : t("contactPage.formSend")}
              </Button>
            </form>
          )}
        </div>
      </div>
    </Section>
  );
}
