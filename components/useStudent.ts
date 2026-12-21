"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";
import { browserSupabase } from "@/lib/supabase/browser";
import { clearPersonalData, loadIdentity, saveIdentity } from "./session";

export interface StudentState {
  supabase: SupabaseClient | null;
  studentId: string | null;
  ready: boolean;
  /** true = no connection; pages show what is saved on this phone */
  offline: boolean;
  /** a plain-words problem (server not reachable, not set up); pages show it with Retry */
  problem: string | null;
  retry: () => void;
}

/**
 * Who is using the app?
 * - Logged out (and online): go to /login.
 * - A mess manager: go to /manager.
 * - Offline or the server can't be reached: keep going with what this phone
 *   remembered from the last login, so saved Meal Passes and menus still show.
 * - Not on the hostel list: studentId stays null (pages show NotLinked).
 */
export function useStudent(): StudentState {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const [state, setState] = useState<Omit<StudentState, "retry">>({
    supabase: null,
    studentId: null,
    ready: false,
    offline: false,
    problem: null,
  });

  useEffect(() => {
    let cancelled = false;
    const set = (s: Omit<StudentState, "retry">) => {
      if (!cancelled) setState(s);
    };
    (async () => {
      let supabase: SupabaseClient;
      try {
        supabase = browserSupabase();
      } catch (e) {
        set({ supabase: null, studentId: null, ready: true, offline: false, problem: e instanceof Error ? e.message : "Not set up." });
        return;
      }
      const cached = loadIdentity();
      const goOffline = (problem: string | null) =>
        cached?.studentId
          ? set({ supabase, studentId: cached.studentId, ready: true, offline: true, problem: null })
          : set({ supabase, studentId: null, ready: true, offline: true, problem });

      let session = null;
      let sessionError: unknown = null;
      try {
        const res = await supabase.auth.getSession();
        session = res.data.session;
        sessionError = res.error;
      } catch (e) {
        sessionError = e;
      }

      if (!session) {
        const network = !navigator.onLine || isAuthRetryableFetchError(sessionError);
        if (network) {
          // Couldn't refresh the login because there's no connection: don't throw the
          // student out, just show what's saved.
          goOffline("You're offline. Connect once to log in.");
          return;
        }
        router.replace("/login");
        return;
      }

      if (cached && cached.userId !== session.user.id) clearPersonalData(); // someone else used this phone

      const { data, error } = await supabase.rpc("whoami");
      if (error || !data) {
        if (cached?.userId === session.user.id) goOffline("Can't reach the server right now.");
        else set({ supabase, studentId: null, ready: true, offline: !navigator.onLine, problem: "Can't reach the server right now." });
        return;
      }
      const who = data as { student_id: string | null; manager: boolean };
      saveIdentity({ userId: session.user.id, studentId: who.student_id, manager: who.manager });
      if (!who.student_id && who.manager) {
        router.replace("/manager");
        return;
      }
      set({ supabase, studentId: who.student_id, ready: true, offline: false, problem: null });
    })();
    return () => {
      cancelled = true;
    };
  }, [router, attempt]);

  // Coming back online after starting offline: check again.
  useEffect(() => {
    if (!state.offline) return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state.offline, retry]);

  return { ...state, retry };
}

/** India date as YYYY-MM-DD. */
export function istDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
}

/** Today's India date that updates by itself after midnight or when the app is reopened. */
export function useIstToday(): string {
  const [today, setToday] = useState(() => istDate());
  useEffect(() => {
    const check = () => setToday((t) => (istDate() !== t ? istDate() : t));
    const id = setInterval(check, 60_000);
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, []);
  return today;
}

/** "10:30 am" in India time. */
export function istTime(iso: string): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }).format(
    new Date(iso),
  );
}

export function dayName(date: string): string {
  if (date === istDate()) return "Today";
  if (date === istDate(1)) return "Tomorrow";
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" }).format(
    new Date(`${date}T12:00:00+05:30`),
  );
}

/** Call fn up to `tries` times when the network fails, waiting a little longer each time. */
export async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 600 * 2 ** i));
    }
  }
  throw lastError;
}

export function newTapKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
