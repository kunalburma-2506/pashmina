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

// ONE saved copy per student (meal id -> meal), shared by Today, Loom and Pass,
// so a skip made on one screen is right on the others too when offline.
const cacheKey = (studentId: string) => `pashmina-meals:${studentId}`;

function readCache(studentId: string): Record<string, MealWithStatus> {
  try {
    const v = JSON.parse(localStorage.getItem(cacheKey(studentId)) ?? "null");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, MealWithStatus>) : {};
  } catch {
    return {};
  }
}

function writeCache(studentId: string, map: Record<string, MealWithStatus>) {
  try {
    localStorage.setItem(cacheKey(studentId), JSON.stringify(map));
  } catch {
    // storage full: fine, we just can't show it offline later
  }
}

function inRange(map: Record<string, MealWithStatus>, from: string, to: string): MealWithStatus[] {
  return Object.values(map)
    .filter((m) => m.date >= from && m.date <= to)
    .sort((a, b) => a.cutoff_at.localeCompare(b.cutoff_at));
}

/** The meals this phone has saved between two dates (no network). */
export function savedMeals(studentId: string, from: string, to: string): MealWithStatus[] {
  return inRange(readCache(studentId), from, to);
}

/**
 * Loads meals between two dates plus this student's booking for each.
 * Saves them on the phone so the menu still shows offline.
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
      .select("id, date, type, cutoff_at, price_paise, closed, menu_items(name, diet_tag, position)")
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
    const result = ((meals ?? []) as (MealRow & { menu_items: { position: number }[] })[]).map((m) => ({ ...m, menu_items: [...m.menu_items].sort((a, b) => a.position - b.position), status: statusOf.get(m.id) ?? "booked" }));
    // Save: replace this date range, keep other dates, forget anything before yesterday.
    const map = readCache(studentId);
    const yesterday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - 86_400_000));
    for (const [id, m] of Object.entries(map)) {
      if ((m.date >= from && m.date <= to) || m.date < yesterday) delete map[id];
    }
    for (const m of result) map[m.id] = m;
    writeCache(studentId, map);
    return { meals: result, offline: false };
  } catch {
    return { meals: savedMeals(studentId, from, to), offline: true };
  }
}

/** Update one meal in the saved copy (after a skip/undo), so offline views stay right. */
export function updateCachedStatus(studentId: string, mealId: string, status: BookingStatus) {
  const map = readCache(studentId);
  if (!map[mealId]) return;
  map[mealId] = { ...map[mealId], status };
  writeCache(studentId, map);
}

export function isOpen(meal: { cutoff_at: string; closed: boolean }, now = Date.now()): boolean {
  return !meal.closed && now < new Date(meal.cutoff_at).getTime();
}

export function menuText(meal: MealRow): string {
  return meal.menu_items?.map((i) => i.name).join(", ") || "Menu not added yet";
}
