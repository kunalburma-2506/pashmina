"use client";
// Who is logged in on this phone, remembered so the app still works offline,
// plus helpers for calling our server with a FRESH login token.
import type { SupabaseClient } from "@supabase/supabase-js";

const IDENTITY_KEY = "pashmina-identity";

export interface Identity {
  userId: string;
  studentId: string | null;
  manager: boolean;
}

export function loadIdentity(): Identity | null {
  try {
    const v = JSON.parse(localStorage.getItem(IDENTITY_KEY) ?? "null") as Identity | null;
    return v && typeof v.userId === "string" ? v : null;
  } catch {
    return null;
  }
}

export function saveIdentity(identity: Identity) {
  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  } catch {
    // storage full or blocked: the app still works online
  }
}

/**
 * Forget everything this phone saved for a person (menu, passes, wallet view).
 * The counter's own memory ("pashmina-counter-...") is kept: it may hold passes
 * that still need to be sent.
 */
export function clearPersonalData() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("pashmina-") && !key.startsWith("pashmina-counter-")) localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

/** A login token that is valid right now (Supabase refreshes it if needed). */
export async function freshToken(supabase: SupabaseClient): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

export class NeedsLogin extends Error {}

/** fetch() to our own /api routes with a fresh token. Throws NeedsLogin if logged out. */
export async function apiFetch(supabase: SupabaseClient, url: string, init: RequestInit = {}): Promise<Response> {
  const token = await freshToken(supabase);
  if (!token) throw new NeedsLogin("Please log in again.");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(20_000) });
  if (res.status === 401) throw new NeedsLogin("Please log in again.");
  return res;
}

/** Log out on this phone and forget the person's saved data. Works offline too. */
export async function logout(supabase: SupabaseClient | null) {
  // signOut() does not throw when offline: it returns an error and may keep the
  // session. So: try the full log-out, and if it reports an error, at least forget
  // the login on this phone.
  try {
    const { error } = (await supabase?.auth.signOut()) ?? { error: null };
    if (error) await supabase?.auth.signOut({ scope: "local" });
  } catch {
    try {
      await supabase?.auth.signOut({ scope: "local" });
    } catch {
      // ignore
    }
  }
  // Last safety net: remove Supabase's saved login from this browser.
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("sb-") && key.includes("auth-token")) localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
  clearPersonalData();
  window.location.href = "/login";
}
