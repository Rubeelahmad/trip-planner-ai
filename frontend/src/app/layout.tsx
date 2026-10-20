import type { Metadata } from "next";
import { Cairo, Fraunces, Inter, Plus_Jakarta_Sans } from "next/font/google";
import { THEME_INIT_SCRIPT } from "@/components/ThemeToggle";
import { LANG_INIT_SCRIPT, LanguageProvider } from "@/lib/i18n/LanguageProvider";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

// Serif display face for hero headlines and big numerals — the "premium"
// counterpart to Inter's body text. Latin only; Arabic headlines keep Cairo.
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  axes: ["opsz"],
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

// The wordmark face: a clean geometric sans, close to the lettering of the Plan To Travel logo.
const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
  weight: ["500", "700", "800"],
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "Plan To Travel — The AI Travel Platform for Agencies",
  description:
    "Plan To Travel is the AI travel platform for agencies and travellers: an agentic planner that searches live flights, hotels and weather, builds day-by-day itineraries, and turns every visit into a lead or a booking.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${cairo.variable} ${fraunces.variable} ${jakarta.variable} h-full antialiased`} suppressHydrationWarning>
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
