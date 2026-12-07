import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { AppProviders } from "@/providers/app-providers";

// Self-hosted from npm (@fontsource-variable) so builds never depend on a font CDN.
const body = localFont({
  src: "../node_modules/@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2",
  variable: "--font-sans", display: "swap", weight: "300 900",
});
const display = localFont({
  src: "../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2",
  variable: "--font-display", display: "swap", weight: "200 800",
});

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://zuria.vercel.app";
const OG_TITLE = "ZURIA — AI Business Assistant for African Businesses";
const OG_DESC = "AI Business Assistant with WhatsApp + Telegram integration. Track sales, debts & profit in your language — no accountant needed. Built for Ghanaian traders.";

export const metadata: Metadata = {
  title: OG_TITLE,
  description: OG_DESC,
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "ZURIA",
  },
  openGraph: {
    title: OG_TITLE,
    description: OG_DESC,
    url: APP_URL,
    siteName: "ZURIA",
    type: "website",
    locale: "en_GH",
  },
  twitter: {
    card: "summary",
    title: OG_TITLE,
    description: OG_DESC,
  },
  metadataBase: new URL(APP_URL),
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#F4F5F1",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${body.variable} ${display.variable} font-sans antialiased`} suppressHydrationWarning>
        <AppProviders>
          {children}
        </AppProviders>
      </body>
    </html>
  );
}
