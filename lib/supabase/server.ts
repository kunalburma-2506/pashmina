// Supabase clients for API routes (server only, never imported by pages).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

/** Full-access client. Only for money moves and cron jobs. */
export function serviceSupabase(): SupabaseClient {
  return createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), noSession);
}

export interface StudentRow {
  id: string;
  hostel_id: string;
  name: string;
  active: boolean;
}

/**
 * Who is calling? Reads the student's login token from the Authorization header
 * and asks the database as that student. Because of RLS, the only student row
 * they can read is their own, so this cannot be tricked into another student.
 */
export async function studentFromRequest(
  req: Request,
): Promise<{ client: SupabaseClient; student: StudentRow } | null> {
  const client = userClientFromRequest(req);
  if (!client) return null;
  const { data, error } = await client.from("students").select("id, hostel_id, name, active").maybeSingle();
  if (error) {
    // A bad or expired login really is "please log in again" (401). Anything else
    // (database busy, network, timeout) is the SERVER's problem, not the student's.
    if (isLoginError(error)) return null;
    throw new ServerUnavailable(error.message);
  }
  if (!data) return null;
  return { client, student: data as StudentRow };
}

/** The database couldn't be reached or failed; not the caller's fault. */
export class ServerUnavailable extends Error {}

function isLoginError(error: { code?: string; message?: string }): boolean {
  const code = error.code ?? "";
  return code === "PGRST301" || code === "PGRST302" || code === "PGRST303" || /jwt|token/i.test(error.message ?? "");
}

/**
 * Did the login service itself fail (network, timeout, overloaded, 5xx), rather than
 * turn this login down? Then the caller is still logged in and should just retry.
 */
export function isAuthServiceDown(error: { status?: number }): boolean {
  return !error.status || error.status >= 500 || error.status === 429;
}

/** Turn an unexpected error in a route into a plain-words answer. */
export function routeError(e: unknown, setupMessage: string): Response {
  if (e instanceof ServerUnavailable) return fail(503, "Can't reach the server right now. Please try again in a moment.");
  return fail(500, setupMessage);
}

/** The login token from "Authorization: Bearer ...", or null. */
export function bearerToken(req: Request): string | null {
  return req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
}

/**
 * A database client that acts as whoever sent the request (student or mess
 * manager), using the login token in the Authorization header. RLS and the
 * database functions decide what they may do. Returns null with no token.
 */
export function userClientFromRequest(req: Request): SupabaseClient | null {
  const token = bearerToken(req);
  if (!token) return null;
  return createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    ...noSession,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

/** Same JSON shape for every error, in plain words. */
export function fail(status: number, message: string): Response {
  return Response.json({ ok: false, message }, { status });
}
