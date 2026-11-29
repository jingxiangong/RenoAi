import type { Metadata, Viewport } from "next";
import "./globals.css";
import { auth } from "@/auth";
import { LocalStoreProvider } from "@/features/account-data/context";
import { accountForSession } from "@/server/account";

export const metadata: Metadata = {
  title: "RenoAI — Home repair, made clear",
  description: "Turn a photo and a few words into a contractor-ready repair brief.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#f4f1ea" };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const account = accountForSession(await auth());
  return (
    <html lang="en">
      <body><LocalStoreProvider scope={account?.scope ?? null} verifiedLegacyScope={account?.legacyScope}>{children}</LocalStoreProvider></body>
    </html>
  );
}
