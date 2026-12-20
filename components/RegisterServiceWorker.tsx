"use client";
import { useEffect } from "react";

// Installs public/sw.js so the app opens even on bad hostel wifi.
export default function RegisterServiceWorker() {
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  return null;
}
