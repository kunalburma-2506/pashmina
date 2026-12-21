"use client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logout } from "./session";

export default function NotLinked({ supabase }: { supabase: SupabaseClient | null }) {
  return (
    <div className="card">
      <p>
        You&apos;re logged in, but your number isn&apos;t on the hostel list yet. Please ask the mess office to add it, then log in
        again.
      </p>
      <button type="button" className="soft" onClick={() => logout(supabase)}>
        Log out
      </button>
    </div>
  );
}
