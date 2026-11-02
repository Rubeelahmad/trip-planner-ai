"use client";

import { Plane, BedDouble } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { formatPrice } from "@/lib/format";
import { useConvertPrice, useFormatPrice } from "@/lib/useFormatPrice";

type Priced = { price?: string | number | null; currency?: string | null } | null | undefined;

/** What the traveler will pay for, built only from what they actually picked. A skipped flight or hotel shows as "skipped,
 * not included" and adds nothing to the total; one the traveler opted out of from the start (no flights needed) is not shown
 * at all; with nothing picked there is no total, just a plain note. Used by the web planner on the main site, on an agency's
 * own site (the same widget) and in the agency's planner. */
export default function TripCostSummary({
  flight,
  hotel,
  wantsFlights,
  wantsHotels,
}: {
  flight: Priced;
  hotel: Priced;
  wantsFlights?: boolean;
  wantsHotels?: boolean;
}) {
  const { t } = useLanguage();
  const fmt = useFormatPrice();
  const convert = useConvertPrice();

  const rows = [
    { key: "flight", label: t("approval.costFlight"), icon: Plane, item: flight, inScope: wantsFlights !== false },
    { key: "hotel", label: t("approval.costHotel"), icon: BedDouble, item: hotel, inScope: wantsHotels !== false },
  ].filter((r) => r.item || r.inScope);
  if (rows.length === 0) return null;

  const picked = rows
    .filter((r) => r.item)
    .map((r) => ({ amount: Number(r.item?.price), currency: r.item?.currency || "USD" }))
    .filter((a) => Number.isFinite(a.amount));

  let total: string | null = null;
  if (picked.length > 0) {
    if (picked.every((a) => a.currency === picked[0].currency)) {
      total = fmt(picked.reduce((sum, a) => sum + a.amount, 0), picked[0].currency);
    } else {
      const converted = picked.map((a) => convert(a.amount, a.currency));
      if (converted.every((c) => c !== null)) {
        const parts = converted as { amount: number; currency: string }[];
        total = formatPrice(parts.reduce((sum, c) => sum + c.amount, 0), parts[0].currency);
      }
    }
  }

  return (
    <div className="mt-2 rounded-lg border border-brand/15 bg-surface/70 p-3 text-sm">
      <p className="text-[11px] font-bold uppercase tracking-wide text-muted">{t("approval.costTitle")}</p>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-foreground/85">
              <r.icon className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
              {r.label}
            </span>
            {r.item ? (
              <span className="font-semibold tabular-nums">{fmt(r.item.price, r.item.currency || "USD")}</span>
            ) : (
              <span className="text-xs text-muted">{t("approval.costSkipped")}</span>
            )}
          </li>
        ))}
      </ul>
      {total ? (
        <p className="mt-2 flex items-center justify-between gap-3 border-t border-border pt-2 font-bold">
          <span>{t("approval.costTotal")}</span>
          <span className="tabular-nums">{total}</span>
        </p>
      ) : (
        picked.length === 0 && <p className="mt-2 border-t border-border pt-2 text-xs text-muted">{t("approval.costNothing")}</p>
      )}
    </div>
  );
}
