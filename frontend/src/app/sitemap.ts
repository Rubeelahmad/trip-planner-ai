import type { MetadataRoute } from "next";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

/** The pages worth indexing: the marketing site and the public marketplace
 * (agency dashboards, auth screens and any `?agency=` widget URL are
 * intentionally left out — they're private or duplicate content). */
export default function sitemap(): MetadataRoute.Sitemap {
  const routes = ["/", "/for-agencies", "/contact", "/packages", "/flights", "/hotels", "/signup", "/login", "/privacy", "/refund-policy"];
  return routes.map((path) => ({
    url: `${siteUrl}${path}`,
    lastModified: new Date(),
    changeFrequency: path === "/packages" ? "daily" : "weekly",
    priority: path === "/" ? 1 : path === "/for-agencies" ? 0.9 : 0.6,
  }));
}
