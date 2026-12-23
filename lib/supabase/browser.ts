// Supabase client for the browser. Uses only the public (publishable/anon) key:
// Row Level Security in the database decides what each student can see.
//
// The full supabase-js library also brings live channels, file storage and more, which the
// app never uses but every phone would have to download. So this puts together only the two
// parts needed, login and database, the same way supabase-js does.
import { AuthClient } from "@supabase/auth-js";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient as FullClient } from "@supabase/supabase-js";
import { timeoutFor } from "./timeouts";

export type SupabaseClient = Pick<FullClient, "auth" | "from" | "rpc">;

let client: SupabaseClient | null = null;

/** Every request gives up at some point, so bad hostel wifi never hangs a screen forever. */
const fetchWithTimeout: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  return fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutFor(url)) });
};

/** Login + database. Exported for the tests. */
export function makeClient(url: string, key: string, fetcher: typeof fetch): SupabaseClient {
  const base = new URL(url.endsWith("/") ? url : `${url}/`);
  const auth = new AuthClient({
    url: new URL("auth/v1", base).href,
    headers: { Authorization: `Bearer ${key}`, apikey: key },
    // The same name supabase-js uses, so nobody is logged out by the change.
    storageKey: `sb-${base.hostname.split(".")[0]}-auth-token`,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false, // we never log in through a link, so a link can't log anyone in
    flowType: "implicit",
    fetch: fetcher,
  });
  /** Every database request carries the current login token; the database decides what it may see. */
  const withLogin: typeof fetch = async (input, init) => {
    const { data } = await auth.getSession();
    const headers = new Headers(init?.headers);
    if (!headers.has("apikey")) headers.set("apikey", key);
    if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${data.session?.access_token ?? key}`);
    return fetcher(input, { ...init, headers });
  };
  const rest = new PostgrestClient(new URL("rest/v1", base).href, { schema: "public", fetch: withLogin });
  return { auth, from: rest.from.bind(rest), rpc: rest.rpc.bind(rest) } as unknown as SupabaseClient;
}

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
    client = makeClient(url, anon, fetchWithTimeout);
  }
  return client;
}
