"use client";
import type { SupabaseClient } from "@/lib/supabase/browser";
import { LogoutButton } from "./Shell";

export default function NotLinked({ supabase }: { supabase: SupabaseClient | null }) {
  return (
    <div className="card">
      <p>
        You&apos;re logged in, but your number isn&apos;t on the hostel list yet. Please ask the mess office to add it, then log in
        again.
      </p>
      <LogoutButton supabase={supabase} className="soft" />
    </div>
  );
}
