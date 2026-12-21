"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import Shell from "@/components/Shell";
import { dayName, istDate, istTime } from "@/components/useStudent";
import { browserSupabase } from "@/lib/supabase/browser";

interface Row {
  id: string;
  date: string;
  type: string;
  cutoff_at: string;
  booked: number | null;
  skipped: number | null;
  served: number | null;
}

// Mess manager: headcounts only. No phone numbers, no wallets (RLS + meal_headcount).
export default function ManagerPage() {
  const router = useRouter();
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [hostel, setHostel] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let client: SupabaseClient;
    try {
      client = browserSupabase();
    } catch (e) {
      // e.g. Supabase keys not set yet: say so instead of crashing the page
      setMessage(e instanceof Error ? e.message : "Supabase is not set up.");
      return;
    }
    client.auth
      .getSession()
      .then(({ data }) => {
        if (!data.session) router.replace("/login");
        else setSupabase(client);
      })
      .catch(() => setMessage("Couldn't reach the login service. Check the internet and reload."));
  }, [router]);

  const refresh = useCallback(async () => {
    if (!supabase) return;
    const { data: user } = await supabase.auth.getUser();
    const { data: hostels } = await supabase.from("hostels").select("id, name").eq("mess_manager_id", user.user?.id ?? "");
    if (!hostels || hostels.length === 0) {
      setMessage("This account isn't a mess manager for any hostel.");
      return;
    }
    setHostel(hostels[0].name);
    const { data: meals } = await supabase
      .from("meals")
      .select("id, date, type, cutoff_at")
      .eq("hostel_id", hostels[0].id)
      .gte("date", istDate())
      .lte("date", istDate(1))
      .order("cutoff_at");
    const withCounts = await Promise.all(
      (meals ?? []).map(async (m) => {
        const [{ data }, { data: served }] = await Promise.all([
          supabase.rpc("meal_headcount", { p_meal_id: m.id }),
          supabase.rpc("meal_served_count", { p_meal_id: m.id }),
        ]);
        const c = (data as { booked: number; skipped: number }[] | null)?.[0];
        return {
          ...m,
          booked: c?.booked ?? null,
          skipped: c?.skipped ?? null,
          served: typeof served === "number" ? served : null,
        } as Row;
      }),
    );
    setRows(withCounts);
  }, [supabase]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  return (
    <Shell title="Headcount" subtitle={hostel ?? "mess manager"} hideNav>
      {message && <p className="note">{message}</p>}
      {!message && hostel && (
        <Link className="button" href="/counter" style={{ display: "inline-block", textDecoration: "none" }}>
          Open the counter (scan Meal Passes)
        </Link>
      )}
      {rows.map((r) => (
        <div key={r.id} className="card meal">
          <div className="what">
            <div className="type">
              {dayName(r.date)} · {r.type}
            </div>
            <div className="cutoff">
              {Date.now() < new Date(r.cutoff_at).getTime() ? `Final at ${istTime(r.cutoff_at)}` : "Final"} · {r.skipped ?? "–"} skipped
              {r.served ? ` · ${r.served} served` : ""}
            </div>
          </div>
          <div className="count" aria-label="plates to cook">
            {r.booked ?? "–"}
          </div>
        </div>
      ))}
      <p className="note">Updates every 30 seconds. Numbers only: no student details are shown here.</p>
    </Shell>
  );
}
