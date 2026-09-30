import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Browse Travel Packages | Plan To Travel",
  description:
    "Discover curated trip packages from travel agencies on Plan To Travel — compare destinations, durations and prices, and enquire directly.",
  alternates: { canonical: "/packages" },
  openGraph: {
    title: "Browse Travel Packages | Plan To Travel",
    description: "Discover curated trip packages from travel agencies — compare destinations, durations and prices.",
    url: "/packages",
    type: "website",
  },
};

export default function PackagesLayout({ children }: { children: ReactNode }) {
  return children;
}
