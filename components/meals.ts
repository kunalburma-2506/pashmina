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

const cacheKey = (studentId: string, from: string, to: string) => `pashmina-meals:${studentId}:${from}:${to}`;

function readCache(studentId: string, from: string, to: string): MealWithStatus[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(cacheKey(studentId, from, to)) ?? "null");
    return Array.isArray(v) ? (v as MealWithStatus[]) : null;
  } catch {
    return null;
  }
}

/**
 * Loads meals between two dates plus this student's booking for each.
 * Saves a copy on the phone (per student) so the menu still shows offline.
 * `offline: true` means the list came from that saved copy (or is empty).
 */
export async function loadMeals(
  supabase: SupabaseClient,
  studentId: string,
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
    const result = ((meals ?? []) as MealRow[]).map((m) => ({ ...m, status: statusOf.get(m.id) ?? "booked" }));
    try {
      localStorage.setItem(cacheKey(studentId, from, to), JSON.stringify(result));
    } catch {
      // storage full: fine, we just can't show it offline later
    }
    return { meals: result, offline: false };
  } catch {
    return { meals: readCache(studentId, from, to) ?? [], offline: true };
  }
}

/** Update one meal in the saved copy (after a skip/undo), so offline views stay right. */
export function updateCachedStatus(studentId: string, from: string, to: string, mealId: string, status: BookingStatus) {
  const cached = readCache(studentId, from, to);
  if (!cached) return;
  try {
    localStorage.setItem(cacheKey(studentId, from, to), JSON.stringify(cached.map((m) => (m.id === mealId ? { ...m, status } : m))));
  } catch {
    // ignore
  }
}

export function isOpen(meal: { cutoff_at: string; closed: boolean }, now = Date.now()): boolean {
  return !meal.closed && now < new Date(meal.cutoff_at).getTime();
}

export function menuText(meal: MealRow): string {
  return meal.menu_items?.map((i) => i.name).join(", ") || "Menu coming soon";
}
