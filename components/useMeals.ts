"use client";
// Meals for a range of days, shared by Today, the Loom and Meal Pass:
// 1. straight away: what this phone has saved (no login check, no network),
// 2. then the live list from the server,
// 3. if that fails: try again by itself until it works.
import { useCallback, useEffect, useRef, useState } from "react";
import { loadMeals, savedMeals, type MealWithStatus } from "./meals";
import { forgetPass } from "./passes";
import { loadIdentity } from "./session";
import type { StudentState } from "./useStudent";

export interface MealsState {
  meals: MealWithStatus[];
  setMeals: React.Dispatch<React.SetStateAction<MealWithStatus[]>>;
  /** we have an answer (live, or "can't reach the server") */
  loaded: boolean;
  /** the list came from the server and is safe to change */
  live: boolean;
  /** showing a saved copy because the server can't be reached */
  offline: boolean;
  /** load again now; `live: false` means the answer is only the saved copy */
  refresh: () => Promise<{ meals: MealWithStatus[]; live: boolean }>;
}

const RETRY_MS = 30_000;
const STALE_MS = 60_000;

export function useMeals(student: StudentState, from: string, to: string): MealsState {
  const { supabase, studentId, offline: studentOffline, checked, retry } = student;
  const [meals, setMeals] = useState<MealWithStatus[]>([]);
  const [answer, setAnswer] = useState<"none" | "live" | "saved">("none");
  const latest = useRef(0);
  const loadedAt = useRef(0);
  // What to load right now. A save that started before midnight and ends after it calls
  // an old refresh(): it must still load the new day.
  const now = useRef({ from, to, studentOffline });
  now.current = { from, to, studentOffline };

  // 1. What's saved, before anything else.
  useEffect(() => {
    const id = loadIdentity()?.studentId;
    if (id) setMeals(savedMeals(id, from, to));
    setAnswer("none"); // after midnight: not live until the new day's list is in
  }, [from, to]);

  // 2. The live list.
  const refresh = useCallback(async () => {
    if (!supabase || !studentId) return { meals: [], live: false };
    const mine = ++latest.current;
    const { from, to, studentOffline } = now.current;
    // When useStudent already knows the server can't be reached, don't ask: with an
    // expired login every request would first wait ~25 s. It re-checks by itself.
    const r = studentOffline
      ? { meals: savedMeals(studentId, from, to), offline: true }
      : await loadMeals(supabase, studentId, from, to);
    const live = !r.offline;
    // A skip made elsewhere, or one whose answer got lost: its pass is no longer good.
    if (live) for (const m of r.meals) if (m.status === "skipped") forgetPass(studentId, m.id);
    if (mine === latest.current) {
      setMeals(r.meals);
      setAnswer(live ? "live" : "saved");
      if (live) loadedAt.current = Date.now();
    }
    return { meals: r.meals, live };
  }, [supabase, studentId]);

  useEffect(() => {
    refresh();
  }, [refresh, studentOffline, from, to, checked]);

  // Back on this screen after a while (phone unlocked, app reopened): the menu, a scan or
  // a skip on another phone may have changed things.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && loadedAt.current && Date.now() - loadedAt.current > STALE_MS) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  // 3. Didn't work, although the login check did: check the login again (it may have
  // ended, e.g. logged out in another tab: then this goes to /login), now and until it
  // works. After a good check `checked` goes up, which loads the list again.
  useEffect(() => {
    if (answer !== "saved" || studentOffline) return;
    const onVisible = () => document.visibilityState === "visible" && retry();
    retry();
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisible);
    const id = setInterval(retry, RETRY_MS);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(id);
    };
  }, [answer, studentOffline, retry]);

  return {
    meals,
    setMeals,
    loaded: answer !== "none",
    live: answer === "live" && !studentOffline,
    offline: answer === "saved" || studentOffline,
    refresh,
  };
}
