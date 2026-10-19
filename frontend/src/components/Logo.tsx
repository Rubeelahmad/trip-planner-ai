/** The Plan To Travel mark: a brand-gradient squircle with a map pin and a
 * paper plane cut out of it (negative space), plus a gold spark. The first
 * gradient stop follows the active brand colour (--brand), so agency-themed
 * surfaces stay on-brand. */
export function LogoIcon({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <linearGradient id="ptt-mark-bg" x1="3" y1="2" x2="40" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--brand)" />
          <stop offset="0.55" stopColor="#b3125f" />
          <stop offset="1" stopColor="#3f1257" />
        </linearGradient>
        <mask id="ptt-mark-cut">
          <rect width="48" height="48" fill="#000" />
          <path d="M24 7.5c-7.6 0-13 5.8-13 12.7 0 9.4 13 20.8 13 20.8s13-11.4 13-20.8C37 13.3 31.6 7.5 24 7.5z" fill="#fff" />
          <g transform="translate(16.4 12.6) scale(0.66)" fill="#000">
            <path d="M22 2 15 22 11 13 2 9Z" />
          </g>
        </mask>
      </defs>
      <rect x="1.5" y="1.5" width="45" height="45" rx="14" fill="url(#ptt-mark-bg)" />
      <rect x="1.5" y="1.5" width="45" height="45" rx="14" fill="none" stroke="#fff" strokeOpacity="0.2" />
      <rect width="48" height="48" fill="#fff" mask="url(#ptt-mark-cut)" />
      <path d="M36.6 7.2l1.1 2.7 2.7 1.1-2.7 1.1-1.1 2.7-1.1-2.7-2.7-1.1 2.7-1.1z" fill="#ffd9a0" />
    </svg>
  );
}

export default function Logo({
  className = "",
  iconClassName,
  size = "md",
  tagline = "AI travel platform",
}: {
  className?: string;
  iconClassName?: string;
  /** "lg" for a flagship placement (the dashboard sidebar) where the brand
   * mark should read as the anchor of the page, not a small utility
   * wordmark competing with everything else around it. */
  size?: "md" | "lg";
  /** Set to an empty string to render the wordmark alone. */
  tagline?: string;
}) {
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <LogoIcon className={iconClassName ?? (size === "lg" ? "h-11 w-11" : "h-9 w-9")} />
      <div>
        <p
          className={
            size === "lg"
              ? "font-display text-[23px] font-semibold leading-none tracking-[-0.02em]"
              : "font-display text-[19px] font-semibold leading-none tracking-[-0.02em]"
          }
        >
          Plan To{" "}
          <span className="bg-linear-to-r from-brand to-[#ff7a59] bg-clip-text font-medium italic text-transparent">Travel</span>
        </p>
        {tagline && (
          <p className="mt-1.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase leading-none tracking-[0.22em] text-muted">
            <span aria-hidden className="h-px w-3 bg-linear-to-r from-brand to-transparent" />
            {tagline}
          </p>
        )}
      </div>
    </div>
  );
}
