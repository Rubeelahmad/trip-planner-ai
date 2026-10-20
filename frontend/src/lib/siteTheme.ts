import type { SiteConfig } from "@/lib/b2bApi";

/** The only fonts an agency theme can load. Mirrors FONTS in app/platform/site_config.py; anything else is ignored. */
export const SITE_FONTS = [
  "Inter", "Playfair Display", "Merriweather", "Lora", "Poppins", "Montserrat", "DM Sans", "Raleway", "Cormorant Garamond", "Oswald",
  "Nunito", "Roboto Slab", "Source Serif 4", "Work Sans", "Space Grotesk", "Libre Baskerville", "Josefin Sans", "Fraunces", "Cairo", "system-ui", "Georgia",
] as const;

const HEX = /^#[0-9a-f]{6}$/i;
const STYLE_ID = "site-theme";
const FONT_LINK_ID = "site-theme-fonts";
const FAVICON_ID = "site-favicon";
const NO_WEB_FONT = new Set(["system-ui", "Georgia"]);

const SHADOWS: Record<string, string> = {
  none: "none",
  soft: "0 1px 3px rgba(0,0,0,.08), 0 8px 24px rgba(0,0,0,.06)",
  strong: "0 4px 12px rgba(0,0,0,.14), 0 18px 40px rgba(0,0,0,.14)",
};
const SPACING: Record<string, string> = { compact: "2.5rem", comfortable: "4rem", spacious: "6rem" };

function font(name: string): string {
  return (SITE_FONTS as readonly string[]).includes(name) ? name : "";
}

function num(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && v >= lo && v <= hi ? v : fallback;
}

/** CSS custom properties for an agency's theme. Every value is re-checked here (hex, allow-listed font, bounded number),
 * so a bad value in stored data can never become arbitrary CSS. Only colours the agency actually set are overridden. */
export function themeCss(config: SiteConfig): string {
  const th = config.theme;
  const c = th.colors;
  const vars: string[] = [];
  const set = (name: string, value: string | undefined) => value && HEX.test(value) && vars.push(`${name}:${value}`);
  set("--brand", c.primary);
  set("--brand-foreground", c.button_text);
  set("--background", c.background);
  set("--foreground", c.text);
  set("--surface", c.card_background);
  set("--border", c.border);
  set("--accent", c.accent);
  set("--site-heading", c.heading);
  set("--site-section-bg", c.section_background);
  set("--site-button-bg", c.button_background);
  set("--site-link", c.link);
  set("--site-badge", c.badge);
  set("--site-header-bg", config.header.background || c.header_background);
  set("--site-header-text", config.header.text || c.header_text);
  set("--site-footer-bg", config.footer.background || c.footer_background);
  set("--site-footer-text", config.footer.text || c.footer_text);
  vars.push(`--site-radius:${num(th.radius, 0, 28, 12)}px`);
  vars.push(`--site-width:${num(th.content_width, 1080, 1440, 1280)}px`);
  vars.push(`--site-section-gap:${SPACING[th.spacing] ?? SPACING.comfortable}`);
  vars.push(`--site-shadow:${SHADOWS[th.shadow] ?? SHADOWS.soft}`);
  vars.push(`--site-header-height:${num(th.header_height, 56, 96, 64)}px`);
  const hf = font(th.heading_font);
  const bf = font(th.body_font);
  let rules = `:root{${vars.join(";")}}`;
  const body: string[] = [];
  if (bf) body.push(`font-family:"${bf}",var(--font-inter),system-ui,sans-serif`);
  body.push(`line-height:${num(th.line_height, 1.3, 1.9, 1.6)}`);
  body.push(`letter-spacing:${num(th.letter_spacing, -0.02, 0.08, 0)}em`);
  body.push(`font-weight:${[300, 400, 500].includes(th.body_weight) ? th.body_weight : 400}`);
  rules += `body{${body.join(";")}}`;
  const head: string[] = [];
  if (hf) head.push(`font-family:"${hf}",Georgia,serif`);
  head.push(`font-weight:${[400, 500, 600, 700, 800].includes(th.heading_weight) ? th.heading_weight : 600}`);
  if (["none", "uppercase", "capitalize"].includes(th.heading_transform)) head.push(`text-transform:${th.heading_transform}`);
  rules += `.font-display,.site-heading{${head.join(";")}}`;
  return rules;
}

export function fontsHref(config: SiteConfig): string | null {
  const names = [config.theme.heading_font, config.theme.body_font].filter((n, i, a) => font(n) && !NO_WEB_FONT.has(n) && a.indexOf(n) === i);
  if (!names.length) return null;
  return `https://fonts.googleapis.com/css2?${names.map((n) => `family=${encodeURIComponent(n).replace(/%20/g, "+")}:wght@300;400;500;600;700;800`).join("&")}&display=swap`;
}

export function applyTheme(config: SiteConfig) {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = themeCss(config);
  const icon = config.assets.favicon ? safeHref(config.assets.favicon) : "";
  let favicon = document.getElementById(FAVICON_ID) as HTMLLinkElement | null;
  if (icon && icon !== "#") {
    if (!favicon) {
      favicon = document.createElement("link");
      favicon.id = FAVICON_ID;
      favicon.rel = "icon";
      document.head.appendChild(favicon);
    }
    favicon.href = icon;
  } else {
    favicon?.remove();
  }
  const href = fontsHref(config);
  let link = document.getElementById(FONT_LINK_ID) as HTMLLinkElement | null;
  if (!href) {
    link?.remove();
    return;
  }
  if (!link) {
    link = document.createElement("link");
    link.id = FONT_LINK_ID;
    link.rel = "stylesheet";
    document.head.appendChild(link);
  }
  if (link.href !== href) link.href = href;
}

export function clearTheme() {
  if (typeof document === "undefined") return;
  document.getElementById(STYLE_ID)?.remove();
  document.getElementById(FONT_LINK_ID)?.remove();
  document.getElementById(FAVICON_ID)?.remove();
}

/** A link target from stored config, made safe to render: in-site paths, https, mailto and tel only. */
export function safeHref(url: string | undefined | null): string {
  if (!url) return "#";
  const u = url.trim();
  if (u.startsWith("/") && !u.startsWith("//")) return u;
  if (u.startsWith("#")) return u;
  if (/^(https:\/\/|mailto:|tel:)/i.test(u)) return u;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u)) return u; // local development uploads
  return "#";
}
