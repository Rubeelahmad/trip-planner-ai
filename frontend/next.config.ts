import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Safe on every page, including the traveler planner that agencies embed in
// an iframe on their own sites (so framing is NOT blocked globally). A strict
// script-src CSP needs per-request nonces and is deliberately not attempted
// here — these directives close the injection holes that don't depend on it.
const baseHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(self), payment=(self)" },
  { key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; form-action 'self'" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

// Dashboards and auth screens are never legitimately framed — blocking it
// stops clickjacking of admin / billing actions.
const noFramingHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value: "base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'none'",
  },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: baseHeaders },
      ...["/admin/:path*", "/agency/:path*", "/login", "/signup"].map((source) => ({
        source,
        headers: noFramingHeaders,
      })),
    ];
  },
  async redirects() {
    return [
      // The Popular Searches page used to live at /quick (back when it
      // was the Quick Plan AI form) — kept as a redirect so any existing
      // bookmark/link to it still lands somewhere real.
      { source: "/quick", destination: "/popular-searches", permanent: true },
    ];
  },
};

export default nextConfig;
