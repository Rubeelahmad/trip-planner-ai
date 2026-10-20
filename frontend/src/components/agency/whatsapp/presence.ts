export const ACTIVE_NOW_MINUTES = 5;

/** WhatsApp doesn't tell a business whether a customer is online or typing, so "active"
 * means "wrote within the last few minutes" and everything else is "last active <ago>". */
export function presence(
  lastInboundIso: string | null | undefined,
  locale: string
): { online: boolean; when: string } | null {
  if (!lastInboundIso) return null;
  const minutes = Math.max(0, Math.round((Date.now() - new Date(lastInboundIso).getTime()) / 60000));
  if (minutes < ACTIVE_NOW_MINUTES) return { online: true, when: "" };
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const when =
    minutes < 60
      ? rtf.format(-minutes, "minute")
      : minutes < 1440
        ? rtf.format(-Math.round(minutes / 60), "hour")
        : rtf.format(-Math.round(minutes / 1440), "day");
  return { online: false, when };
}
