"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { adminGate, OfflineNote } from "@/components/AdminGate";
import Icon, { mealIcon } from "@/components/Icon";
import Sky from "@/components/Sky";
import { useAdmin } from "@/components/useAdmin";
import { useMealTimes } from "@/components/useMealTimes";
import { useNow } from "@/components/useNow";
import { firstName, useProfile } from "@/components/useProfile";
import { dayName, istDate, istTime, useIstToday } from "@/components/useStudent";
import { isServing, nextMeal, timeRange } from "@/lib/serving";

interface Row {
  id: string;
  date: string;
  type: string;
  cutoff_at: string;
  booked: number;
  skipped: number;
  served: number;
}

// Admin home: how many plates to cook, how many are served. Numbers only, no students.
export default function ManagerPage() {
  const admin = useAdmin();
  const { supabase, status, hostel, retry } = admin;
  const today = useIstToday();
  const now = useNow();
  const times = useMealTimes(supabase, status === "ok");
  const { profile } = useProfile(supabase, status === "ok");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<string | null>(null);
  const latest = useRef(0);
  const hostelId = hostel?.id;

  const refresh = useCallback(async () => {
    if (!supabase || !hostelId || status !== "ok") return;
    const mine = ++latest.current;
    const { data: meals, error } = await supabase
      .from("meals")
      .select("id, date, type, cutoff_at")
      .eq("hostel_id", hostelId)
      .gte("date", today)
      .lte("date", istDate(1))
      .order("cutoff_at");
    let bad = !!error;
    const withCounts = await Promise.all(
      (meals ?? []).map(async (m) => {
        const [head, served] = await Promise.all([
          supabase.rpc("meal_headcount", { p_meal_id: m.id }),
          supabase.rpc("meal_served_count", { p_meal_id: m.id }),
        ]);
        const c = (head.data as { booked: number; skipped: number }[] | null)?.[0];
        if (head.error || served.error || !c) bad = true;
        return { ...m, booked: c?.booked ?? 0, skipped: c?.skipped ?? 0, served: Number(served.data ?? 0) } as Row;
      }),
    );
    if (mine !== latest.current) return;
    setFailed(bad);
    // Trouble, or suddenly nothing to see: has the login ended, or been paused?
    if (bad || withCounts.length === 0) retry();
    if (bad) return; // keep the numbers we already have
    setRows(withCounts);
    setLastUpdate(new Date().toISOString());
  }, [supabase, hostelId, status, today, retry]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  const gate = adminGate(admin, "Admin");
  if (gate) return gate;

  const timeOf = (type: string) => times.find((t) => t.type === type);
  const todays = rows?.filter((r) => r.date === today) ?? [];
  const nextType = now ? nextMeal(times, todays.map((r) => r.type), now) : null;
  const next = todays.find((r) => r.type === nextType);
  const nextTime = next && timeOf(next.type);
  const serving = !!nextTime && !!now && isServing(nextTime, now);
  const days = [...new Set(rows?.map((r) => r.date) ?? [])];

  return (
    <main>
      <Sky hostel={hostel?.name} name={profile?.admin?.name === "Mess manager" ? "" : firstName(profile?.admin?.name)} fullName={profile?.admin?.name} profileHref="/account">
        <div style={{ height: 38 }} />
      </Sky>
      <div className="shell">
        {next && (
          <section className="next" data-meal={next.type} aria-label="Next meal">
            <div className="next-top">
              <span>{serving ? "Being served now" : "Next meal"}</span>
              <span>{nextTime && timeRange(nextTime)}</span>
            </div>
            <div className="big type">{next.type}</div>
            <div className="count-row" style={{ marginTop: 10 }}>
              <div>
                <div className="count">{next.booked.toLocaleString("en-IN")}</div>
                <div className="note" style={{ margin: 0 }}>plates to cook</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div className="count">{next.served.toLocaleString("en-IN")}</div>
                <div className="note" style={{ margin: 0 }}>served</div>
              </div>
            </div>
            <div className="meter" aria-hidden>
              <i style={{ width: `${next.booked ? Math.min(100, (next.served / next.booked) * 100) : 0}%` }} />
            </div>
          </section>
        )}
        {/* Always there, also with no signal: the counter is the screen that works offline. */}
        <Link className="button wide" href="/counter" style={{ marginTop: next ? 0 : 18, minHeight: 60, fontSize: 19 }}>
          <Icon name="scan" />
          Scan meal passes
        </Link>
        <OfflineNote {...admin} />
        {failed && status === "ok" && <p className="note bad" style={{ marginTop: 14 }}>Couldn&apos;t refresh the numbers. It tries again every 30 seconds.</p>}
        {!rows && status !== "offline" && !failed && <p className="note" style={{ marginTop: 18 }}>Counting plates…</p>}
        {rows?.length === 0 && <p className="note" style={{ marginTop: 18 }}>No meals listed for today or tomorrow.</p>}
        {days.map((d) => (
          <section key={d}>
            <h2>{dayName(d)}</h2>
            <ul className="list">
              {rows!.filter((r) => r.date === d).map((r) => (
                <li key={r.id}>
                  <div className="item">
                    <span className="badge" data-meal={r.type}>
                      <Icon name={mealIcon(r.type)} />
                    </span>
                    <span className="grow">
                      <span className="type">{r.type}</span>
                      <span className="sub" style={{ display: "block" }}>
                        {r.skipped} skipped{r.served ? `, ${r.served} served` : ""}.{" "}
                        {(now ?? 0) < new Date(r.cutoff_at).getTime() ? `Can change till ${istTime(r.cutoff_at)}` : "Final number"}
                      </span>
                    </span>
                    <span className="count" style={{ fontSize: 28 }}>{r.booked.toLocaleString("en-IN")}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {lastUpdate && <p className="note">Updates every 30 seconds. Last: {istTime(lastUpdate)}.</p>}
      </div>
    </main>
  );
}
