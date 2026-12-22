"use client";
// Skip a meal or put it back, from any screen. Shows the change at once, puts it back if
// the server says no, and never guesses when no answer arrives.
import { useState } from "react";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";
import { updateCachedStatus, type MealWithStatus } from "./meals";
import { forgetPass, prefetchPasses } from "./passes";
import type { MealsState } from "./useMeals";
import { istDate, istTime, newTapKey, withRetry, type StudentState } from "./useStudent";

type RpcResult = { ok: true; status: string } | { ok: false; reason: RefuseReason | "not_linked" | "bad_key" | "bad_status" };
export type Wanted = "booked" | "skipped";

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function useBooking({ supabase, studentId }: StudentState, { setMeals, refresh }: MealsState, say: (text: string) => void) {
  const [pending, setPending] = useState<Set<string>>(new Set());

  async function choose(meal: MealWithStatus, wanted: Wanted) {
    if (!supabase || !studentId || pending.has(meal.id) || meal.status === wanted) return;
    const before = meal.status;
    const show = (status: MealWithStatus["status"]) => setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status } : m)));
    const saved = () => {
      show(wanted);
      updateCachedStatus(studentId, meal.id, wanted);
      if (wanted === "skipped") forgetPass(studentId, meal.id);
      else if (meal.date <= istDate(1)) prefetchPasses(supabase, studentId, [{ ...meal, status: wanted }]);
    };
    const doneText = wanted === "skipped" ? `${cap(meal.type)} skipped. You can change it till ${istTime(meal.cutoff_at)}.` : `${cap(meal.type)} is booked for you.`;
    const key = newTapKey(); // same key on every retry, so a retry can't double-apply
    setPending((p) => new Set(p).add(meal.id)); // one change at a time per meal
    show(wanted);
    try {
      const result = await withRetry(async () => {
        const { data, error } = await supabase.rpc("set_booking", { p_meal_id: meal.id, p_status: wanted, p_key: key });
        if (error) throw error;
        return data as RpcResult;
      });
      if (!result.ok) {
        show(before);
        say(reasonText[result.reason as keyof typeof reasonText] ?? "That didn't work. Please try again.");
      } else {
        saved();
        say(doneText);
      }
    } catch {
      // No answer arrived. The change may still have been saved, so ask instead of guessing.
      say("Couldn't confirm that. Checking…");
      const r = await refresh();
      const now = r.live ? r.meals.find((m) => m.id === meal.id)?.status : undefined;
      if (now === wanted) {
        saved();
        say(doneText);
      } else if (now) {
        say("That didn't go through, so nothing changed. Please try again.");
      } else {
        // refresh() has put the saved copy (the old status) on screen, or a newer list.
        say("No connection, so we can't tell if that was saved. The real status will show once you're back online.");
      }
    } finally {
      setPending((p) => {
        const next = new Set(p);
        next.delete(meal.id);
        return next;
      });
    }
  }

  return { pending, choose };
}
