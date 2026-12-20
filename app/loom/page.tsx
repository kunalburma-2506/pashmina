"use client";
import { useEffect, useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { Toast } from "@/components/Shell";
import { isOpen, loadMeals, type MealWithStatus } from "@/components/meals";
import { dayName, istDate, newTapKey, useStudent, withRetry } from "@/components/useStudent";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";

const TYPES = ["breakfast", "lunch", "snacks", "dinner"];
type BulkResult = { meal_id: string; ok: boolean; status?: string; reason?: RefuseReason }[];

// The Loom: the whole week as a grid. Pick many meals, skip them in one tap.
// Booking rule 6: each meal is checked against its own cutoff.
export default function LoomPage() {
  const { supabase, studentId, ready } = useStudent();
  const [meals, setMeals] = useState<MealWithStatus[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  async function refresh() {
    if (!supabase) return;
    const r = await loadMeals(supabase, istDate(), istDate(6));
    setMeals(r.meals);
  }

  useEffect(() => {
    if (supabase && studentId) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, studentId]);

  function flip(id: string) {
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function apply(status: "skipped" | "booked") {
    if (!supabase || picked.size === 0) return;
    setBusy(true);
    setReport([]);
    const key = newTapKey();
    try {
      const results = await withRetry(async () => {
        const { data, error } = await supabase.rpc("set_bookings_bulk", {
          p_meal_ids: [...picked],
          p_status: status,
          p_key: key,
        });
        if (error) throw error;
        return data as BulkResult;
      });
      const done = results.filter((r) => r.ok).length;
      const notDone = results.filter((r) => !r.ok);
      setToast(status === "skipped" ? `Skipped ${done} meal${done === 1 ? "" : "s"}.` : `Put back ${done} meal${done === 1 ? "" : "s"}.`);
      setTimeout(() => setToast(null), 3500);
      setReport(
        notDone.map((r) => {
          const meal = meals.find((m) => m.id === r.meal_id);
          const what = meal ? `${dayName(meal.date)} ${meal.type}` : "A meal";
          return `${what}: ${r.reason ? reasonText[r.reason] : "couldn't be changed."}`;
        }),
      );
      setPicked(new Set());
      await refresh();
    } catch {
      setToast("No connection, so nothing changed. Please try again.");
      setTimeout(() => setToast(null), 3500);
    } finally {
      setBusy(false);
    }
  }

  if (ready && !studentId) {
    return (
      <Shell title="The Loom">
        <NotLinked />
      </Shell>
    );
  }

  const days = [...new Set(meals.map((m) => m.date))];

  return (
    <Shell title="The Loom" subtitle="plan your week">
      <p className="note">Going home for the weekend? Tap the meals you&apos;ll miss, then skip them all at once.</p>
      <div className="card" style={{ padding: 8, overflowX: "auto" }}>
        <table className="loom">
          <thead>
            <tr>
              <th />
              {TYPES.map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day}>
                <td className="day">{dayName(day)}</td>
                {TYPES.map((t) => {
                  const meal = meals.find((m) => m.date === day && m.type === t);
                  if (!meal) return <td key={t} />;
                  const open = isOpen(meal);
                  const cls = ["cell", picked.has(meal.id) && "picked", meal.status === "skipped" && "skipped", !open && "closed"]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <td key={t}>
                      <button className={cls} disabled={!open} onClick={() => flip(meal.id)} aria-pressed={picked.has(meal.id)}>
                        {meal.status === "skipped" ? "skipped" : "on"}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button onClick={() => apply("skipped")} disabled={busy || picked.size === 0}>
          Skip {picked.size || ""} selected
        </button>
        <button className="soft" onClick={() => apply("booked")} disabled={busy || picked.size === 0}>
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
