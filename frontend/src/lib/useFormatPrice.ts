"use client";

import { useEffect, useState } from "react";
import { useTenant } from "@/components/portal/TenantProvider";
import { formatPrice } from "@/lib/format";
import { convertAmount, fetchFxRates } from "@/lib/currency";

/** Drop-in replacement for lib/format.ts's formatPrice in traveler-facing
 * browsing/planning surfaces (search results, cards, the PDF itinerary) —
 * converts into the current agency's display_currency first (see
 * TenantProvider/PublicBranding.display_currency), then formats.
 *
 * Deliberately NOT used on the checkout/payment screens or the post-
 * booking confirmation (FlightCheckoutView, BookingConfirmationView) —
 * those must always show the real currency a traveler is actually being
 * (or was) charged in, never a converted display amount. */
export function useFormatPrice() {
  const { agency } = useTenant();
  const displayCurrency = agency?.display_currency || "USD";
  const [rates, setRates] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    if (displayCurrency === "USD") return; // nothing to convert into — skip the fetch entirely
    let cancelled = false;
    fetchFxRates()
      .then((r) => {
        if (!cancelled) setRates(r);
      })
      .catch(() => {
        // Rates endpoint unreachable — prices just stay in their source
        // currency below, same as before this feature existed.
      });
    return () => {
      cancelled = true;
    };
  }, [displayCurrency]);

  return (amount: number | string | null | undefined, currency = "USD") => {
    const n = typeof amount === "string" ? Number(amount) : amount;
    if (n === null || n === undefined || Number.isNaN(n) || !rates || currency === displayCurrency) {
      return formatPrice(amount, currency || displayCurrency);
    }
    return formatPrice(convertAmount(n, currency, displayCurrency, rates), displayCurrency);
  };
}
