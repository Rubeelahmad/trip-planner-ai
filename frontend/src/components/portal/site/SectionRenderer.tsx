"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BedDouble, BadgeCheck, Clock, Globe, Headset, Heart, MapPin, MessageCircle, Phone, Plane, ShieldCheck, Sparkles, Star, Users, Wallet, type LucideIcon } from "lucide-react";
import PackageCard from "@/components/portal/search/PackageCard";
import RichText from "@/components/portal/site/RichText";
import { useTenant } from "@/components/portal/TenantProvider";
import { publicApi, type PublicPackage, type SiteSection } from "@/lib/b2bApi";
import { safeHref } from "@/lib/siteTheme";

const ICONS: Record<string, LucideIcon> = {
  shield: ShieldCheck, star: Star, heart: Heart, globe: Globe, clock: Clock, phone: Phone, map: MapPin, plane: Plane,
  bed: BedDouble, sparkles: Sparkles, users: Users, badge: BadgeCheck, headset: Headset, wallet: Wallet,
};

type Props = Record<string, unknown> & { items?: Array<Record<string, string>> };
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const n = (v: unknown, d: number): number => (typeof v === "number" ? v : d);

function useLink() {
  const tenant = useTenant();
  return (url: string) => {
    const u = safeHref(url);
    return u.startsWith("/") ? tenant.href(u) : u;
  };
}

function A({ href, children, className, style }: { href: string; children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  const link = useLink();
  const h = link(href);
  if (h.startsWith("/")) return <Link href={h} className={className} style={style}>{children}</Link>;
  const external = /^https:/i.test(h);
  return <a href={h} className={className} style={style} {...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}>{children}</a>;
}

const BUTTON = "inline-flex h-11 items-center justify-center rounded-[var(--site-radius,12px)] px-5 text-sm font-semibold transition hover:opacity-90";
function Primary({ href, label }: { href: string; label: string }) {
  if (!label || !href) return null;
  return <A href={href} className={BUTTON} style={{ background: "var(--site-button-bg, var(--brand))", color: "var(--brand-foreground)" }}>{label}</A>;
}
function Secondary({ href, label, onDark }: { href: string; label: string; onDark?: boolean }) {
  if (!label || !href) return null;
  return <A href={href} className={`${BUTTON} border-2 ${onDark ? "border-white/70 text-white" : "border-border text-foreground"}`}>{label}</A>;
}

function Wrap({ p, children, id }: { p: Props; children: React.ReactNode; id: string }) {
  const bg = s(p.background) || "default";
  const dark = bg === "dark" || bg === "brand" || (bg === "image" && s(p.background_image));
  const style: React.CSSProperties = {
    paddingBlock: "var(--site-section-gap, 4rem)",
    ...(bg === "tinted" ? { background: "var(--site-section-bg, color-mix(in srgb, var(--brand) 6%, transparent))" } : {}),
    ...(bg === "dark" ? { background: "#111827", color: "#fff" } : {}),
    ...(bg === "brand" ? { background: "var(--brand)", color: "var(--brand-foreground)" } : {}),
    ...(bg === "image" && s(p.background_image) ? { background: `linear-gradient(rgba(0,0,0,.55),rgba(0,0,0,.55)), url("${safeHref(s(p.background_image))}") center/cover`, color: "#fff" } : {}),
  };
  const center = s(p.align) === "center";
  return (
    <section id={id} style={style} className={dark ? "text-white" : undefined}>
      <div className={`mx-auto px-5 sm:px-6 ${center ? "text-center" : ""}`} style={{ maxWidth: "var(--site-width, 1280px)" }}>
        {(s(p.eyebrow) || s(p.title) || s(p.subtitle)) && (
          <header className={`mb-8 max-w-3xl ${center ? "mx-auto" : ""}`}>
            {s(p.eyebrow) && <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: dark ? "inherit" : "var(--site-badge, var(--brand))" }}>{s(p.eyebrow)}</p>}
            {s(p.title) && <h2 className="site-heading font-display text-3xl tracking-tight sm:text-4xl" style={dark ? undefined : { color: "var(--site-heading, inherit)" }}>{s(p.title)}</h2>}
            {s(p.subtitle) && <p className="mt-3 text-base opacity-80">{s(p.subtitle)}</p>}
          </header>
        )}
        {children}
      </div>
    </section>
  );
}

