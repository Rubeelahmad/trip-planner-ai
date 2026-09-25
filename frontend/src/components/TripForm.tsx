"use client";

import { useState } from "react";
import { ArrowRightLeft, Loader2, MapPin, Search, Users, Wallet } from "lucide-react";
import type { TripRequest } from "@/lib/api";

const CURRENCIES = ["USD", "EUR", "GBP", "PKR", "AED", "INR", "CAD", "AUD", "JPY"];

function todayPlus(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export default function TripForm({
  onSubmit,
  loading,
}: {
  onSubmit: (req: TripRequest) => void;
  loading: boolean;
}) {
  const [origin, setOrigin] = useState("New York");
  const [destination, setDestination] = useState("Paris");
  const [startDate, setStartDate] = useState(todayPlus(21));
  const [endDate, setEndDate] = useState(todayPlus(28));
  const [adults, setAdults] = useState(1);
  const [homeCurrency, setHomeCurrency] = useState("USD");
  const [formError, setFormError] = useState<string | null>(null);

  function handleSwap() {
    setOrigin(destination);
    setDestination(origin);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!origin.trim() || !destination.trim()) {
      setFormError("Please enter both an origin and a destination.");
      return;
    }
    if (endDate && endDate < startDate) {
      setFormError("Return date can't be before the departure date.");
      return;
    }

    onSubmit({
      origin: origin.trim(),
      destination: destination.trim(),
      start_date: startDate,
      end_date: endDate || undefined,
      adults,
      home_currency: homeCurrency || undefined,
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-border bg-surface p-5 shadow-sm sm:p-6"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
        <div className="sm:col-span-5">
          <label className="mb-1.5 block text-xs font-medium text-muted">
            From
          </label>
          <div className="relative">
            <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              placeholder="Origin city"
              className="w-full rounded-lg border border-border bg-background py-2.5 pl-9 pr-3 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
              required
            />
          </div>
        </div>

        <div className="flex items-end justify-center sm:col-span-1">
          <button
            type="button"
            onClick={handleSwap}
            aria-label="Swap origin and destination"
            className="mb-0.5 flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted transition hover:border-brand hover:text-brand"
          >
            <ArrowRightLeft className="h-4 w-4" />
          </button>
        </div>

        <div className="sm:col-span-6">
          <label className="mb-1.5 block text-xs font-medium text-muted">
            To
          </label>
          <div className="relative">
            <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="Destination city"
              className="w-full rounded-lg border border-border bg-background py-2.5 pl-9 pr-3 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
              required
            />
          </div>
        </div>

        <div className="sm:col-span-3">
          <label className="mb-1.5 block text-xs font-medium text-muted">
            Departure
          </label>
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="w-full rounded-lg border border-border bg-background py-2.5 px-3 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            required
          />
        </div>

        <div className="sm:col-span-3">
          <label className="mb-1.5 block text-xs font-medium text-muted">
            Return
          </label>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            min={startDate}
            className="w-full rounded-lg border border-border bg-background py-2.5 px-3 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </div>

        <div className="sm:col-span-3">
          <label className="mb-1.5 block text-xs font-medium text-muted">
            Travelers
          </label>
          <div className="relative">
            <Users className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              type="number"
              min={1}
              max={9}
              value={adults}
              onChange={(e) => setAdults(Number(e.target.value) || 1)}
              className="w-full rounded-lg border border-border bg-background py-2.5 pl-9 pr-3 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
          </div>
        </div>

        <div className="sm:col-span-3">
          <label className="mb-1.5 block text-xs font-medium text-muted">
            Home currency
          </label>
          <div className="relative">
            <Wallet className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <select
              value={homeCurrency}
              onChange={(e) => setHomeCurrency(e.target.value)}
              className="w-full appearance-none rounded-lg border border-border bg-background py-2.5 pl-9 pr-3 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {formError && (
        <p className="mt-3 text-sm text-danger">{formError}</p>
      )}

      <button
        type="submit"
        disabled={loading}
        className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-brand py-3 text-sm font-semibold text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto sm:px-8"
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Planning your trip…
          </>
        ) : (
          <>
            <Search className="h-4 w-4" />
            Plan my trip
          </>
        )}
      </button>
    </form>
  );
}
