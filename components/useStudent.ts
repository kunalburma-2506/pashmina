"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { isAuthRetryableFetchError } from "@supabase/auth-js";
import { browserSupabase, type SupabaseClient } from "@/lib/supabase/browser";
import { clearPersonalData, loadIdentity, sameIdentity, whoAmI } from "./session";

export interface StudentState {
  supabase: SupabaseClient | null;
  studentId: string | null;
  /** the mess office has paused this student: no meals, no charges */
  paused: boolean;
  ready: boolean;
  /** true = no connection; pages show what is saved on this phone */
  offline: boolean;
  /** a plain-words problem (server not reachable, not set up); pages show it with Retry */
  problem: string | null;
  /** goes up after every successful online check: pages reload their data on change */
  checked: number;
  retry: () => void;
}

const SESSION_WAIT_MS = 4000;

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
    paused: false,
    ready: false,
    offline: false,
    problem: null,
    checked: 0,
  });

  useEffect(() => {
    let cancelled = false;
    const set = (s: Omit<StudentState, "retry" | "checked" | "paused">, ok = false) => {
      if (!cancelled) setState((prev) => ({ ...s, paused: !!s.studentId && loadIdentity()?.active === false, checked: ok ? prev.checked + 1 : prev.checked }));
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
      const goOffline = (problem: string | null) => {
        if (cached?.studentId) {
          set({ supabase, studentId: cached.studentId, ready: true, offline: true, problem: null });
        } else if (cached?.manager) {
          router.replace("/counter"); // the counter is the screen built to work offline
        } else {
          set({ supabase, studentId: null, ready: true, offline: true, problem });
        }
      };

      let session = null;
      let sessionError: unknown = null;
      // With no signal and an expired login, Supabase keeps retrying for ~25 s. A phone
      // that knows who you are shouldn't make you wait: carry on with what's saved.
      const timedOut = Symbol("timeout");
      try {
        const res = await Promise.race([
          supabase.auth.getSession(),
          ...(cached ? [new Promise<typeof timedOut>((r) => setTimeout(() => r(timedOut), SESSION_WAIT_MS))] : []),
        ]);
        if (res === timedOut) {
          goOffline("Can't reach the server right now.");
          return;
        }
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
        clearPersonalData(); // the login has really ended (replaced code, or removed for good)
        router.replace("/login");
        return;
      }

      if (cached && cached.userId !== session.user.id) clearPersonalData(); // someone else used this phone

      // This phone already knows this student: let the page load its meals now, while the
      // server confirms who it is. (The database checks each of those requests itself.)
      const known = attempt === 0 && navigator.onLine && cached?.userId === session.user.id && cached.studentId ? cached : null;
      if (known) set({ supabase, studentId: known.studentId, ready: true, offline: false, problem: null }, true);

      const who = await whoAmI(supabase, session.user.id, attempt > 0).catch(() => null);
      if (cancelled) return;
      if (!who) {
        if (cached?.userId === session.user.id) goOffline("Can't reach the server right now.");
        else set({ supabase, studentId: null, ready: true, offline: !navigator.onLine, problem: "Can't reach the server right now." });
        return;
      }
      if (known && sameIdentity(known, who)) return; // already on screen
      if (cached?.studentId && !who.studentId) clearPersonalData(); // taken off the list: this phone forgets them too
      if (!who.studentId && who.manager) {
        router.replace("/manager");
        return;
      }
      set({ supabase, studentId: who.studentId, ready: true, offline: false, problem: null }, true);
    })();
    return () => {
      cancelled = true;
    };
  }, [router, attempt]);

  // While offline (or the server is unreachable): check again when the connection
  // returns, when the app comes back to the front, and every 30 seconds.
  useEffect(() => {
    if (!state.offline && !state.problem) return;
    const onVisible = () => document.visibilityState === "visible" && retry();
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisible);
    const id = setInterval(() => navigator.onLine && retry(), 30_000);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(id);
    };
  }, [state.offline, state.problem, retry]);

  return { ...state, retry };
}

/** India date as YYYY-MM-DD. */
export function istDate(offsetDays = 0, from = new Date()): string {
  const d = new Date(from.getTime() + offsetDays * 86_400_000);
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

/** The same, for the middle of a sentence: "today", "tomorrow", "Thu, 24 Dec". */
export function dayInText(date: string): string {
  const name = dayName(date);
  return name === "Today" || name === "Tomorrow" ? name.toLowerCase() : name;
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
