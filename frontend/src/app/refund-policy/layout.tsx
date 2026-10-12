import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Refund Policy | Plan To Travel",
  description: "How refunds work for Plan To Travel subscription plans and credit packs — eligibility, calculation, and fees.",
  alternates: { canonical: "/refund-policy" },
  robots: { index: false, follow: true },
};

export default function RefundPolicyLayout({ children }: { children: ReactNode }) {
  return children;
}
