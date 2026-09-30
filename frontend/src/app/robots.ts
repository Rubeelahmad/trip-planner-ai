import type { MetadataRoute } from "next";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Agency dashboards and admin tools are behind auth anyway, but keep
      // crawlers from wasting budget on them or indexing a stray URL.
      disallow: ["/agency", "/admin"],
    },
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
