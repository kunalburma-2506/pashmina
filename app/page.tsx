"use client";
import { useCallback, useEffect, useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { Toast } from "@/components/Shell";
import { isOpen, loadMeals, menuText, type MealWithStatus } from "@/components/meals";
import { dayName, istDate, istTime, newTapKey, useStudent, withRetry } from "@/components/useStudent";
import { reasonText, type RefuseReason } from "@/lib/rules/booking";

type RpcResult = { ok: true; status: string } | { ok: false; reason: RefuseReason | "not_linked" | "bad_key" };

// Today: every meal is on by default. One tap skips it, another tap puts it back.
export default function TodayPage() {
  const { supabase, studentId, ready } = useStudent();
  const [meals, setMeals] = useState<MealWithStatus[]>([]);
  const [offline, setOffline] = useState(false);
  const [plates, setPlates] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const say = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 3500);
  }, []);

  useEffect(() => {
    if (!supabase || !studentId) return;
    loadMeals(supabase, istDate(), istDate(1)).then((r) => {
      setMeals(r.meals);
      setOffline(r.offline);
    });
    supabase
      .rpc("saved_plates", { p_since: istDate().slice(0, 8) + "01" })
      .then(({ data }) => setPlates(typeof data === "number" ? data : null));
  }, [supabase, studentId]);

  async function toggle(meal: MealWithStatus) {
    if (!supabase) return;
    const wanted = meal.status === "skipped" ? "booked" : "skipped";
    const before = meal.status;
    const key = newTapKey(); // same key on every retry, so a retry can't double-apply
    // Optimistic UI: show the change at once, fix it if the server says no.
    setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status: wanted } : m)));
    say(wanted === "skipped" ? `Skipped. You can undo till ${istTime(meal.cutoff_at)}.` : `${cap(meal.type)} is on for you.`);
    try {
      const result = await withRetry(async () => {
        const { data, error } = await supabase.rpc("set_booking", {
          p_meal_id: meal.id,
          p_status: wanted,
          p_key: key,
        });
        if (error) throw error;
        return data as RpcResult;
      });
      if (!result.ok) {
        setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status: before } : m)));
        say(reasonText[result.reason] ?? "That didn't work. Please try again.");
      }
    } catch {
      setMeals((ms) => ms.map((m) => (m.id === meal.id ? { ...m, status: before } : m)));
      say("No connection, so nothing changed. Please try again when you're online.");
    }
  }

  if (ready && !studentId) {
    return (
      <Shell title="Pashmina">
        <NotLinked />
      </Shell>
    );
  }

  const days = [...new Set(meals.map((m) => m.date))];

  return (
    <Shell title="Pashmina" subtitle="meals on, unless you skip">
      {plates !== null && plates > 0 && (
        <div className="card plates">
          <b>{plates}</b>
          <span>plates saved in your hostel this month, because people skipped early. Thank you.</span>
        </div>
      )}
      {offline && <p className="note bad">You&apos;re offline. Showing the menu saved on your phone.</p>}
      {!ready && <p className="note">Weaving your week…</p>}
      {ready && meals.length === 0 && !offline && <p className="note">No meals listed yet for today or tomorrow.</p>}

      {days.map((day) => (
        <section key={day}>
          <h2>{dayName(day)}</h2>
          {meals
            .filter((m) => m.date === day)
            .map((meal) => {
              const open = isOpen(meal);
              const skipped = meal.status === "skipped";
              return (
                <div key={meal.id} className={`card meal ${skipped ? "skipped" : ""}`}>
                  <div className="what">
                    <div className="type">{meal.type}</div>
                    <div className="menu">{menuText(meal)}</div>
                    <div className="cutoff">
                      {open ? `Change till ${istTime(meal.cutoff_at)}` : "Closed for changes"}
                      {meal.status === "consumed" && " · eaten"}
                    </div>
                  </div>
                  <button
                    className={skipped ? "saffron" : "soft"}
                    disabled={!open || offline || meal.status === "consumed"}
                    onClick={() => toggle(meal)}
                    aria-pressed={skipped}
                  >
                    {skipped ? "Put back" : "Skip"}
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
