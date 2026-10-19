import { useId } from "react";

export type HeroSceneName = "sunset" | "night" | "city" | "dawn" | "ocean" | "flight";

interface ScenePalette {
  stops: [number, string][];
  sun: { x: number; y: number; r: number };
  /** far / middle / near land layers, then the sea gradient (top, bottom) and the foreground shore. */
  land: [string, string, string];
  sea: [string, string];
  shore: string;
}

const PURPLE = { land: ["#6A2B6C", "#3A1850", "#150A2A"] as [string, string, string], sea: ["#7A2A62", "#150A2A"] as [string, string], shore: "#150A2A" };

const SKY: Record<HeroSceneName, ScenePalette> = {
  sunset: {
    stops: [[0, "#0F0824"], [0.4, "#3F1257"], [0.68, "#B92C6C"], [0.88, "#F29A67"], [1, "#F8D29A"]],
    sun: { x: 1010, y: 560, r: 64 },
    ...PURPLE,
  },
  night: {
    stops: [[0, "#080418"], [0.55, "#2A1052"], [1, "#B7306F"]],
    sun: { x: 1180, y: 150, r: 34 },
    ...PURPLE,
  },
  city: {
    stops: [[0, "#0A0620"], [0.5, "#3A1255"], [0.8, "#C2316F"], [1, "#F6A56B"]],
    sun: { x: 1120, y: 470, r: 58 },
    ...PURPLE,
  },
  dawn: {
    stops: [[0, "#1B0F44"], [0.4, "#7A2573"], [0.72, "#F0707A"], [1, "#FFD39A"]],
    sun: { x: 900, y: 560, r: 56 },
    ...PURPLE,
  },
  flight: {
    stops: [[0, "#0c0620"], [0.38, "#2d1056"], [0.64, "#9a1a6e"], [0.86, "#ff7a59"], [1, "#ffd9a0"]],
    sun: { x: 1010, y: 650, r: 52 },
    ...PURPLE,
  },
  ocean: {
    stops: [[0, "#05243a"], [0.42, "#0d6285"], [0.74, "#33b0b0"], [0.92, "#f4cf94"], [1, "#fbe3b4"]],
    sun: { x: 960, y: 560, r: 60 },
    land: ["#1a7390", "#0e4f6e", "#07293d"],
    sea: ["#1c86a0", "#06263a"],
    shore: "#07293d",
  },
};

/** Cloud bank for the flight scene: overlapping circles read as one soft
 * layer. [cx, cy, r]. Deterministic — no randomness, so SSR and client match. */
const CLOUDS_BACK: [number, number, number][] = [
  [60, 770, 70], [170, 750, 90], [300, 775, 80], [430, 745, 100], [580, 770, 85], [700, 750, 95],
  [840, 775, 80], [970, 745, 105], [1110, 770, 85], [1240, 752, 95], [1370, 775, 85], [1440, 760, 70],
];
const CLOUDS_FRONT: [number, number, number][] = [
  [20, 830, 80], [150, 815, 95], [290, 840, 85], [430, 812, 100], [580, 838, 90], [720, 818, 105],
  [870, 842, 88], [1010, 815, 100], [1160, 840, 92], [1300, 818, 100], [1440, 835, 85],
];

/** A top-down airliner pointing right, centred on the origin (~128 units long). */
function Airliner() {
  return (
    <g fill="#fff">
      <path d="M62 0C42-7.5-38-8-64-3.2v6.4C-38 8 42 7.5 62 0Z" />
      <path d="M12-5-18-48-31-48-16-5Z" />
      <path d="M12 5-18 48-31 48-16 5Z" />
      <path d="M-50-3.4-64-19-70-19-62-3.4Z" />
      <path d="M-50 3.4-64 19-70 19-62 3.4Z" />
      <ellipse cx="-4" cy="-24" rx="6.5" ry="3" />
      <ellipse cx="-4" cy="24" rx="6.5" ry="3" />
    </g>
  );
}

const STARS = [
  [120, 90, 1.5], [300, 150, 1], [520, 70, 1.6], [760, 120, 1], [980, 60, 1.4], [1180, 140, 1], [1340, 80, 1.6], [640, 210, 1],
];

/** Decorative full-bleed travel scenery (layered SVG, no image files) for
 * hero sections — drop it as the first child of a `relative overflow-hidden`
 * container. Pure artwork: swap for real photography by replacing this
 * component's output with an <img>/next/image under the same container. */
