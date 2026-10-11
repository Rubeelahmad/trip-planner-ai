"use client";

// Leaflet touches `window`/`document` as soon as it's imported, so the
// real HotelMap must never run during Next's server render pass.
import dynamic from "next/dynamic";

const HotelMapLazy = dynamic(() => import("./HotelMap"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse rounded-2xl bg-foreground/6" />,
});

export default HotelMapLazy;
export type { MapPin } from "./HotelMap";
