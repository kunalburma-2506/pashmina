"use client";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BookingStatus } from "@/lib/rules/booking";

export interface MealRow {
  id: string;
  date: string;
  type: string;
  cutoff_at: string;
  price_paise: number;
  closed: boolean;
  menu_items: { name: string; diet_tag: string | null }[];
}

export interface MealWithStatus extends MealRow {
  status: BookingStatus;
}

const CACHE_KEY = "pashmina-meals";

/**
 * Loads meals between two dates plus my booking for each.
 * Saves a copy on the phone so the menu still shows when offline.
 */
export async function loadMeals(
  supabase: SupabaseClient,
  from: string,
  to: string,
): Promise<{ meals: MealWithStatus[]; offline: boolean }> {
  try {
    const { data: meals, error } = await supabase
      .from("meals")
      .select("id, date, type, cutoff_at, price_paise, closed, menu_items(name, diet_tag)")
      .gte("date", from)
      .lte("date", to)
      .order("cutoff_at");
    if (error) throw error;
    const ids = (meals ?? []).map((m) => m.id);
    const { data: bookings, error: bErr } = ids.length
      ? await supabase.from("bookings").select("meal_id, status").in("meal_id", ids)
      : { data: [], error: null };
    if (bErr) throw bErr;
    const statusOf = new Map((bookings ?? []).map((b) => [b.meal_id as string, b.status as BookingStatus]));
    // Booking rule 1: no row means booked.
    const result = (meals as MealRow[]).map((m) => ({ ...m, status: statusOf.get(m.id) ?? "booked" }));
    localStorage.setItem(`${CACHE_KEY}:${from}:${to}`, JSON.stringify(result));
    return { meals: result, offline: false };
  } catch {
    const cached = localStorage.getItem(`${CACHE_KEY}:${from}:${to}`);
    return { meals: cached ? (JSON.parse(cached) as MealWithStatus[]) : [], offline: true };
  }
}

export function isOpen(meal: { cutoff_at: string; closed: boolean }, now = Date.now()): boolean {
  return !meal.closed && now < new Date(meal.cutoff_at).getTime();
}

export function menuText(meal: MealRow): string {
  return meal.menu_items.map((i) => i.name).join(", ") || "Menu coming soon";
}
