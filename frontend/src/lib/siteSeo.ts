import { useEffect } from "react";
import { safeHref } from "@/lib/siteTheme";

export interface SeoInput {
  title?: string;
  description?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  noindex?: boolean;
}

function meta(attr: "name" | "property", key: string, content: string | undefined): () => void {
  if (typeof document === "undefined" || !content) return () => {};
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  const created = !el;
  const previous = el?.content ?? "";
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.content = content;
  return () => {
    if (created) el?.remove();
    else if (el) el.content = previous;
  };
}

/** Sets the browser title and the description / social / robots tags for this page and restores them on leaving.
 * These are applied in the browser, so crawlers that don't run JavaScript see the platform defaults; see docs/BRAND_STUDIO.md. */
export function useSiteSeo(seo: SeoInput | null) {
  const key = seo ? JSON.stringify(seo) : "";
  useEffect(() => {
    if (!key) return;
    const s = JSON.parse(key) as SeoInput;
    const prevTitle = document.title;
    if (s.title) document.title = s.title;
    const undo = [
      meta("name", "description", s.description),
      meta("property", "og:title", s.ogTitle || s.title),
      meta("property", "og:description", s.ogDescription || s.description),
      meta("property", "og:image", s.ogImage ? safeHref(s.ogImage) : undefined),
      meta("name", "robots", s.noindex ? "noindex, nofollow" : undefined),
    ];
    return () => {
      document.title = prevTitle;
      undo.forEach((u) => u());
    };
  }, [key]);
}
