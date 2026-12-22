"use client";
import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";
import { browserSupabase } from "@/lib/supabase/browser";
import { clearPersonalData, loadIdentity, saveIdentity } from "./session";

export interface AdminState {
  supabase: SupabaseClient | null;
  /** checking = first look; ok = a live admin login; offline = can't reach the server */
  status: "checking" | "ok" | "offline" | "not-admin";
  hostel: { id: string; name: string } | null;
  /** the head admin may manage other admins */
  head: boolean;
  alsoStudent: boolean;
  problem: string | null;
  retry: () => void;
}

/**
 * Is an admin using the app? Logged out: go to /login and come back here after.
 * No connection is never a logout: the page stays and checks again by itself.
 */
export function useAdmin(): AdminState {
  const router = useRouter();
  const path = usePathname();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const [state, setState] = useState<Omit<AdminState, "retry">>({ supabase: null, status: "checking", hostel: null, head: false, alsoStudent: false, problem: null });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let supabase: SupabaseClient;
      try {
        supabase = browserSupabase();
      } catch (e) {
        setState((s) => ({ ...s, status: "offline", problem: e instanceof Error ? e.message : "Supabase is not set up." }));
        return;
      }
      const offline = () => !cancelled && setState((s) => ({ ...s, supabase, status: "offline" }));
      try {
        const { data, error } = await supabase.auth.getSession();
        if (cancelled) return;
        if (!data.session) {
          if (!navigator.onLine || isAuthRetryableFetchError(error)) return offline();
          router.replace(`/login?next=${path}`);
          return;
        }
        const userId = data.session.user.id;
        const before = loadIdentity();
        if (before && before.userId !== userId) clearPersonalData(); // someone else used this phone
        const { data: who, error: whoError } = await supabase.rpc("whoami");
        if (cancelled) return;
        if (whoError || !who) return offline();
        saveIdentity({ userId, studentId: who.student_id, manager: who.manager, active: who.active ?? undefined });
        setState({
          supabase,
          status: who.manager ? "ok" : "not-admin",
          hostel: who.hostel ?? null,
          head: !!who.head,
          alsoStudent: !!who.student_id,
          problem: null,
        });
      } catch {
        offline();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, path, attempt]);

  // Logged out in another tab, or the login ran out: check, which leads to /login.
  useEffect(() => {
    if (!state.supabase) return;
    const { data } = state.supabase.auth.onAuthStateChange((event) => event === "SIGNED_OUT" && setTimeout(retry));
    return () => data.subscription.unsubscribe();
  }, [state.supabase, retry]);

  useEffect(() => {
    if (state.status !== "offline" || state.problem) return;
    const again = () => navigator.onLine && document.visibilityState === "visible" && retry();
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    const id = setInterval(again, 30_000);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
      clearInterval(id);
    };
  }, [state.status, state.problem, retry]);

  return { ...state, retry };
}
