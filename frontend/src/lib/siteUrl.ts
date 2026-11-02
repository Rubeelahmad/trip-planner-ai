/** The platform's own canonical public base URL — for every shareable
 * link (trip plans, proposals, invite emails, the embed widget, admin's
 * agency direct link). `window.location.origin` is NOT safe for this: it
 * reflects whatever host the browser is currently on, which silently
 * diverges from the real public domain behind a dev tunnel, a staging
 * proxy, or any internal/alternate hostname the dashboard happens to be
 * reached through — a link built that way looks fine to whoever copied
 * it, then is dead or wrong for whoever opens it. Mirrors the same
 * NEXT_PUBLIC_SITE_URL env var layout.tsx/robots.ts/sitemap.ts already
 * use for canonical URLs; falls back to the current origin only if that
 * var is somehow unset, so a link is still produced rather than crashing. */
export function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  if (configured) return configured.replace(/\/$/, "");
  return typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True when `hostname` is the platform's own website: the host of NEXT_PUBLIC_SITE_URL (with or without `www.`), and
 * localhost in development. Agency websites on their own custom domains are different hosts, so anything that must appear on
 * the main website only (such as the platform's Contact section) checks this. With no canonical URL configured every host
 * counts as the main site. */
export function isMainSiteHost(hostname: string): boolean {
  if (!hostname) return false;
  const clean = (h: string) => h.toLowerCase().replace(/^www\./, "");
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  if (!configured) return true;
  try {
    const main = clean(new URL(configured).hostname);
    const here = clean(hostname);
    return main === here || (LOOPBACK.has(main) && LOOPBACK.has(here));
  } catch {
    return true;
  }
}
