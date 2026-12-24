"use client";
// Who is logged in on this phone, remembered so the app still works offline,
// plus helpers for calling our server with a FRESH login token.
import { isAuthRetryableFetchError } from "@supabase/auth-js";
import type { SupabaseClient } from "@/lib/supabase/browser";

const IDENTITY_KEY = "pashmina-identity";

export interface Identity {
  userId: string;
  studentId: string | null;
  manager: boolean;
  /** false = the mess office has paused this student */
  active?: boolean;
  /** only for admins */
  head?: boolean;
  hostel?: { id: string; name: string } | null;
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

/** The server's answer to "who am I?" */
interface Who {
  student_id: string | null;
  active?: boolean | null;
  manager: boolean;
  head?: boolean;
  hostel?: { id: string; name: string } | null;
}

const ANSWER_GOOD_MS = 60_000;
let lastAnswer: { userId: string; identity: Identity; at: number } | null = null;

/**
 * Ask the server who is logged in, and remember it on this phone. null = no answer.
 * Every page asks this first, so an answer from the last minute is used again instead of
 * making each tab wait. That only decides what the screen shows: the database checks every
 * request itself. `again` = really ask (after a problem, or when the person taps Try again).
 */
export async function whoAmI(supabase: SupabaseClient, userId: string, again = false): Promise<Identity | null> {
  if (!again && lastAnswer?.userId === userId && Date.now() - lastAnswer.at < ANSWER_GOOD_MS) return lastAnswer.identity;
  const { data, error } = await supabase.rpc("whoami");
  if (error || !data) return null;
  const who = data as Who;
  const identity: Identity = {
    userId,
    studentId: who.student_id,
    manager: who.manager,
    active: who.active ?? undefined,
    head: !!who.head,
    hostel: who.hostel ?? null,
  };
  saveIdentity(identity);
  lastAnswer = { userId, identity, at: Date.now() };
  return identity;
}

/** Does it change anything on screen? */
export function sameIdentity(a: Identity, b: Identity): boolean {
  return (
    a.userId === b.userId &&
    a.studentId === b.studentId &&
    a.manager === b.manager &&
    (a.active === false) === (b.active === false) &&
    !!a.head === !!b.head &&
    a.hostel?.id === b.hostel?.id &&
    a.hostel?.name === b.hostel?.name
  );
}

/**
 * Forget everything this phone saved for a person (menu, passes, wallet view).
 * The counter's own memory ("pashmina-counter-...") is kept: it may hold passes
 * that still need to be sent.
 */
export function clearPersonalData() {
  lastAnswer = null;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("pashmina-") && !key.startsWith("pashmina-counter-")) localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

/**
 * A login token that is valid right now (Supabase refreshes it if needed).
 * null = logged out. Throws if the login service couldn't be reached: that is a
 * connection problem, not a logout.
 */
async function freshToken(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await supabase.auth.getSession();
  if (!data.session && isAuthRetryableFetchError(error)) throw error;
  return data.session?.access_token ?? null;
}

export class NeedsLogin extends Error {}

/** Did the database itself refuse a save (undoing everything), or did the answer just not arrive? */
export const refused = (code: unknown): boolean => typeof code === "string" && /^(PGRST\d+|[0-9A-Z]{5})$/.test(code);

/** Why did a save fail? An ended login must not be blamed on the internet. */
export async function saveProblem(supabase: SupabaseClient, otherwise = "Couldn't save. Check the internet and try again."): Promise<string> {
  const token = await freshToken(supabase).catch(() => "no answer");
  return token ? otherwise : "Your login has ended, so this isn't saved. Open the app in a new tab, log in, then save again here.";
}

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

/** Supabase's saved login in this browser. */
const isLoginKey = (key: string) => key.startsWith("sb-") && key.includes("auth-token");

/** The current login token as saved in this browser, read without any network. */
function savedToken(): string | null {
  try {
    const key = Object.keys(localStorage).find((k) => isLoginKey(k) && k.endsWith("auth-token"));
    const saved = key ? (JSON.parse(localStorage.getItem(key) ?? "null") as { access_token?: unknown } | null) : null;
    return typeof saved?.access_token === "string" ? saved.access_token : null;
  } catch {
    return null;
  }
}

function forgetEverything() {
  try {
    for (const key of Object.keys(localStorage)) if (isLoginKey(key)) localStorage.removeItem(key);
  } catch {
    // ignore
  }
  clearPersonalData();
}

const SIGN_OUT_WAIT_MS = 3000;

/**
 * Log out. The phone forgets the login and the person's data FIRST, before any
 * network, so closing the app straight after the tap is safe even with no signal.
 * Then Supabase is told to end the login everywhere, for at most 3 seconds.
 */
export async function logout(supabase: SupabaseClient | null) {
  const token = savedToken();
  forgetEverything();
  // A login refresh that was already on its way could save the login again.
  window.addEventListener("pagehide", forgetEverything);
  if (supabase && token) {
    await Promise.race([
      supabase.auth.admin.signOut(token, "global").catch(() => {}),
      new Promise((r) => setTimeout(r, SIGN_OUT_WAIT_MS)),
    ]);
  }
  forgetEverything();
  window.location.replace("/login");
}
