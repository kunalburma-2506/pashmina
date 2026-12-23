"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Ask the offline helper to keep the code files this page has loaded. onReady runs
 * only when the helper has checked that this page, with every code file it needs, is
 * saved on this phone.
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
        if (e.data?.ok) onReady?.();
      };
      worker?.postMessage(
        { type: "cache-urls", urls, path: location.pathname, build: process.env.PASHMINA_BUILD_ID },
        [channel.port2],
      );
    })
    .catch(() => {});
}

const RETRY_MS = 30_000;
const UPDATE_CHECK_MS = 30 * 60_000;
const FIRST_INSTALL_MS = 4000;

// Installs the offline helper (/sw.js) so the app opens even on bad hostel wifi,
// and after each page change asks it to keep that page and its code files.
// (Production builds only: `npm run build` then `npm run start`.)
export default function RegisterServiceWorker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    // Installing needs every page and code file, so on bad wifi it can fail. The
    // browser only tries again after a reload, and a counter stays open all day: so
    // keep trying until it's there, and look for a new version now and then.
    let lastCheck = Date.now();
    const install = () => navigator.serviceWorker.register("/sw.js").catch(() => {});
    const check = async () => {
      if (!navigator.onLine) return;
      const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
      if (!reg) {
        install();
      } else if (reg.active && !reg.installing && Date.now() - lastCheck > UPDATE_CHECK_MS) {
        lastCheck = Date.now();
        reg.update().catch(() => {});
      }
    };
    // Saving the whole app takes the connection for a while: let this page finish first.
    const first = setTimeout(install, FIRST_INSTALL_MS);
    const id = setInterval(check, RETRY_MS);
    window.addEventListener("online", check);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      window.removeEventListener("online", check);
    };
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    const id = setTimeout(() => keepLoadedFilesOffline(), 1500); // let the page finish loading first
    return () => clearTimeout(id);
  }, [pathname]);

  return null;
}
