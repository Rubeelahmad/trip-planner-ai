import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Your trip proposal | Plan To Travel",
  robots: { index: false, follow: false },
};

export default function ProposalShareLayout({ children }: { children: ReactNode }) {
  return children;
}
