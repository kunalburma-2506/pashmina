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

const title = "Pashmina: hostel mess";
const description = "Meals on by default, skip in one tap, and always know where your money is.";

// What an iPhone shows while the app opens from the home screen. It only uses a picture that
// fits its screen exactly: width, height, and pixels per point. (Android makes its own.)
const IPHONES = [
  [375, 667, 2], [414, 736, 3], [375, 812, 3], [414, 896, 2], [414, 896, 3], [390, 844, 3],
  [393, 852, 3], [402, 874, 3], [420, 912, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3],
];
const startupImage = IPHONES.map(([w, h, dots]) => ({
  url: `/opening/${w * dots}x${h * dots}.png`,
  media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dots}) and (orientation: portrait)`,
}));

export const metadata: Metadata = {
  title,
  description,
  // The picture in a chat when someone shares the link. Chat apps need its full address.
  metadataBase: new URL(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL ?? "pashmina-lovat.vercel.app"}`),
  openGraph: { title, description, siteName: "Pashmina", type: "website", locale: "en_IN", images: [{ url: "/share.png", width: 1200, height: 630, alt: "Pashmina" }] },
  twitter: { card: "summary_large_image" },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/logo-192.png", sizes: "192x192", type: "image/png" },
      { url: "/logo.svg", sizes: "any", type: "image/svg+xml" },
    ],
    apple: "/logo-180.png",
  },
  // On an iPhone home screen it opens like an app, under this name.
  appleWebApp: { capable: true, title: "Pashmina", statusBarStyle: "black-translucent", startupImage },
  other: {
    // Which app version made this page. The offline helper only saves pages of its own version.
    "pashmina-build": process.env.PASHMINA_BUILD_ID ?? "dev",
    // Next.js writes only the new name of this tag; iPhones may need the old one for the opening pictures.
    "apple-mobile-web-app-capable": "yes",
  },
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
