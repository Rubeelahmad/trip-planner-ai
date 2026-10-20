"use client";

import { useSite } from "@/components/portal/SiteProvider";
import { useSiteSeo } from "@/lib/siteSeo";

/** Applies an agency's Brand Studio search title and description to one of the built-in pages (flights, hotels, …).
 * Renders nothing, and does nothing on the main website or for an agency that hasn't customised its site. */
export default function PageSeo({ page }: { page: "plan" | "flights" | "hotels" | "packages" | "popular" }) {
  const { site, customized } = useSite();
  const cfg = customized ? site?.config ?? null : null;
  const o = cfg?.pages[page];
  useSiteSeo(
    cfg && o && (o.seo_title || o.seo_description)
      ? { title: o.seo_title || undefined, description: o.seo_description || cfg.seo.default_description || undefined, ogImage: cfg.assets.social_image, noindex: cfg.seo.noindex }
      : null
  );
  return null;
}
