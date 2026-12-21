// Supabase client for the browser. Uses only the public (publishable/anon) key:
// Row Level Security in the database decides what each student can see.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/** Every request gives up after 8 s, so bad hostel wifi never hangs a screen forever. */
const fetchWithTimeout: typeof fetch = (input, init) =>
  fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(8_000) });

export function browserSupabase(): SupabaseClient {
  if (!client) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) {
      throw new Error("Supabase is not set up: add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local");
    }
    if (anon.startsWith("sb_secret_")) {
      throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY holds the SECRET key. Use the publishable key there (the secret one is server-only).");
    }
    client = createClient(url, anon, { global: { fetch: fetchWithTimeout } });
  }
  return client;
}
