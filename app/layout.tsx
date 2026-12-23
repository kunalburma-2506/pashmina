import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { preconnect } from "react-dom";
import Nav from "@/components/Nav";
import RegisterServiceWorker from "@/components/RegisterServiceWorker";
import "./globals.css";

// Anek Latin, by the Indian type foundry Ek Type (open licence: app/fonts/OFL.txt). Kept in
// the project, so building needs no internet and the offline copy has it too.
// Cut down to the letters, weights (400-700) and widths (100-125%) the app uses.
const anek = localFont({
  src: "./fonts/anek-latin.woff2",
  weight: "400 700",
  declarations: [{ prop: "font-stretch", value: "100% 125%" }],
  variable: "--font-anek",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Pashmina: hostel mess",
  description: "Meals on by default, skip in one tap, and always know where your money is.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon-180.png" },
  // On an iPhone home screen it opens like an app, under this name.
  appleWebApp: { capable: true, title: "Pashmina", statusBarStyle: "black-translucent" },
  // Which app version made this page. The offline helper only saves pages of its own version.
  other: { "pashmina-build": process.env.PASHMINA_BUILD_ID ?? "dev" },
};

export const viewport: Viewport = {
  themeColor: "#0D0F18",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Start the connection to the database while the page is still loading.
  const database = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (database) preconnect(new URL(database).origin, { crossOrigin: "anonymous" });
  return (
    <html lang="en" className={anek.variable}>
      <body>
        {children}
        <Nav />
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
