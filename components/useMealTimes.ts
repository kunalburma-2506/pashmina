"use client";
import { useEffect, useState } from "react";
import type { SupabaseClient } from "@/lib/supabase/browser";
import { DEFAULT_TIMES, type MealTime } from "@/lib/serving";

const KEY = "pashmina-times";

function savedTimes(): MealTime[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as MealTime[] | null;
    return Array.isArray(v) && v.length === 4 ? v : null;
  } catch {
    return null;
  }
}

/** The hostel's serving times: the saved ones straight away, then the live ones. */
export function useMealTimes(supabase: SupabaseClient | null, online: boolean): MealTime[] {
  const [times, setTimes] = useState(DEFAULT_TIMES);
  useEffect(() => {
    const saved = savedTimes();
    if (saved) setTimes(saved);
  }, []);
  useEffect(() => {
    if (!supabase || !online) return;
    let cancelled = false;
    supabase
      .from("meal_times")
      .select("type, serve_from, serve_to")
      .limit(4)
      .then(({ data }) => {
        if (cancelled || data?.length !== 4) return;
        setTimes(data);
        try {
          localStorage.setItem(KEY, JSON.stringify(data));
        } catch {
          // storage full: fine
        }
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, online]);
  return times;
}
