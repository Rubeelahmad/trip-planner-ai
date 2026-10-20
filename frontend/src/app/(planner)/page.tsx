"use client";

import PlannerHome from "@/components/portal/PlannerHome";
import PortalShell from "@/components/portal/PortalShell";
import { useSite } from "@/components/portal/SiteProvider";
import SectionRenderer from "@/components/portal/site/SectionRenderer";
import { Spinner } from "@/components/ui";
import { useSiteSeo } from "@/lib/siteSeo";

/** "/" is the AI planner unless the agency has switched on its own home page in the Brand Studio; the planner is then at /plan. */
export default function Home() {
  const { site, customized, loading } = useSite();
  const cfg = customized ? site?.config ?? null : null;
  const builder = Boolean(cfg?.home.enabled);
  useSiteSeo(
    builder && cfg
      ? { title: cfg.seo.default_title || cfg.identity.display_name, description: cfg.seo.default_description || cfg.identity.intro, ogTitle: cfg.seo.og_title, ogDescription: cfg.seo.og_description, ogImage: cfg.assets.social_image, noindex: cfg.seo.noindex }
      : null
  );
  if (loading) {
    return (
      <PortalShell>
        <div className="flex flex-1 items-center justify-center py-24">
          <Spinner />
        </div>
      </PortalShell>
    );
  }
  if (!builder || !cfg) return <PlannerHome />;
  return (
    <PortalShell>
      <SectionRenderer sections={cfg.home.sections} />
    </PortalShell>
  );
}
