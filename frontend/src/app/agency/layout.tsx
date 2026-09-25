import type { Metadata } from "next";
import type { ReactNode } from "react";
import DashboardShell from "@/components/dashboard/DashboardShell";

export const metadata: Metadata = {
  title: "Agency dashboard — Plan To Travel",
};

export default function AgencyLayout({ children }: { children: ReactNode }) {
  return <DashboardShell area="agency">{children}</DashboardShell>;
}
