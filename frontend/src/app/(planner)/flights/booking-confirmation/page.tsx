"use client";

import { Suspense } from "react";
import PortalShell from "@/components/portal/PortalShell";
import { Spinner } from "@/components/ui";
import BookingConfirmationView from "@/components/portal/search/BookingConfirmationView";

export default function FlightBookingConfirmationPage() {
  return (
    <PortalShell>
      <Suspense fallback={<Spinner className="mx-auto mt-20 h-8 w-8" />}>
        <BookingConfirmationView backHref="/flights" backLabel="Back to flight search" />
      </Suspense>
    </PortalShell>
  );
}
