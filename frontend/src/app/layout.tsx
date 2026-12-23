import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "@/context/AuthContext";
import { WalletProvider } from "@/context/WalletContext";
import { ToastProvider } from "@/context/ToastContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { LocaleProvider } from "@/context/LocaleContext";
import { ThemeScript } from "@/components/theme/ThemeScript";
import { AppShell } from "@/components/layout/AppShell";
import { TelemetryProvider } from "@/components/layout/TelemetryProvider";
import { CommandPaletteProvider } from "@/components/CommandPalette";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "FantasyXI — Premier League Fantasy & Staking Competitions",
  description:
    "Competitive fantasy Premier League platform with non-custodial USDC prize pools, tactical squad pitch management, and live gameweek scoring.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "FantasyXI",
  },
  icons: {
    shortcut: [{ url: "/icons/icon-192.png", type: "image/png" }],
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#059669",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Prevent FOUC by applying theme before React hydrates */}
        <ThemeScript />
      </head>
      <body className="min-h-full flex flex-col bg-[var(--fxi-background)] text-[var(--fxi-foreground)] font-sans selection:bg-[var(--fxi-primary)] selection:text-white">
        <ThemeProvider>
          <AuthProvider>
            <WalletProvider>
              <ToastProvider>
                <TelemetryProvider>
                  <CommandPaletteProvider>
                    <AppShell>{children}</AppShell>
                  </CommandPaletteProvider>
                </TelemetryProvider>
              </ToastProvider>
            </WalletProvider>
          </AuthProvider>
          <LocaleProvider>
            <AuthProvider>
              <WalletProvider>
                <ToastProvider>
                  <TelemetryProvider>
                    <AppShell>{children}</AppShell>
                  </TelemetryProvider>
                </ToastProvider>
              </WalletProvider>
            </AuthProvider>
          </LocaleProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}