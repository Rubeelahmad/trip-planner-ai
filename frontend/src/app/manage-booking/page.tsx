import type { Metadata } from "next";
import ManageBookingClient from "./ManageBookingClient";

// A page that works on one person's own booking: it must never be indexed.
export const metadata: Metadata = {
  title: "Manage my booking | Plan to Travel",
  description: "Find your booking, check its status, cancel eligible flights and track your refund.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ManageBookingPage() {
  return <ManageBookingClient />;
}
