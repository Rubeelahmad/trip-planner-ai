"use client";

import { Eye } from "lucide-react";
import { useSite } from "@/components/portal/SiteProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

/** Shown only while an agency previews its unpublished draft, so nobody mistakes it for the live site. */
export default function PreviewBanner() {
  const { previewing } = useSite();
  const { t } = useLanguage();
  if (!previewing) return null;
  return (
    <div role="status" className="fixed inset-x-0 bottom-0 z-50 flex items-center justify-center gap-2 bg-[#1a1424] px-4 py-2 text-xs font-semibold text-white shadow-lg">
      <Eye className="h-4 w-4" aria-hidden /> {t("site.previewBanner")}
    </div>
  );
}
