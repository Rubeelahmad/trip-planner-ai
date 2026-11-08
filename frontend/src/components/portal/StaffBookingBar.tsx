"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { UserRoundCheck, X } from "lucide-react";
import { useTenant } from "@/components/portal/TenantProvider";
import { getStoredUser } from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { STAFF_CUSTOMER_EVENT, clearStaffCustomer, getStaffCustomer, type StaffCustomer } from "@/lib/staffBooking";

/** Shown on the agency's own planner while its signed-in staff book for a customer ("Book for a customer" in the dashboard), so nobody forgets
 * whose booking this is. Display only: the price and the "no agency markup" rule are the server's decision, made from the staff sign-in. */
export default function StaffBookingBar() {
  const { t } = useLanguage();
  const { agency } = useTenant();
  const [customer, setCustomer] = useState<StaffCustomer | null>(null);
  const [isStaff, setIsStaff] = useState(false);

  useEffect(() => {
    const read = () => {
      const user = getStoredUser();
      setIsStaff(Boolean(user && (user.role === "agency_admin" || user.role === "agency_agent")));
      setCustomer(getStaffCustomer());
    };
    queueMicrotask(read);
    window.addEventListener(STAFF_CUSTOMER_EVENT, read);
    return () => window.removeEventListener(STAFF_CUSTOMER_EVENT, read);
  }, []);

  if (!customer || !isStaff || !agency || customer.agencySlug !== agency.slug) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 bg-[#1a1424] px-4 py-2 text-xs text-white">
      <span className="flex min-w-0 items-center gap-2">
        <UserRoundCheck className="h-4 w-4 shrink-0 text-[#ff9cc8]" aria-hidden />
        <span className="min-w-0">
          {t("staffBooking.barBookingFor")} <strong className="font-semibold">{customer.name || customer.email}</strong>
          <span className="text-white/60"> · {t("staffBooking.barPriceNote")}</span>
        </span>
      </span>
      <span className="flex items-center gap-3">
        <Link href="/agency/book-for-customer" className="font-semibold underline underline-offset-2 hover:text-[#ff9cc8]">
          {t("staffBooking.barChange")}
        </Link>
        <button
          type="button"
          onClick={clearStaffCustomer}
          className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 font-semibold transition hover:bg-white/20"
        >
          <X className="h-3 w-3" aria-hidden /> {t("staffBooking.barDone")}
        </button>
      </span>
    </div>
  );
}
