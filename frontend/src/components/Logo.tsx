export function LogoIcon({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="ptt-blob" x1="2" y1="3" x2="37" y2="37" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--brand)" />
          <stop offset="1" stopColor="var(--brand-hover)" />
        </linearGradient>
      </defs>

      {/* Soft, slightly irregular blob instead of a hard geometric badge —
          less "corporate icon", more "drawn by hand". */}
      <path
        d="M21 3.2C29.5 2.3 37 9.6 36.8 19.4 36.6 28.6 29.2 36.6 19.6 36.8 10.2 37 3.1 29.8 3.4 20.1 3.7 11.1 12.2 4 21 3.2Z"
        fill="url(#ptt-blob)"
      />

      {/* A dotted footprint-style trail leading up to the pin — a small
          personal journey, not just a location marker. */}
      <path
        d="M9 29C11 26 10.5 23.5 12.5 21"
        stroke="var(--brand-foreground)"
        strokeOpacity="0.55"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray="0.2 4.2"
        fill="none"
      />

      {/* Hand-placed map pin, tilted slightly off-axis like it was dropped
          there rather than machine-aligned. */}
      <g transform="translate(20.5 19) rotate(-9)">
        <path
          d="M0 -9C4.4 -9 8 -5.6 8 -1.5 8 4 0 12 0 12S-8 4 -8 -1.5C-8 -5.6 -4.4 -9 0 -9Z"
          fill="var(--brand-foreground)"
        />
        <circle cx="0" cy="-1.5" r="3.1" fill="var(--brand)" />
      </g>

      {/* A small warm sparkle for a friendly, human touch. */}
      <path
        d="M30.5 10.5 31.4 12.6 33.5 13.5 31.4 14.4 30.5 16.5 29.6 14.4 27.5 13.5 29.6 12.6Z"
        fill="var(--accent)"
      />
    </svg>
  );
}

export default function Logo({
  className = "",
  iconClassName = "h-9 w-9",
}: {
  className?: string;
  iconClassName?: string;
}) {
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <LogoIcon className={iconClassName} />
      <div>
        <p className="text-[15px] font-semibold leading-none tracking-tight">
          Plan To <span className="text-brand">Travel</span>
        </p>
        <p className="mt-1 text-xs leading-none text-muted">Agentic trip planner</p>
      </div>
    </div>
  );
}
