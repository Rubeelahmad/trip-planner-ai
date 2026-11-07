import type { Metadata } from "next";
import ContactPageClient from "./ContactPageClient";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";
const title = "Contact Plan to Travel | AI Travel Technology & Agency Solutions";
const description =
  "Get in touch with Plan to Travel to explore AI-powered travel planning, agency websites, WhatsApp automation, and intelligent travel sales solutions.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: `${siteUrl}/contact` },
  openGraph: { title, description, url: `${siteUrl}/contact`, type: "website", siteName: "Plan to Travel" },
  twitter: { card: "summary_large_image", title, description },
};

export default function ContactPage() {
  return <ContactPageClient />;
}
