"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import DayWeave from "@/components/DayWeave";
import Icon, { mealIcon } from "@/components/Icon";
import { closing, mealState, price, SkipOrBook } from "@/components/MealCard";
import { isOpen, menuText, type MealWithStatus } from "@/components/meals";
import { prefetchPasses, pruneOldPasses } from "@/components/passes";
import PassSheet from "@/components/PassSheet";
import { loadIdentity } from "@/components/session";
import { StatusNote, Toast, useToast } from "@/components/Shell";
import Sky from "@/components/Sky";
import { studentGate } from "@/components/StudentGate";
import { useBooking } from "@/components/useBooking";
import { useMeals } from "@/components/useMeals";
import { useMealTimes } from "@/components/useMealTimes";
import { useNow } from "@/components/useNow";
import { firstName, useProfile } from "@/components/useProfile";
import { dayInText, dayName, istDate, useIstToday, useStudent } from "@/components/useStudent";
import { isServing, nextMeal, timeRange } from "@/lib/serving";

// Student home: the next meal in one glance, then the rest of the day.
export default function HomePage() {
  const student = useStudent();
  const { supabase, studentId, offline: startedOffline, checked } = student;
  const today = useIstToday();
  const list = useMeals(student, today, istDate(1));
  const { meals, loaded, live, offline } = list;
  const [toast, say] = useToast();
  const { pending, choose } = useBooking(student, list, say);
  const times = useMealTimes(supabase, !!studentId && !student.offline);
  const { profile } = useProfile(supabase, !!studentId && !startedOffline);
  const now = useNow();
  const [plates, setPlates] = useState<number | null>(null);
  const [pass, setPass] = useState<MealWithStatus | null>(null);
  const [alsoAdmin, setAlsoAdmin] = useState(false);

  // Online: get passes onto the phone now, before the student reaches the counter.
  useEffect(() => {
    setAlsoAdmin(!!loadIdentity()?.manager);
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

  const gate = studentGate(student, "Pashmina", { meals: true });
  if (gate) return gate;

  const todays = meals.filter((m) => m.date === today);
  const tomorrows = meals.filter((m) => m.date !== today);
  const timeOf = (type: string) => times.find((t) => t.type === type);
  const nextType = now ? nextMeal(times, todays.map((m) => m.type), now) : null;
  const next = todays.find((m) => m.type === nextType) ?? (now ? tomorrows[0] : undefined);
  const nextTime = next && timeOf(next.type);
  const serving = !!nextTime && next.date === today && !!now && isServing(nextTime, now);
  // After the last meal the list shows tomorrow, so there's always something to plan.
  const rest = (next && next.date !== today ? tomorrows : todays).filter((m) => m.id !== next?.id);

  return (
    <main>
      <Sky hostel={profile?.student?.hostel} name={firstName(profile?.student?.name)} fullName={profile?.student?.name} profileHref="/me">
        <DayWeave meals={next && next.date !== today ? tomorrows : todays} />
      </Sky>
      <div className="shell">
        {next && (
          <section className="next" data-meal={next.type} aria-label="Next meal">
            <div className="next-top">
              <span>{serving ? "Being served now" : `Next, ${dayInText(next.date)}`}</span>
              <span className={`chip ${mealState(next).tone}`}>{mealState(next).text}</span>
            </div>
            <div className="big type">{next.type}</div>
            <p className="menu-line">{menuText(next)}</p>
            <p className="note">
              {nextTime && timeRange(nextTime)}
              {isOpen(next) && next.status !== "consumed" && `. ${price(next)}, change till ${closing(next)}.`}
            </p>
            {isOpen(next) && next.status !== "consumed" && (
              <SkipOrBook meal={next} busy={pending.has(next.id)} disabled={!live || pending.has(next.id)} onChoose={(w) => choose(next, w)} />
            )}
            {next.status === "booked" && next.date === today && (
              <button type="button" className={`wide meal-pass ${isOpen(next) ? "line" : ""}`} onClick={() => setPass(next)}>
                <Icon name="qr" size={22} />
                Show my pass
              </button>
            )}
          </section>
        )}
        <StatusNote offline={offline} problem={null} />
        {!loaded && meals.length === 0 && <p className="note" style={{ marginTop: 20 }}>Weaving your day…</p>}
        {loaded && meals.length === 0 && (
          <p className="note" style={{ marginTop: 20 }}>{offline ? "Nothing is saved on this phone yet. Connect once to load the menu." : "The mess hasn't listed any meals yet."}</p>
        )}

        <div className="pills">
          <Link className="pill" href="/loom">
            <Icon name="week" size={21} />
            Plan my week
          </Link>
          <Link className="pill" href="/history">
            <Icon name="history" size={21} />
            Booking history
          </Link>
          {alsoAdmin && (
            <Link className="pill" href="/manager">
              <Icon name="swap" size={21} />
              Admin side
            </Link>
          )}
        </div>

        {rest.length > 0 && (
          <>
            <h2>{next && next.date !== today ? "Tomorrow" : "Today"}</h2>
            <ul className="list">
              {rest.map((m) => {
                const t = timeOf(m.type);
                return (
                  <li key={m.id}>
                    <Link className="item" href={m.date === today ? "/meals" : "/meals#tomorrow"}>
                      <span className="badge" data-meal={m.type}>
                        <Icon name={mealIcon(m.type)} />
                      </span>
                      <span className="grow">
                        <span className="type">{m.type}</span>
                        <span className="sub" style={{ display: "block" }}>{t && timeRange(t)}</span>
                      </span>
                      <span className={`chip ${mealState(m).tone}`}>{mealState(m).text}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {plates !== null && plates > 0 && (
          <div className="card plates">
            <b>{plates}</b>
            <span>{plates === 1 ? "plate" : "plates"} of food saved in your hostel this month, because people skipped in time.</span>
          </div>
        )}
      </div>
      <PassSheet meal={pass} studentId={studentId} supabase={supabase} when={pass ? `${dayName(pass.date)}, ${timeOf(pass.type) ? timeRange(timeOf(pass.type)!) : ""}` : ""} onClose={() => setPass(null)} />
      <Toast text={toast} />
    </main>
  );
}
