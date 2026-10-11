import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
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
