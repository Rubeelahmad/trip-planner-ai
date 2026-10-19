import { useId } from "react";

/** The AI trip planner's character: a friendly bot — white head, dark visor
 * with glowing eyes and a smile — whose antenna carries a tiny gold paper
 * plane (the travel part), on a violet-to-coral orb. Reads as "AI assistant
 * for trips" at a glance, down to header size (24px). Size it with Tailwind
 * (`h-6 w-6`); `glow` adds a soft halo for hero use. */
export default function PlannerMark({ className = "h-10 w-10", glow = false }: { className?: string; glow?: boolean }) {
  const uid = useId().replace(/:/g, "");
  return (
    <span className={`relative inline-flex ${className}`} aria-hidden>
      {glow && <span className="absolute -inset-2 -z-10 rounded-full bg-[#b44cff]/45 blur-xl" />}
      <svg viewBox="0 0 48 48" className="h-full w-full drop-shadow-md" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id={`${uid}-bg`} x1="6" y1="2" x2="42" y2="46" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#6d3bff" />
            <stop offset="0.55" stopColor="#c2127a" />
            <stop offset="1" stopColor="#ff6a5a" />
          </linearGradient>
          <radialGradient id={`${uid}-shine`} cx="0.3" cy="0.2" r="0.75">
            <stop offset="0" stopColor="#fff" stopOpacity="0.45" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`${uid}-visor`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2b1160" />
            <stop offset="1" stopColor="#170a38" />
          </linearGradient>
        </defs>
        <circle cx="24" cy="24" r="22.5" fill={`url(#${uid}-bg)`} />
        <circle cx="24" cy="24" r="22.5" fill={`url(#${uid}-shine)`} />
        <circle cx="24" cy="24" r="22.5" fill="none" stroke="#fff" strokeOpacity="0.35" />

        {/* Antenna with a tiny paper plane */}
        <path d="M24 13.8V10.4" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        <g transform="translate(19.7 3.1) scale(0.36)">
          <path d="M22 2 15 22 11 13 2 9Z" fill="#ffe3a8" />
        </g>

        {/* Ears */}
        <rect x="6.8" y="22" width="4" height="9" rx="2" fill="#fff" fillOpacity="0.9" />
        <rect x="37.2" y="22" width="4" height="9" rx="2" fill="#fff" fillOpacity="0.9" />

        {/* Head, visor, eyes, smile */}
        <rect x="10.5" y="13.8" width="27" height="23" rx="9" fill="#fff" />
        <rect x="14" y="18.6" width="20" height="13" rx="6.5" fill={`url(#${uid}-visor)`} />
        <rect x="18.4" y="21.6" width="3.6" height="5.6" rx="1.8" fill="#ffe3a8" />
        <rect x="26" y="21.6" width="3.6" height="5.6" rx="1.8" fill="#ffe3a8" />
        <path d="M20.8 29.3c1.8 1.3 4.8 1.3 5.6 0" fill="none" stroke="#ffe3a8" strokeWidth="1.3" strokeLinecap="round" strokeOpacity="0.9" />
      </svg>
    </span>
  );
}