const CARD = "overflow-hidden rounded-[var(--site-radius,12px)] border border-border bg-surface";
const CARD_STYLE: React.CSSProperties = { boxShadow: "var(--site-shadow, none)" };
function Img({ src, alt = "", className }: { src: string; alt?: string; className?: string }) {
  if (!src) return null;
  // eslint-disable-next-line @next/next/no-img-element -- agency-hosted image on an arbitrary host
  return <img src={safeHref(src)} alt={alt} loading="lazy" className={className ?? "h-full w-full object-cover"} />;
}

function PackagesSection({ p }: { p: Props }) {
  const tenant = useTenant();
  const [pkgs, setPkgs] = useState<PublicPackage[] | null>(null);
  useEffect(() => {
    let off = false;
    publicApi.packages().then((r) => !off && setPkgs(r.packages.slice(0, n(p.count, 6)))).catch(() => !off && setPkgs([]));
    return () => {
      off = true;
    };
  }, [p.count]);
  if (pkgs === null) return <div className="h-48 animate-pulse rounded-2xl bg-foreground/5" aria-busy="true" />;
  if (!pkgs.length) return null;
  const go = () => {
    window.location.assign(tenant.href("/packages"));
  };
  return (
    <>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {pkgs.map((pkg) => (
          <PackageCard key={pkg.id} pkg={pkg} showAgency={false} onView={go} onEnquire={go} />
        ))}
      </div>
      {s(p.button_label) && <div className="mt-8"><Secondary href="/packages" label={s(p.button_label)} /></div>}
    </>
  );
}

