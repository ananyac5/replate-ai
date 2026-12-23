import type { Metadata } from "next";
import { Geist, Geist_Mono, Fraunces } from "next/font/google";
import "./globals.css";
import "./themes.css";
import { ThemeScript } from "../components/theme/ThemeScript.tsx";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Expressive editorial display face (SIL OFL, free). next/font self-hosts it at
// build time — no runtime external request and no package dependency.
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  title: "RePlate AI — Intelligent food rescue",
  description:
    "Budget-aware meal planning that rescues the food you already have before it expires.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // data-theme defaults to the provisional default (matcha); ThemeScript
    // replaces it from localStorage BEFORE paint, so there is no flash and the
    // server/client markup matches (both render with the matcha attribute, which
    // the inline script may then swap before React hydrates).
    <html
      lang="en"
      data-theme="matcha"
      className={`${geistSans.variable} ${geistMono.variable} ${fraunces.variable}`}
      suppressHydrationWarning
    >
      <head>
        <ThemeScript />
      </head>
      <body>{children}</body>
    </html>
  );
}
