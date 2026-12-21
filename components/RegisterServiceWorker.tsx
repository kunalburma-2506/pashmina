"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Ask the offline helper to keep the code files this page has loaded. onReady runs
 * only when the helper of THIS app version confirms everything was saved.
 */
export function keepLoadedFilesOffline(onReady?: () => void) {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.ready
    .then((reg) => {
      const worker = navigator.serviceWorker.controller ?? reg.active;
      const urls = performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .filter((u) => u.startsWith(`${location.origin}/_next/static/`));
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => {
        if (e.data?.ok && e.data?.build === process.env.PASHMINA_BUILD_ID) onReady?.();
      };
      worker?.postMessage({ type: "cache-urls", urls: [...urls, location.origin + location.pathname] }, [channel.port2]);
    })
    .catch(() => {});
}

// Installs the offline helper (/sw.js) so the app opens even on bad hostel wifi,
// and after each page change asks it to keep that page and its code files.
// (Production builds only: `npm run build` then `npm run start`.)
export default function RegisterServiceWorker() {
  const pathname = usePathname();

  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    const id = setTimeout(() => keepLoadedFilesOffline(), 1500); // let the page finish loading first
    return () => clearTimeout(id);
  }, [pathname]);

  return null;
}
