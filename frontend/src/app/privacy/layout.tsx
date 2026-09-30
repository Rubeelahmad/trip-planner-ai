import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Privacy Policy | Plan To Travel",
  description: "How Plan To Travel collects, uses, and protects your data.",
  alternates: { canonical: "/privacy" },
  robots: { index: false, follow: true },
};

export default function PrivacyLayout({ children }: { children: ReactNode }) {
  return children;
}
