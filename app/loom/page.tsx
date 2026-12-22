"use client";
import { useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { StatusNote, Toast, useToast } from "@/components/Shell";
import { isOpen, updateCachedStatus } from "@/components/meals";
import { forgetPass, prefetchPasses } from "@/components/passes";
import { useMeals } from "@/components/useMeals";
import { dayName, istDate, newTapKey, useIstToday, useStudent, withRetry } from "@/components/useStudent";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";

const TYPES = ["breakfast", "lunch", "snacks", "dinner"];
type BulkResult = { meal_id: string; ok: boolean; status?: string; reason?: RefuseReason }[];

// The Loom: the whole week as a grid. Pick many meals, skip them in one tap.
// Booking rule 6: each meal is checked against its own cutoff.
export default function LoomPage() {
  const student = useStudent();
  const { supabase, studentId, ready, offline: startedOffline, problem, retry } = student;
  const today = useIstToday();
  const { meals, loaded, live, offline, refresh } = useMeals(student, today, istDate(6));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  const [toast, say] = useToast();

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
    const doneText = (n: number) => `${status === "skipped" ? "Skipped" : "Put back"} ${n} meal${n === 1 ? "" : "s"}.`;
    // The NEW statuses, so meals just put back get their passes.
    const reload = async () => {
      const fresh = await refresh();
      if (fresh.live && status === "booked") prefetchPasses(supabase, studentId, fresh.meals.filter((m) => m.date <= istDate(1)));
      return fresh;
    };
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
      for (const r of done) {
        updateCachedStatus(studentId, r.meal_id, status);
        if (status === "skipped") forgetPass(studentId, r.meal_id);
      }
      say(doneText(done.length));
      setReport(
        notDone.map((r) => {
          const meal = meals.find((m) => m.id === r.meal_id);
          const what = meal ? `${dayName(meal.date)} ${meal.type}` : "A meal";
          return `${what}: ${r.reason ? (reasonText[r.reason] ?? "couldn't be changed.") : "couldn't be changed."}`;
        }),
      );
      setPicked(new Set());
      await reload();
    } catch {
      // No answer arrived. The change may still have been saved, so ask instead of guessing.
      say("Couldn't confirm that. Checking…");
      const fresh = await reload();
      if (!fresh.live) {
        say("No connection, so we can't tell if that was saved. The real status will show once you're back online.");
      } else if (ids.every((id) => fresh.meals.find((m) => m.id === id)?.status === status)) {
        setPicked(new Set());
        say(doneText(ids.length));
      } else {
        say("That didn't all go through. The grid shows what is saved now.");
      }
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

  return (
    <Shell title="The Loom" subtitle="plan your week" supabase={supabase}>
      <p className="note">Going home for the weekend? Tap the meals you&apos;ll miss, then skip them all at once.</p>
      <StatusNote offline={offline} problem={null} />
      {!loaded && meals.length === 0 && <p className="note">Weaving your week…</p>}
      {loaded && meals.length === 0 && (
        <p className="note">{offline ? "Nothing is saved on this phone yet. Connect once to load the week." : "No meals listed for this week yet."}</p>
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
                          disabled={!open || !live || busy || meal.status === "consumed"}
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
        <button type="button" onClick={() => apply("skipped")} disabled={busy || picked.size === 0 || !live}>
          {busy ? "Saving…" : `Skip ${picked.size || ""} selected`}
        </button>
        <button type="button" className="soft" onClick={() => apply("booked")} disabled={busy || picked.size === 0 || !live}>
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
