import type { Metadata } from "next";
import type { ReactNode } from "react";
import DashboardShell from "@/components/dashboard/DashboardShell";

export const metadata: Metadata = {
  title: "Admin — Plan To Travel",
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <DashboardShell area="admin">{children}</DashboardShell>;
}
