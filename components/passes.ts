"use client";
// Meal Passes saved on the phone (per student), and fetching them in the background
// while online, so the pass is already there when the student reaches the counter.
import type { SupabaseClient } from "@/lib/supabase/browser";
import { apiFetch } from "./session";

export interface SavedPass {
  token: string;
  mealId: string;
  type: string;
  date: string;
}

const prefix = (studentId: string) => `pashmina-pass:${studentId}:`;

export function savedPass(studentId: string, mealId: string): SavedPass | null {
  try {
    const v = JSON.parse(localStorage.getItem(prefix(studentId) + mealId) ?? "null") as SavedPass | null;
    return v && typeof v.token === "string" ? v : null;
  } catch {
    return null;
  }
}

/** All passes saved for one day (works with no internet at all). */
export function savedPassesForDay(studentId: string, date: string): SavedPass[] {
  const out: SavedPass[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix(studentId))) continue;
      const v = JSON.parse(localStorage.getItem(key) ?? "null") as SavedPass | null;
      if (v && v.date === date && typeof v.token === "string") out.push(v);
    }
  } catch {
    // ignore
  }
  return out;
}

export function forgetPass(studentId: string, mealId: string) {
  try {
    localStorage.removeItem(prefix(studentId) + mealId);
  } catch {
    // ignore
  }
}

/** Old passes (before yesterday) are useless; keep storage small. */
export function pruneOldPasses(studentId: string, keepFrom: string) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix(studentId))) continue;
      const v = JSON.parse(localStorage.getItem(key) ?? "null") as SavedPass | null;
      if (!v || v.date < keepFrom) localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

/** Ask the server for one pass and save it. Returns the pass, or a plain-words problem. */
export async function fetchPass(
  supabase: SupabaseClient,
  studentId: string,
  meal: { id: string; type: string; date: string },
): Promise<{ pass?: SavedPass; problem?: string }> {
  const res = await apiFetch(supabase, `/api/pass?meal=${encodeURIComponent(meal.id)}`);
  const body = (await res.json().catch(() => ({}))) as { token?: string; message?: string };
  if (!res.ok || !body.token) return { problem: body.message ?? "Couldn't make the pass." };
  const pass: SavedPass = { token: body.token, mealId: meal.id, type: meal.type, date: meal.date };
  try {
    localStorage.setItem(prefix(studentId) + meal.id, JSON.stringify(pass));
  } catch {
    // storage full: the pass still shows now
  }
  return { pass };
}

/** Quietly fetch and save passes for meals the student is eating (no errors shown). */
export async function prefetchPasses(
  supabase: SupabaseClient,
  studentId: string,
  meals: { id: string; type: string; date: string; status: string }[],
) {
  const missing = meals.filter((m) => m.status !== "skipped" && !savedPass(studentId, m.id));
  // All at once: at most a day or two of meals. Offline or logged out: try another time.
  await Promise.allSettled(missing.map((meal) => fetchPass(supabase, studentId, meal)));
}
