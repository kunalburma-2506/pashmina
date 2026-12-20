"use client";
import { browserSupabase } from "@/lib/supabase/browser";

export default function NotLinked() {
  return (
    <div className="card">
      <p>Your number isn&apos;t on the hostel list yet. Please ask the mess office to add it, then log in again.</p>
      <button
        className="soft"
        onClick={async () => {
          await browserSupabase().auth.signOut();
          window.location.href = "/login";
        }}
      >
        Log out
      </button>
    </div>
  );
}
