/** Display-only currency conversion (see useFormatPrice.ts) — converts
 * what a traveler SEES a price as, never what a booking actually charges.
 * Rates are USD-based (one shared table converts any currency pair: divide
 * out the source rate, multiply by the target rate) and fetched once per
 * page load, cached module-wide on top of the backend's own Redis cache
 * (app/tools/currency.py). */
import { publicApi } from "@/lib/b2bApi";

const CLIENT_TTL_MS = 6 * 60 * 60 * 1000;

let cached: { rates: Record<string, number>; at: number } | null = null;
let inflight: Promise<Record<string, number>> | null = null;

export async function fetchFxRates(): Promise<Record<string, number>> {
  if (cached && Date.now() - cached.at < CLIENT_TTL_MS) return cached.rates;
  if (inflight) return inflight;
  inflight = publicApi
    .fxRates()
    .then(({ rates }) => {
      cached = { rates, at: Date.now() };
      return rates;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** `ratesFromUsd` has one entry per currency, each the number of that
 * currency per 1 USD (as returned by /api/public/fx-rates). Returns the
 * original amount unconverted if either currency is missing from the
 * table — better to show a traveler a real price in the wrong currency
 * label than a fabricated number. */
export function convertAmount(amount: number, from: string, to: string, ratesFromUsd: Record<string, number>): number {
  if (!from || !to || from.toUpperCase() === to.toUpperCase()) return amount;
  const fromUpper = from.toUpperCase();
  const toUpper = to.toUpperCase();
  const rateFrom = fromUpper === "USD" ? 1 : ratesFromUsd[fromUpper];
  const rateTo = toUpper === "USD" ? 1 : ratesFromUsd[toUpper];
  if (!rateFrom || !rateTo) return amount;
  return (amount / rateFrom) * rateTo;
}
