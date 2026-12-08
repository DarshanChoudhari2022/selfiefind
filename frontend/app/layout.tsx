import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SelfieFind: find your event photos with a selfie",
  description: "Scan the QR, take a selfie, get every photo you are in.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#b4235a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
