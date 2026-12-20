"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { browserSupabase } from "@/lib/supabase/browser";

/**
 * Makes sure someone is logged in and linked to a student.
 * Sends them to /login otherwise.
 */
export function useStudent(): {
  supabase: SupabaseClient | null;
  session: Session | null;
  studentId: string | null;
  ready: boolean;
} {
  const router = useRouter();
  const [state, setState] = useState<{
    supabase: SupabaseClient | null;
    session: Session | null;
    studentId: string | null;
    ready: boolean;
  }>({ supabase: null, session: null, studentId: null, ready: false });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = browserSupabase();
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        router.replace("/login");
        return;
      }
      const { data: studentId } = await supabase.rpc("claim_student");
      if (cancelled) return;
      setState({ supabase, session: data.session, studentId: (studentId as string | null) ?? null, ready: true });
    })().catch(() => router.replace("/login"));
    return () => {
      cancelled = true;
    };
  }, [router]);

  return state;
}

/** Today's date in India as YYYY-MM-DD. */
export function istDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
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
      await new Promise((r) => setTimeout(r, 600 * 2 ** i));
    }
  }
  throw lastError;
}

export function newTapKey(): string {
  return crypto.randomUUID();
}
