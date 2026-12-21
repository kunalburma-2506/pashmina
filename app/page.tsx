"use client";
import { useCallback, useEffect, useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { StatusNote, Toast } from "@/components/Shell";
import { isOpen, loadMeals, menuText, updateCachedStatus, type MealWithStatus } from "@/components/meals";
import { forgetPass, prefetchPasses, pruneOldPasses } from "@/components/passes";
import { dayName, istDate, istTime, newTapKey, useIstToday, useStudent, withRetry } from "@/components/useStudent";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";

type RpcResult = { ok: true; status: string } | { ok: false; reason: RefuseReason | "not_linked" | "bad_key" | "bad_status" };

// Today: every meal is on by default. One tap skips it, another tap puts it back.
export default function TodayPage() {
  const { supabase, studentId, ready, offline: startedOffline, problem, retry, checked } = useStudent();
  const today = useIstToday();
  const tomorrow = istDate(1);
  const [meals, setMeals] = useState<MealWithStatus[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const [plates, setPlates] = useState<number | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<string | null>(null);

  const say = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 3500);
  }, []);

  useEffect(() => {
    if (!supabase || !studentId) return;
    let cancelled = false;
    setLoaded(false);
    loadMeals(supabase, studentId, today, tomorrow).then((r) => {
      if (cancelled) return;
      setMeals(r.meals);
      setOffline(r.offline);
      setLoaded(true);
      if (!r.offline) {
        pruneOldPasses(studentId, istDate(-1));
        prefetchPasses(supabase, studentId, r.meals); // so passes are on the phone before the counter
      }
    });
    supabase.rpc("saved_plates", { p_since: today.slice(0, 8) + "01" }).then(({ data, error }) => {
      if (!cancelled && !error && typeof data === "number") setPlates(data);
    });
    return () => {
      cancelled = true;
    };
  }, [supabase, studentId, today, tomorrow, checked]);

  async function toggle(meal: MealWithStatus) {
    if (!supabase || !studentId || pending.has(meal.id)) return;
    const wanted = meal.status === "skipped" ? "booked" : "skipped";
    const before = meal.status;
    const key = newTapKey(); // same key on every retry, so a retry can't double-apply
    setPending((p) => new Set(p).add(meal.id)); // one change at a time per meal
    // Optimistic UI: show the change at once, put it back if the server says no.
    setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status: wanted } : m)));
    say(wanted === "skipped" ? `Skipped. You can undo till ${istTime(meal.cutoff_at)}.` : `${cap(meal.type)} is on for you.`);
    try {
      const result = await withRetry(async () => {
        const { data, error } = await supabase.rpc("set_booking", { p_meal_id: meal.id, p_status: wanted, p_key: key });
        if (error) throw error;
        return data as RpcResult;
      });
      if (!result.ok) {
        setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status: before } : m)));
        say(reasonText[result.reason as keyof typeof reasonText] ?? "That didn't work. Please try again.");
      } else {
        updateCachedStatus(studentId, meal.id, wanted);
        if (wanted === "skipped") forgetPass(studentId, meal.id);
        else prefetchPasses(supabase, studentId, [{ ...meal, status: wanted }]);
      }
    } catch {
      setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status: before } : m)));
      say("No connection, so nothing changed. Please try again when you're online.");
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
  const isOffline = offline || startedOffline;

  return (
    <Shell title="Pashmina" subtitle="meals on, unless you skip" supabase={supabase}>
      {plates !== null && plates > 0 && (
        <div className="card plates">
          <b>{plates}</b>
          <span>plates saved in your hostel this month, because people skipped early. Thank you.</span>
        </div>
      )}
      <StatusNote offline={isOffline} problem={null} />
      {(!ready || (studentId && !loaded)) && <p className="note">Weaving your week…</p>}
      {loaded && meals.length === 0 && (
        <p className="note">{isOffline ? "Nothing is saved on this phone yet. Connect once to load the menu." : "No meals listed yet for today or tomorrow."}</p>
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
                    disabled={!open || isOffline || meal.status === "consumed" || busy}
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
