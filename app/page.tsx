"use client";
import { useEffect, useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { StatusNote, Toast, useToast } from "@/components/Shell";
import { isOpen, menuText, updateCachedStatus, type MealWithStatus } from "@/components/meals";
import { forgetPass, prefetchPasses, pruneOldPasses } from "@/components/passes";
import { useMeals } from "@/components/useMeals";
import { dayName, istDate, istTime, newTapKey, useIstToday, useStudent, withRetry } from "@/components/useStudent";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";

type RpcResult = { ok: true; status: string } | { ok: false; reason: RefuseReason | "not_linked" | "bad_key" | "bad_status" };

// Today: every meal is on by default. One tap skips it, another tap puts it back.
export default function TodayPage() {
  const student = useStudent();
  const { supabase, studentId, ready, offline: startedOffline, problem, retry, checked } = student;
  const today = useIstToday();
  const tomorrow = istDate(1);
  const { meals, setMeals, loaded, live, offline, refresh } = useMeals(student, today, tomorrow);
  const [plates, setPlates] = useState<number | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [toast, say] = useToast();

  // Online: get passes onto the phone now, before the student reaches the counter.
  useEffect(() => {
    if (!supabase || !studentId || !live) return;
    pruneOldPasses(studentId, istDate(-1));
    prefetchPasses(supabase, studentId, meals);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per live list, not on every tap
  }, [supabase, studentId, live, today, checked]);

  useEffect(() => {
    if (!supabase || !studentId || startedOffline) return;
    let cancelled = false;
    supabase.rpc("saved_plates", { p_since: today.slice(0, 8) + "01" }).then(({ data, error }) => {
      if (!cancelled && !error && typeof data === "number") setPlates(data);
    });
    return () => {
      cancelled = true;
    };
  }, [supabase, studentId, startedOffline, today, checked]);

  async function toggle(meal: MealWithStatus) {
    if (!supabase || !studentId || pending.has(meal.id)) return;
    const wanted = meal.status === "skipped" ? "booked" : "skipped";
    const before = meal.status;
    const show = (status: MealWithStatus["status"]) => setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status } : m)));
    const saved = () => {
      show(wanted);
      updateCachedStatus(studentId, meal.id, wanted);
      if (wanted === "skipped") forgetPass(studentId, meal.id);
      else prefetchPasses(supabase, studentId, [{ ...meal, status: wanted }]);
    };
    const doneText = wanted === "skipped" ? `Skipped. You can undo till ${istTime(meal.cutoff_at)}.` : `${cap(meal.type)} is on for you.`;
    const key = newTapKey(); // same key on every retry, so a retry can't double-apply
    setPending((p) => new Set(p).add(meal.id)); // one change at a time per meal
    // Optimistic UI: show the change at once, put it back if the server says no.
    show(wanted);
    say(doneText);
    try {
      const result = await withRetry(async () => {
        const { data, error } = await supabase.rpc("set_booking", { p_meal_id: meal.id, p_status: wanted, p_key: key });
        if (error) throw error;
        return data as RpcResult;
      });
      if (!result.ok) {
        show(before);
        say(reasonText[result.reason as keyof typeof reasonText] ?? "That didn't work. Please try again.");
      } else {
        saved();
      }
    } catch {
      // No answer arrived. The change may still have been saved, so ask instead of guessing.
      say("Couldn't confirm that. Checking…");
      const r = await refresh();
      const now = r.live ? r.meals.find((m) => m.id === meal.id)?.status : undefined;
      if (now === wanted) {
        saved();
        say(doneText);
      } else if (now) {
        say("That didn't go through, so nothing changed. Please try again.");
      } else {
        // refresh() has put the saved copy (the old status) on screen, or a newer list.
        say("No connection, so we can't tell if that was saved. The real status will show once you're back online.");
      }
    } finally {
      setPending((p) => {
        const next = new Set(p);
        next.delete(meal.id);
        return next;
      });
    }
  }

  if (ready && problem && !studentId) {
    return (
      <Shell title="Pashmina" supabase={supabase}>
        <StatusNote offline={startedOffline} problem={problem} retry={retry} supabase={supabase} />
      </Shell>
    );
  }
  if (ready && !studentId) {
    return (
      <Shell title="Pashmina">
        <NotLinked supabase={supabase} />
      </Shell>
    );
  }

  const days = [...new Set(meals.map((m) => m.date))];

  return (
    <Shell title="Pashmina" subtitle="meals on, unless you skip" supabase={supabase}>
      {plates !== null && plates > 0 && (
        <div className="card plates">
          <b>{plates}</b>
          <span>plates saved in your hostel this month, because people skipped early. Thank you.</span>
        </div>
      )}
      <StatusNote offline={offline} problem={null} />
      {!loaded && meals.length === 0 && <p className="note">Weaving your week…</p>}
      {loaded && meals.length === 0 && (
        <p className="note">{offline ? "Nothing is saved on this phone yet. Connect once to load the menu." : "No meals listed yet for today or tomorrow."}</p>
      )}

      {days.map((day) => (
        <section key={day}>
          <h2>{dayName(day)}</h2>
          {meals
            .filter((m) => m.date === day)
            .map((meal) => {
              const open = isOpen(meal);
              const skipped = meal.status === "skipped";
              const busy = pending.has(meal.id);
              return (
                <div key={meal.id} className={`card meal ${skipped ? "skipped" : ""}`}>
                  <div className="what">
                    <div className="type">{meal.type}</div>
                    <div className="menu">{menuText(meal)}</div>
                    <div className="cutoff">
                      {meal.status === "consumed" ? "Eaten" : open ? `Change till ${istTime(meal.cutoff_at)}` : "Closed for changes"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={skipped ? "saffron" : "soft"}
                    disabled={!open || !live || meal.status === "consumed" || busy}
                    onClick={() => toggle(meal)}
                    aria-pressed={skipped}
                    aria-label={`${skipped ? "Put back" : "Skip"} ${meal.type} on ${dayName(meal.date)}`}
                  >
                    {busy ? "Saving…" : skipped ? "Put back" : "Skip"}
                  </button>
                </div>
              );
            })}
        </section>
      ))}
      <Toast text={toast} />
    </Shell>
  );
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
