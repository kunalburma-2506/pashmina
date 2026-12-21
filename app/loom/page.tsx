"use client";
import { useCallback, useEffect, useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { StatusNote, Toast } from "@/components/Shell";
import { isOpen, loadMeals, type MealWithStatus } from "@/components/meals";
import { forgetPass, prefetchPasses } from "@/components/passes";
import { dayName, istDate, newTapKey, useIstToday, useStudent, withRetry } from "@/components/useStudent";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";

const TYPES = ["breakfast", "lunch", "snacks", "dinner"];
type BulkResult = { meal_id: string; ok: boolean; status?: string; reason?: RefuseReason }[];

// The Loom: the whole week as a grid. Pick many meals, skip them in one tap.
// Booking rule 6: each meal is checked against its own cutoff.
export default function LoomPage() {
  const { supabase, studentId, ready, offline: startedOffline, problem, retry, checked } = useStudent();
  const today = useIstToday();
  const [meals, setMeals] = useState<MealWithStatus[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const say = useCallback((t: string) => {
    setToast(t);
    setTimeout(() => setToast(null), 3500);
  }, []);

  const refresh = useCallback(async (): Promise<MealWithStatus[]> => {
    if (!supabase || !studentId) return [];
    const r = await loadMeals(supabase, studentId, today, istDate(6));
    setMeals(r.meals);
    setOffline(r.offline);
    setLoaded(true);
    return r.meals;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, studentId, today, checked]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  function flip(id: string) {
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function apply(status: "skipped" | "booked") {
    if (!supabase || !studentId || picked.size === 0) return;
    setBusy(true);
    setReport([]);
    const ids = [...picked];
    const key = newTapKey();
    try {
      const results = await withRetry(async () => {
        const { data, error } = await supabase.rpc("set_bookings_bulk", { p_meal_ids: ids, p_status: status, p_key: key });
        if (error) throw error;
        return data as BulkResult | { ok: false; reason: string };
      });
      if (!Array.isArray(results)) {
        say(results.reason === "too_many" ? "Pick at most 40 meals at a time." : "That didn't work. Please try again.");
        return;
      }
      const done = results.filter((r) => r.ok);
      const notDone = results.filter((r) => !r.ok);
      for (const r of done) if (status === "skipped") forgetPass(studentId, r.meal_id);
      say(status === "skipped" ? `Skipped ${done.length} meal${done.length === 1 ? "" : "s"}.` : `Put back ${done.length} meal${done.length === 1 ? "" : "s"}.`);
      setReport(
        notDone.map((r) => {
          const meal = meals.find((m) => m.id === r.meal_id);
          const what = meal ? `${dayName(meal.date)} ${meal.type}` : "A meal";
          return `${what}: ${r.reason ? (reasonText[r.reason] ?? "couldn't be changed.") : "couldn't be changed."}`;
        }),
      );
      setPicked(new Set());
      const fresh = await refresh(); // the NEW statuses, so meals just put back get passes
      if (status === "booked") prefetchPasses(supabase, studentId, fresh.filter((m) => m.date <= istDate(1)));
    } catch {
      say("No connection, so nothing changed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (ready && problem && !studentId) {
    return (
      <Shell title="The Loom" supabase={supabase}>
        <StatusNote offline={startedOffline} problem={problem} retry={retry} supabase={supabase} />
      </Shell>
    );
  }
  if (ready && !studentId) {
    return (
      <Shell title="The Loom">
        <NotLinked supabase={supabase} />
      </Shell>
    );
  }

  const days = [...new Set(meals.map((m) => m.date))];
  const isOffline = offline || startedOffline;

  return (
    <Shell title="The Loom" subtitle="plan your week" supabase={supabase}>
      <p className="note">Going home for the weekend? Tap the meals you&apos;ll miss, then skip them all at once.</p>
      <StatusNote offline={isOffline} problem={null} />
      {(!ready || (studentId && !loaded)) && <p className="note">Weaving your week…</p>}
      {loaded && meals.length === 0 && (
        <p className="note">{isOffline ? "Nothing is saved on this phone yet. Connect once to load the week." : "No meals listed for this week yet."}</p>
      )}
      {meals.length > 0 && (
        <div className="card" style={{ padding: 8, overflowX: "auto" }}>
          <table className="loom">
            <thead>
              <tr>
                <th />
                {TYPES.map((t) => (
                  <th key={t} scope="col">
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day}>
                  <th scope="row" className="day">
                    {dayName(day)}
                  </th>
                  {TYPES.map((t) => {
                    const meal = meals.find((m) => m.date === day && m.type === t);
                    if (!meal) return <td key={t} />;
                    const open = isOpen(meal);
                    const label = meal.status === "skipped" ? "skipped" : meal.status === "consumed" ? "eaten" : "on";
                    const cls = ["cell", picked.has(meal.id) && "picked", meal.status === "skipped" && "skipped", !open && "closed"]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <td key={t}>
                        <button
                          type="button"
                          className={cls}
                          disabled={!open || isOffline || busy || meal.status === "consumed"}
                          onClick={() => flip(meal.id)}
                          aria-pressed={picked.has(meal.id)}
                          aria-label={`${dayName(day)} ${t}: ${label}${open ? "" : ", closed"}`}
                        >
                          {label}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="row">
        <button type="button" onClick={() => apply("skipped")} disabled={busy || picked.size === 0 || isOffline}>
          {busy ? "Saving…" : `Skip ${picked.size || ""} selected`}
        </button>
        <button type="button" className="soft" onClick={() => apply("booked")} disabled={busy || picked.size === 0 || isOffline}>
          Put back selected
        </button>
      </div>
      {report.length > 0 && (
        <div className="card">
          <b>Some meals couldn&apos;t be changed:</b>
          <ul>
            {report.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      <Toast text={toast} />
    </Shell>
  );
}
