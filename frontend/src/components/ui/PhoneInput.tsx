"use client";

import { useEffect, useRef } from "react";
import RPI, { type Country, type Value, parsePhoneNumber } from "react-phone-number-input";
import "react-phone-number-input/style.css";

/** Phone number input with a country-code dropdown, built on
 * `react-phone-number-input` — always produces (or fails to produce) a
 * value in full E.164 format (e.g. "+971545440637"), so a bare local
 * number like "0545440637" can no longer be saved without a country code
 * and silently break WhatsApp sends downstream (see
 * app/platform/whatsapp_gateway.py, which requires Meta's international
 * `wa_id` format). Used everywhere a phone number is collected. */
export default function PhoneInput({
  id,
  value,
  onChange,
  onBlur,
  placeholder = "50 123 4567",
  defaultCountry = "AE",
  error,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  defaultCountry?: Country;
  error?: boolean;
}) {
  // Data saved before E.164 was enforced (e.g. a bare "0545440637") isn't
  // a "+"-prefixed number — feeding that straight into RPI as `value`
  // makes it log a console error on every render (Next's dev overlay turns
  // that into a blocking redbox). Try to recover it once on mount using
  // the same defaultCountry as a hint (e.g. "0545440637" + "AE" resolves
  // to "+971545440637"), pushing the fix back up through onChange so the
  // caller's own state gets corrected too — not just this render.
  const triedRecovery = useRef(false);
  useEffect(() => {
    if (triedRecovery.current) return;
    triedRecovery.current = true;
    if (!value || value.startsWith("+")) return;
    const parsed = parsePhoneNumber(value, defaultCountry);
    if (parsed?.isValid()) onChange(parsed.number);
    // Only ever runs once, against whatever `value` this field mounted
    // with — re-running on every keystroke would fight the user's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Never hand RPI a non-empty value it can't recognize as E.164 — until
  // the recovery effect above resolves (or the user starts typing, which
  // always produces a "+"-prefixed value through RPI's own onChange), show
  // it blank instead of triggering that same console error.
  const safeValue = !value || value.startsWith("+") ? value : "";

  return (
    <RPI
      id={id}
      international
      defaultCountry={defaultCountry}
      value={safeValue as Value}
      onChange={(v) => onChange(v ?? "")}
      placeholder={placeholder}
      className={`phone-input rounded-xl border bg-background px-3.5 text-sm outline-none transition hover:border-foreground/25 focus-within:ring-4 ${
        error
          ? "border-danger focus-within:border-danger focus-within:ring-danger/15"
          : "border-border focus-within:border-brand focus-within:ring-brand/15"
      }`}
      numberInputProps={{ className: "bg-transparent outline-none", onBlur }}
    />
  );
}