function Body({ section }: { section: SiteSection }) {
  const p = section.props as Props;
  const items = p.items ?? [];
  switch (section.type) {
    case "hero": {
      const v = s(p.variant) || "image";
      const img = s(p.image);
      const overlay = n(p.overlay, 40) / 100;
      return (
        <section
          className="relative isolate overflow-hidden text-white"
          style={{ background: img ? `linear-gradient(rgba(0,0,0,${overlay}),rgba(0,0,0,${overlay})), url("${safeHref(img)}") center/cover` : "linear-gradient(135deg, var(--brand), #1a1424)" }}
        >
          <div className={`mx-auto flex min-h-[28rem] flex-col justify-center gap-5 px-5 py-16 sm:px-6 ${v === "centered" ? "items-center text-center" : ""}`} style={{ maxWidth: "var(--site-width, 1280px)" }}>
            {s(p.eyebrow) && <p className="text-xs font-semibold uppercase tracking-[0.18em] opacity-90">{s(p.eyebrow)}</p>}
            <h1 className="site-heading font-display max-w-3xl text-4xl leading-tight tracking-tight sm:text-6xl">{s(p.title)}</h1>
            {s(p.subtitle) && <p className="max-w-2xl text-lg opacity-90">{s(p.subtitle)}</p>}
            <div className="flex flex-wrap gap-3">
              <Primary href={s(p.primary_url)} label={s(p.primary_label)} />
              <Secondary href={s(p.secondary_url)} label={s(p.secondary_label)} onDark />
            </div>
          </div>
        </section>
      );
    }
    case "intro":
    case "rich_text":
      return (
        <Wrap p={p} id={section.id}>
          <div className={s(p.image) ? "grid items-center gap-8 md:grid-cols-2" : ""}>
            <RichText text={s(p.body)} />
            {s(p.image) && <div className="aspect-4/3 overflow-hidden rounded-[var(--site-radius,12px)]"><Img src={s(p.image)} /></div>}
          </div>
        </Wrap>
      );
    case "destinations":
    case "categories":
    case "inspiration":
      return (
        <Wrap p={p} id={section.id}>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((it, i) => {
              const title = it.name || it.title;
              const body = (
                <article className={`${CARD} h-full transition hover:-translate-y-0.5`} style={CARD_STYLE}>
                  {it.image && <div className="aspect-4/3"><Img src={it.image} alt={title} /></div>}
                  <div className="p-5">
                    <h3 className="site-heading text-lg font-semibold">{title}</h3>
                    {(it.tagline || it.text) && <p className="mt-1 text-sm text-muted">{it.tagline || it.text}</p>}
                  </div>
                </article>
              );
              return it.url ? <A key={i} href={it.url}>{body}</A> : <div key={i}>{body}</div>;
            })}
          </div>
        </Wrap>
      );
    case "packages":
      return <Wrap p={p} id={section.id}><PackagesSection p={p} /></Wrap>;
    case "offers":
      return (
        <Wrap p={p} id={section.id}>
          <div className="grid gap-5 md:grid-cols-2">
            {items.map((it, i) => (
              <article key={i} className={`${CARD} flex`} style={CARD_STYLE}>
                {it.image && <div className="hidden w-2/5 sm:block"><Img src={it.image} /></div>}
                <div className="flex-1 p-5">
                  {it.badge && <span className="mb-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-bold" style={{ background: "var(--site-badge, var(--brand))", color: "var(--brand-foreground)" }}>{it.badge}</span>}
                  <h3 className="site-heading text-lg font-semibold">{it.title}</h3>
                  <p className="mt-1 text-sm text-muted">{it.text}</p>
                  {it.valid_note && <p className="mt-2 text-xs text-muted">{it.valid_note}</p>}
                  <div className="mt-4"><Primary href={it.cta_url} label={it.cta_label} /></div>
                </div>
              </article>
            ))}
          </div>
        </Wrap>
      );
    case "why_us":
    case "services":
      return (
        <Wrap p={p} id={section.id}>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {items.map((it, i) => {
              const Icon = ICONS[it.icon] ?? Sparkles;
              const body = (
                <div className={`${CARD} h-full p-5`} style={CARD_STYLE}>
                  <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: "color-mix(in srgb, var(--brand) 12%, transparent)", color: "var(--brand)" }}><Icon className="h-5 w-5" aria-hidden /></span>
                  <h3 className="site-heading font-semibold">{it.title}</h3>
                  <p className="mt-1 text-sm text-muted">{it.text}</p>
                </div>
              );
              return it.url ? <A key={i} href={it.url}>{body}</A> : <div key={i}>{body}</div>;
            })}
          </div>
        </Wrap>
      );
    case "testimonials":
      return (
        <Wrap p={p} id={section.id}>
          <div className="grid gap-5 md:grid-cols-3">
            {items.map((it, i) => (
              <figure key={i} className={`${CARD} p-6`} style={CARD_STYLE}>
                <blockquote className="text-sm leading-relaxed">“{it.quote}”</blockquote>
                <figcaption className="mt-4 flex items-center gap-3 text-sm">
                  {it.image && <span className="h-10 w-10 overflow-hidden rounded-full"><Img src={it.image} /></span>}
                  <span><span className="block font-semibold">{it.name}</span><span className="text-muted">{it.role}</span></span>
                </figcaption>
              </figure>
            ))}
          </div>
        </Wrap>
      );
    case "trust":
      return (
        <Wrap p={p} id={section.id}>
          <dl className="grid grid-cols-2 gap-6 text-center md:grid-cols-4">
            {items.map((it, i) => (
              <div key={i}><dt className="text-sm opacity-80">{it.label}</dt><dd className="site-heading font-display text-4xl font-semibold" style={{ color: "var(--site-badge, var(--brand))" }}>{it.value}</dd></div>
            ))}
          </dl>
        </Wrap>
      );
    case "faq":
      return (
        <Wrap p={p} id={section.id}>
          <div className="mx-auto max-w-3xl space-y-3">
            {items.map((it, i) => (
              <details key={i} className={`${CARD} group p-5`}>
                <summary className="cursor-pointer list-none font-semibold">{it.question}</summary>
                <p className="mt-3 whitespace-pre-line text-sm text-muted">{it.answer}</p>
              </details>
            ))}
          </div>
        </Wrap>
      );
    case "gallery":
      return (
        <Wrap p={p} id={section.id}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
            {items.map((it, i) => (
              <figure key={i} className="overflow-hidden rounded-[var(--site-radius,12px)]">
                <div className="aspect-square"><Img src={it.image} alt={it.alt} /></div>
                {it.caption && <figcaption className="p-2 text-xs text-muted">{it.caption}</figcaption>}
              </figure>
            ))}
          </div>
        </Wrap>
      );
    case "video": {
      const id = s(p.video_id);
      // Only the two allow-listed providers, with an id already checked against [A-Za-z0-9_-] on the server.
      const src = s(p.provider) === "vimeo" ? `https://player.vimeo.com/video/${encodeURIComponent(id)}` : `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`;
      return (
        <Wrap p={p} id={section.id}>
          {id && <div className="mx-auto aspect-video max-w-4xl overflow-hidden rounded-[var(--site-radius,12px)]"><iframe src={src} title={s(p.title) || "Video"} loading="lazy" allow="fullscreen; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" className="h-full w-full" /></div>}
          {s(p.caption) && <p className="mt-3 text-center text-sm text-muted">{s(p.caption)}</p>}
        </Wrap>
      );
    }
    case "partners":
      return (
        <Wrap p={p} id={section.id}>
          <ul className="flex flex-wrap items-center justify-center gap-8">
            {items.map((it, i) => (
              <li key={i} className="h-10 opacity-80">
                {it.url ? <A href={it.url}><Img src={it.logo} alt={it.name} className="h-10 w-auto object-contain" /></A> : <Img src={it.logo} alt={it.name} className="h-10 w-auto object-contain" />}
              </li>
            ))}
          </ul>
        </Wrap>
      );
    case "contact_cta":
      return (
        <Wrap p={p} id={section.id}>
          {s(p.body) && <p className="mb-5 max-w-2xl opacity-90">{s(p.body)}</p>}
          <Primary href={s(p.button_url)} label={s(p.button_label)} />
        </Wrap>
      );
    case "whatsapp_cta":
      return <WhatsAppCta p={p} id={section.id} />;
    case "final_cta":
      return (
        <Wrap p={{ background: "brand", align: "center", ...p }} id={section.id}>
          {s(p.body) && <p className="mx-auto mb-6 max-w-2xl opacity-90">{s(p.body)}</p>}
          <div className="flex flex-wrap justify-center gap-3">
            <A href={s(p.primary_url)} className={`${BUTTON} bg-white text-[#1a1424]`}>{s(p.primary_label)}</A>
            <Secondary href={s(p.secondary_url)} label={s(p.secondary_label)} onDark />
          </div>
        </Wrap>
      );
  }
}

function WhatsAppCta({ p, id }: { p: Props; id: string }) {
  const { agency } = useTenant();
  // The number comes from the agency's connected WhatsApp channel (never typed into the page), so it can't be pointed elsewhere.
  if (!agency?.whatsapp_number) return null;
  const href = `https://wa.me/${agency.whatsapp_number}${s(p.message) ? `?text=${encodeURIComponent(s(p.message))}` : ""}`;
  return (
    <Wrap p={p} id={id}>
      {s(p.body) && <p className="mb-5 max-w-2xl opacity-90">{s(p.body)}</p>}
      <a href={href} target="_blank" rel="noopener noreferrer" className={`${BUTTON} gap-2`} style={{ background: "#25D366", color: "#06310f" }}>
        <MessageCircle className="h-4 w-4" aria-hidden /> {s(p.button_label) || "WhatsApp"}
      </a>
    </Wrap>
  );
}

export default function SectionRenderer({ sections }: { sections: SiteSection[] }) {
  return (
    <>
      {sections.filter((x) => x.visible).map((section) => (
        <Body key={section.id} section={section} />
      ))}
    </>
  );
}
