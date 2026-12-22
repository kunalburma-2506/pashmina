"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import Shell from "@/components/Shell";
import { dayName, istDate, istTime, useIstToday } from "@/components/useStudent";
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
  const today = useIstToday();
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [hostel, setHostel] = useState<{ id: string; name: string } | null>(null);
  const [setupProblem, setSetupProblem] = useState<string | null>(null);
  const [notManager, setNotManager] = useState(false);
  const [refreshProblem, setRefreshProblem] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<string | null>(null);

  useEffect(() => {
    let client: SupabaseClient;
    try {
      client = browserSupabase();
    } catch (e) {
      setSetupProblem(e instanceof Error ? e.message : "Supabase is not set up.");
      return;
    }
    client.auth
      .getSession()
      .then(({ data, error }) => {
        // No signal + expired login: not a log-out. Show the page and keep trying.
        if (data.session || error || !navigator.onLine) setSupabase(client);
        else router.replace("/login?next=/manager");
      })
      .catch(() => setSetupProblem("Couldn't reach the login service. Check the internet and reload."));
  }, [router]);

  const refresh = useCallback(async () => {
    if (!supabase) return;
    const { data: s, error: sessionError } = await supabase.auth.getSession();
    const userId = s.session?.user.id;
    if (!userId) {
      if (sessionError || !navigator.onLine) {
        setRefreshProblem("Couldn't refresh (no connection). Will try again in 30 seconds.");
        return; // keep the numbers we already have
      }
      router.replace("/login?next=/manager");
      return;
    }
    const { data: hostels, error } = await supabase.from("hostels").select("id, name").eq("mess_manager_id", userId);
    if (error) {
      setRefreshProblem("Couldn't refresh. Will try again in 30 seconds.");
      return; // keep the numbers we already have
    }
    if (!hostels || hostels.length === 0) {
      setNotManager(true);
      return;
    }
    setNotManager(false);
    setHostel(hostels[0]);
    const { data: meals, error: mealError } = await supabase
      .from("meals")
      .select("id, date, type, cutoff_at")
      .eq("hostel_id", hostels[0].id)
      .gte("date", today)
      .lte("date", istDate(1))
      .order("cutoff_at");
    if (mealError) {
      setRefreshProblem("Couldn't refresh. Will try again in 30 seconds.");
      return;
    }
    let failed = false;
    const withCounts = await Promise.all(
      (meals ?? []).map(async (m) => {
        const [head, served] = await Promise.all([
          supabase.rpc("meal_headcount", { p_meal_id: m.id }),
          supabase.rpc("meal_served_count", { p_meal_id: m.id }),
        ]);
        if (head.error || served.error) failed = true;
        const c = (head.data as { booked: number; skipped: number }[] | null)?.[0];
        return {
          ...m,
          booked: c?.booked ?? null,
          skipped: c?.skipped ?? null,
          served: typeof served.data === "number" ? served.data : null,
        } as Row;
      }),
    );
    if (failed) {
      setRefreshProblem("Couldn't refresh. Will try again in 30 seconds.");
      return; // keep the numbers we already have
    }
    setRows(withCounts);
    setRefreshProblem(null);
    setLastUpdate(new Date().toISOString());
  }, [supabase, router, today]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  if (setupProblem) {
    return (
      <Shell title="Headcount" subtitle="mess manager" hideNav>
        <p className="note">{setupProblem}</p>
      </Shell>
    );
  }

  return (
    <Shell title="Headcount" subtitle={hostel?.name ?? "mess manager"} hideNav supabase={supabase}>
      {notManager && <p className="note">This login isn&apos;t the mess manager for any hostel.</p>}
      {/* Always there, also with no signal: the counter is the screen that works offline. */}
      {!notManager && (
        <Link className="button" href="/counter" style={{ display: "inline-block", textDecoration: "none" }}>
          Open the counter (scan Meal Passes)
        </Link>
      )}
      {refreshProblem && <p className="note bad">{refreshProblem}</p>}
      {hostel && rows.length === 0 && !refreshProblem && <p className="note">No meals listed for today or tomorrow.</p>}
      {rows.map((r) => (
        <div key={r.id} className="card meal">
          <div className="what">
            <div className="type">
              {dayName(r.date)} · {r.type}
            </div>
            <div className="cutoff">
              {Date.now() < new Date(r.cutoff_at).getTime() ? `Changes close at ${istTime(r.cutoff_at)}` : "Final"} ·{" "}
              {r.skipped ?? "–"} skipped
              {r.served ? ` · ${r.served} served` : ""}
            </div>
          </div>
          <div className="count-box">
            <div className="count">{r.booked ?? "–"}</div>
            <div className="count-label">to cook</div>
          </div>
        </div>
      ))}
      <p className="note">
        Updates every 30 seconds{lastUpdate ? ` (last: ${istTime(lastUpdate)})` : ""}. Numbers only: no student details are shown
        here.
      </p>
    </Shell>
  );
}