export default function HeroScene({
  scene = "sunset",
  shade = "left",
}: {
  scene?: HeroSceneName;
  /** Darkening overlay that keeps text legible: from the left edge, from the bottom, or none. */
  shade?: "left" | "bottom" | "none";
}) {
  const uid = useId().replace(/:/g, "");
  const sky = SKY[scene];
  const horizon = 600;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <svg
        viewBox="0 0 1440 860"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        className="absolute inset-0 h-full w-full"
      >
        <defs>
          <linearGradient id={`${uid}-sky`} x1="0" y1="0" x2="0" y2="1">
            {sky.stops.map(([o, c]) => (
              <stop key={o} offset={o} stopColor={c} />
            ))}
          </linearGradient>
          <radialGradient id={`${uid}-sun`} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#FFF3D6" />
            <stop offset="0.35" stopColor="#FFC98A" stopOpacity="0.9" />
            <stop offset="1" stopColor="#FF8F6B" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`${uid}-sea`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={sky.sea[0]} />
            <stop offset="1" stopColor={sky.sea[1]} />
          </linearGradient>
        </defs>
        <rect width="1440" height="860" fill={`url(#${uid}-sky)`} />
        <g fill="#FFFFFF" opacity="0.7">
          {STARS.map(([x, y, r]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />
          ))}
        </g>
        <circle cx={sky.sun.x} cy={sky.sun.y} r={sky.sun.r * 4} fill={`url(#${uid}-sun)`} />
        <circle cx={sky.sun.x} cy={sky.sun.y} r={sky.sun.r} fill="#FFF1D2" />

        {scene === "flight" ? (
          <>
            <defs>
              <linearGradient id={`${uid}-trail`} gradientUnits="userSpaceOnUse" x1="150" y1="0" x2="720" y2="0">
                <stop offset="0" stopColor="#fff" stopOpacity="0" />
                <stop offset="1" stopColor="#fff" stopOpacity="0.9" />
              </linearGradient>
            </defs>
            {/* faint alternative routes */}
            <path d="M260 700Q760 300 1340 640" fill="none" stroke="#fff" strokeOpacity="0.14" strokeWidth="1.5" strokeDasharray="2 10" strokeLinecap="round" />
            <path d="M60 560Q600 120 1180 330" fill="none" stroke="#fff" strokeOpacity="0.12" strokeWidth="1.5" strokeDasharray="2 10" strokeLinecap="round" />
            {/* the booked route: dotted arc, contrail up to the plane */}
            <path d="M150 640Q720 170 1290 470" fill="none" stroke="#ffd9a0" strokeOpacity="0.85" strokeWidth="2.4" strokeDasharray="2 12" strokeLinecap="round" />
            <path d="M150 640Q435 405 720 362.5" fill="none" stroke={`url(#${uid}-trail)`} strokeWidth="4" strokeLinecap="round" />
            {/* origin and destination */}
            {[[150, 640], [1290, 470]].map(([x, y]) => (
              <g key={x}>
                <circle cx={x} cy={y} r="20" fill="#ffd9a0" fillOpacity="0.18" />
                <circle cx={x} cy={y} r="11" fill="#ffd9a0" fillOpacity="0.35" />
                <circle cx={x} cy={y} r="5.5" fill="#fff" />
              </g>
            ))}
            {/* planes */}
            <g transform="translate(355 496) rotate(-30) scale(0.42)" opacity="0.7"><Airliner /></g>
            <g transform="translate(720 362.5) rotate(-8.5) scale(0.95)"><Airliner /></g>
            {/* cloud banks */}
            <g fill="#ffd9ec" fillOpacity="0.16">
              {CLOUDS_BACK.map(([cx, cy, r]) => <ellipse key={`b${cx}`} cx={cx} cy={cy - 10} rx={r * 1.9} ry={r * 0.5} />)}
            </g>
            <g fill="#1a0a3a" fillOpacity="0.9">
              {CLOUDS_FRONT.map(([cx, cy, r]) => <ellipse key={`f${cx}`} cx={cx} cy={cy + 8} rx={r * 1.9} ry={r * 0.46} />)}
            </g>
          </>
        ) : scene === "city" ? (
          <>
            <g fill="#2A0F44" opacity="0.9">
              {[[40, 520, 70], [130, 470, 60], [210, 560, 90], [320, 430, 64], [400, 510, 80], [500, 580, 100], [620, 480, 56], [700, 540, 84], [800, 440, 70], [890, 560, 90], [1000, 500, 64], [1090, 580, 100], [1210, 460, 76], [1300, 540, 90]].map(([x, y, w]) => (
                <rect key={x} x={x} y={y} width={w} height={860 - y} />
              ))}
            </g>
            <g fill="#150A2A">
              {[[0, 640, 110], [100, 600, 80], [190, 660, 130], [330, 590, 70], [420, 650, 120], [560, 610, 90], [670, 665, 140], [830, 600, 80], [930, 650, 120], [1070, 620, 90], [1180, 660, 130], [1320, 610, 120]].map(([x, y, w]) => (
                <rect key={x} x={x} y={y} width={w} height={860 - y} />
              ))}
            </g>
          </>
        ) : (
          <>
            <path d="M0 590 L140 500 L260 570 L420 450 L560 560 L700 490 L860 590 L1010 510 L1180 600 L1320 520 L1440 580 L1440 700 L0 700Z" fill={sky.land[0]} opacity="0.85" />
            <path d="M0 650 L180 560 L340 640 L520 540 L700 650 L900 580 L1100 660 L1300 570 L1440 640 L1440 760 L0 760Z" fill={sky.land[1]} />
            <rect y={horizon + 90} width="1440" height="170" fill={`url(#${uid}-sea)`} />
            <g fill="#FFD9A0" opacity="0.5">
              <rect x={sky.sun.x - 80} y="705" width="160" height="3" />
              <rect x={sky.sun.x - 110} y="722" width="220" height="3" />
              <rect x={sky.sun.x - 60} y="740" width="120" height="3" />
              <rect x={sky.sun.x - 130} y="760" width="260" height="2" />
            </g>
            <path d="M0 760 L240 700 L420 750 L640 690 L860 760 L1100 710 L1440 770 L1440 860 L0 860Z" fill={sky.shore} />
          </>
        )}
      </svg>
      {shade !== "none" && (
        <div
          aria-hidden
          className={
            shade === "left"
              ? "absolute inset-0 bg-linear-to-r from-[#0f0824]/85 via-[#0f0824]/45 to-[#0f0824]/5"
              : "absolute inset-0 bg-linear-to-b from-[#0f0824]/10 to-[#0f0824]/70"
          }
        />
      )}
    </div>
  );
}
