"use client";

import type { ReactNode } from "react";
import { Building2, Check, Clock, MapPin, MessageCircle, Tag } from "lucide-react";
import type { PublicPackage } from "@/lib/b2bApi";
import { Button, Modal } from "@/components/ui";
import { useFormatPrice } from "@/lib/useFormatPrice";
import { DurationChip, PackageImage } from "@/components/portal/search/PackageCard";
import { plural, whatsappHref } from "@/components/portal/search/utils";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

function Fact({ icon: Icon, label, children }: { icon: typeof Clock; label: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-background px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
        <Icon className="h-3.5 w-3.5 text-brand" />
        {label}
      </p>
      <p className="mt-0.5 truncate text-sm font-semibold tabular-nums">{children}</p>
    </div>
  );
}

export default function PackageDetailModal({
  pkg,
  onClose,
  onEnquire,
}: {
  pkg: PublicPackage;
  onClose: () => void;
  onEnquire: () => void;
}) {
  const { t } = useLanguage();
  const fmtPrice = useFormatPrice();
  const highlights = pkg.highlights.filter((h) => h.trim());
  const whatsapp = whatsappHref(pkg.agency_whatsapp_number, `Hi! I'm interested in "${pkg.title}" (${pkg.destination}).`);
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={pkg.title}
      description={
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" />
          {pkg.destination} · {plural(pkg.duration_days, "day")}
        </span>
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
          {whatsapp && (
            <Button variant="secondary" icon={MessageCircle} onClick={() => window.open(whatsapp, "_blank", "noopener,noreferrer")}>
              {t("packageDetail.whatsapp")}
            </Button>
          )}
          <Button onClick={onEnquire}>{t("packageDetail.enquireNow")}</Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="relative aspect-video overflow-hidden rounded-2xl bg-foreground/5">
          <PackageImage key={pkg.image_url ?? "none"} pkg={pkg} large />
          <span className="absolute left-3 top-3">
            <DurationChip days={pkg.duration_days} />
          </span>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <Fact icon={Clock} label={t("packageDetail.duration")}>
            {plural(pkg.duration_days, "day")}
          </Fact>
          <Fact icon={Tag} label={t("packageDetail.priceFrom")}>
            {fmtPrice(pkg.price, pkg.currency)}
          </Fact>
          <Fact icon={Building2} label={t("packageDetail.offeredBy")}>
            {pkg.agency_name}
          </Fact>
        </div>

        {pkg.summary && (
          <section>
            <h3 className="text-sm font-semibold">{t("packageDetail.aboutTrip")}</h3>
            <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-foreground/80">{pkg.summary}</p>
          </section>
        )}

        {highlights.length > 0 && (
          <section>
            <h3 className="text-sm font-semibold">{t("packageDetail.highlights")}</h3>
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {highlights.map((h, i) => (
                <li key={`${i}-${h}`} className="flex items-start gap-2 text-sm text-foreground/80">
                  <span className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-success/12 text-success">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="rounded-xl bg-brand/6 px-3.5 py-3 text-xs leading-relaxed text-foreground/75">
          {t("packageDetail.enquireNotePrefix")} {pkg.agency_name} {t("packageDetail.enquireNoteSuffix")}
        </p>
      </div>
    </Modal>
  );
}
