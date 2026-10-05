import type { Metadata } from "next";
import { Cairo, Inter } from "next/font/google";
import { THEME_INIT_SCRIPT } from "@/components/ThemeToggle";
import { LANG_INIT_SCRIPT, LanguageProvider } from "@/lib/i18n/LanguageProvider";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

// Inter has no Arabic glyphs — without an Arabic-supporting font, RTL text
// would silently fall back to whatever generic font the OS picks, off the
// design system entirely. Cairo pairs well with Inter's weight/x-height
// and covers both Arabic and Latin, so it's used for BOTH under
// dir="rtl" (see globals.css's [dir="rtl"] --font-sans override) rather
// than mixing two different Latin fonts mid-layout.
const cairo = Cairo({
  variable: "--font-cairo",
  subsets: ["arabic", "latin"],
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "Plan To Travel — Agentic Trip Planner",
  description:
    "Plan real trips in seconds. Plan To Travel autonomously searches flights, hotels, weather, and currency data to build your itinerary.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${cairo.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        {/* Applied before paint so the page never flashes the wrong theme
            (or the wrong language/text-direction) on load — must run
            synchronously, ahead of hydration. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: LANG_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <LanguageProvider>{children}</LanguageProvider>
      </body>
    </html>
  );
}
