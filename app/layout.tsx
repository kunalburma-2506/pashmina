import type { Metadata, Viewport } from "next";
import RegisterServiceWorker from "@/components/RegisterServiceWorker";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pashmina — hostel mess, calmly",
  description: "Meals on by default, skip in one tap, and always know where your money is.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg" },
  // Which app version made this page. The offline helper only saves pages of its own version.
  other: { "pashmina-build": process.env.PASHMINA_BUILD_ID ?? "dev" },
};

export const viewport: Viewport = {
  themeColor: "#4A2C2A",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="weave" aria-hidden />
        {children}
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
