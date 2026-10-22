"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PageHeader, Skeleton, Tabs } from "@/components/ui";
import { BookingsTable } from "./BookingsTable";
import { InvoicesTable } from "./InvoicesTable";
import { LegacyAdminBookingLog } from "./LegacyAdminBookingLog";
import { LegacyAgencyBookingLog } from "./LegacyAgencyBookingLog";
import type { BookingsMode } from "./bookingParts";

type TabKey = "bookings" | "invoices" | "log";

const COPY: Record<BookingsMode, { description: string; invoicesLabel: string }> = {
  agency: { description: "Every booking your travellers make, with its payment, supplier and refund status kept separate, the price split and the invoices.", invoicesLabel: "Invoices" },
  // "Invoices" under /admin is the SaaS billing page, so this tab says what it is.
  admin: { description: "Every booking across every agency, with the commission split, the platform's net revenue and the booking invoices.", invoicesLabel: "Booking invoices" },
};

function Hub({ mode }: { mode: BookingsMode }) {
  const router = useRouter();
  const pathname = usePathname();
  const raw = useSearchParams().get("tab");
  const tab: TabKey = raw === "invoices" || raw === "log" ? raw : "bookings";
  const copy = COPY[mode];

  // The tab lives in the URL (?tab=invoices | ?tab=log) so it survives a refresh and can be linked to.
  const setTab = (next: TabKey) => router.replace(next === "bookings" ? pathname : `${pathname}?tab=${next}`, { scroll: false });

  return (
    <div>
      <PageHeader title="Bookings" description={copy.description} />
      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: "bookings", label: "Bookings" },
            { value: "invoices", label: copy.invoicesLabel },
            { value: "log", label: "Booking log" },
          ]}
        />
      </div>
      {tab === "bookings" && <BookingsTable mode={mode} />}
      {tab === "invoices" && <InvoicesTable mode={mode} />}
      {tab === "log" && (mode === "admin" ? <LegacyAdminBookingLog /> : <LegacyAgencyBookingLog />)}
    </div>
  );
}

/** Bookings | Invoices | Booking log, shared by the agency dashboard and Super Admin. */
export function BookingsHub({ mode }: { mode: BookingsMode }) {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Hub mode={mode} />
    </Suspense>
  );
}
