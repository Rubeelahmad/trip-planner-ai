"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { BedDouble, Plane, TicketPlus, X } from "lucide-react";
import { Button, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { isValidEmail } from "@/lib/leadInfo";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { clearStaffCustomer, getStaffCustomer, setStaffCustomer } from "@/lib/staffBooking";

/** "Book for a customer": the agency's own staff book a flight or hotel for a customer the agency has already charged. They enter who the
 * customer is once; the planner then opens on the agency's own site with those details pre-filled, so the booking and its e-mails go to the
 * customer. The price (supplier + platform fee, no agency markup) is decided by the server from the staff sign-in, not by this page. */
export default function BookForCustomerPage() {
  const { t } = useLanguage();
  const router = useRouter();
  const { agency } = useDashboard();
  const [current, setCurrent] = useState(() => {
    const saved = getStaffCustomer();
    return saved && saved.agencySlug === agency?.slug ? saved : null;
  });
  const [name, setName] = useState(current?.name ?? "");
  const [email, setEmail] = useState(current?.email ?? "");
  const [phone, setPhone] = useState(current?.phone ?? "");
  const [error, setError] = useState<string | null>(null);

  if (!agency) return null;
  if (agency.is_platform_owned) {
    return (
      <div className="space-y-4">
        <PageHeader title={t("staffBooking.title")} description={t("staffBooking.description")} />
        <Notice tone="info">{t("staffBooking.notForMain")}</Notice>
      </div>
    );
  }

  function go(kind: "flights" | "hotels", e?: FormEvent) {
    e?.preventDefault();
    if (!name.trim()) return setError(t("staffBooking.errName"));
    if (!isValidEmail(email)) return setError(t("staffBooking.errEmail"));
    setError(null);
    setStaffCustomer({ name: name.trim(), email: email.trim().toLowerCase(), phone: phone.trim(), agencySlug: agency!.slug });
    router.push(`/${kind}?agy=${encodeURIComponent(agency!.slug)}`);
  }

  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title={t("staffBooking.title")} description={t("staffBooking.description")} />
      <Notice tone="info" icon={TicketPlus} title={t("staffBooking.noticeTitle")}>
        {t("staffBooking.noticeBody")}
      </Notice>

      {current && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>
              {t("staffBooking.currentlyFor")} <strong>{current.name || current.email}</strong> ({current.email})
            </span>
            <Button
              variant="secondary"
              icon={X}
              onClick={() => {
                clearStaffCustomer();
                setCurrent(null);
                setName("");
                setEmail("");
                setPhone("");
              }}
            >
              {t("staffBooking.clear")}
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <form onSubmit={(e) => go("flights", e)} noValidate className="space-y-4">
          <h2 className="text-sm font-semibold">{t("staffBooking.customerHeading")}</h2>
          <Field label={t("staffBooking.nameLabel")} htmlFor="sb-name">
            <Input id="sb-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={120} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("staffBooking.emailLabel")} htmlFor="sb-email" hint={t("staffBooking.emailHint")}>
              <Input id="sb-email" type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" autoCapitalize="none" maxLength={254} />
            </Field>
            <Field label={t("staffBooking.phoneLabel")} htmlFor="sb-phone">
              <Input id="sb-phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" placeholder="+971 50 123 4567" maxLength={30} />
            </Field>
          </div>
          {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="secondary" icon={BedDouble} onClick={() => go("hotels")}>
              {t("staffBooking.searchHotels")}
            </Button>
            <Button type="submit" icon={Plane}>
              {t("staffBooking.searchFlights")}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
