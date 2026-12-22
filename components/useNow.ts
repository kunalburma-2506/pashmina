"use client";
import { useEffect, useState } from "react";

/** The time now, refreshed by itself. null until the page runs on the phone (pages are
 *  built ahead of time, so the built HTML must not contain a time). */
export function useNow(everyMs = 15_000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, everyMs);
    document.addEventListener("visibilitychange", tick); // a phone that slept has an old time
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [everyMs]);
  return now;
}
