import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "AI Trip Planner for Travel Agencies | Plan To Travel",
  description:
    "Add a branded AI trip planner to your travel agency's website in one line of code. Turn visitors into leads with instant flights, hotels and day-by-day itineraries — free trial credits included.",
  alternates: { canonical: "/for-agencies" },
  openGraph: {
    title: "AI Trip Planner for Travel Agencies | Plan To Travel",
    description:
      "Add a branded AI trip planner to your travel agency's website in one line of code. Turn visitors into leads and booked trips.",
    url: "/for-agencies",
    type: "website",
  },
};

export default function ForAgenciesLayout({ children }: { children: ReactNode }) {
  return children;
}
