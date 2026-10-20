/** The Plan To Travel mark: a map pin with a target ring, a white route swoosh and a small plane. Fixed brand colours
 * (it is the platform's own identity, so it does not take an agency's theme). Same artwork as app/icon.svg. */
const PINK = "#e9185a";

export function LogoIcon({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <clipPath id="ptt-pin">
          <path d="M26 6a20 20 0 0 1 20 20c0 13-12 24-20 34C18 50 6 39 6 26A20 20 0 0 1 26 6z" />
        </clipPath>
      </defs>
      <g transform="rotate(-14 26 33)">
        <path d="M26 6a20 20 0 0 1 20 20c0 13-12 24-20 34C18 50 6 39 6 26A20 20 0 0 1 26 6z" fill={PINK} />
        <g clipPath="url(#ptt-pin)">
          <path d="M0 42C18 46 40 34 56 12" fill="none" stroke="#fff" strokeWidth="5.5" strokeLinecap="round" />
        </g>
        <circle cx="26" cy="24" r="8.5" fill="#fff" />
        <circle cx="26" cy="24" r="3.6" fill={PINK} />
      </g>
      <path
        transform="translate(42 1) scale(0.92)"
        fill={PINK}
        d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"
      />
    </svg>
  );
}

export const LOGO_TAGLINE = "Your travel brand, powered by AI";

export default function Logo({
  className = "",
  iconClassName,
  size = "md",
  tagline = LOGO_TAGLINE,
}: {
  className?: string;
  iconClassName?: string;
  /** "lg" for a flagship placement (the dashboard sidebar) where the brand
   * mark should read as the anchor of the page, not a small utility
   * wordmark competing with everything else around it. */
  size?: "md" | "lg";
  /** Set to an empty string to render the wordmark alone (the compact header does). */
  tagline?: string;
}) {
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <LogoIcon className={iconClassName ?? (size === "lg" ? "h-12 w-12" : "h-10 w-10")} />
      <div style={{ fontFamily: "var(--font-jakarta), var(--font-inter), system-ui, sans-serif" }}>
        <p
          dir="ltr"
          className={
            size === "lg"
              ? "text-[26px] font-extrabold leading-[0.95] tracking-[-0.045em]"
              : "text-[22px] font-extrabold leading-[0.95] tracking-[-0.045em]"
          }
        >
          <span style={{ wordSpacing: "0.12em" }}>
            Plan to <span style={{ color: PINK }}>Travel</span>
          </span>
        </p>
        {tagline && (
          <p dir="ltr" className="mt-1.5 text-[10px] font-medium leading-none tracking-[0.14em] text-muted">
            {tagline}
          </p>
        )}
      </div>
    </div>
  );
}
