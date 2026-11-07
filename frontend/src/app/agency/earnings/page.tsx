import { redirect } from "next/navigation";

// Agencies no longer earn a commission from Plan To Travel: this page became Platform Fees & Charges.
export default function AgencyEarningsPage() {
  redirect("/agency/platform-fees");
}
