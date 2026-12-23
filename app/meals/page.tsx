"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import MealCard from "@/components/MealCard";
import type { MealWithStatus } from "@/components/meals";
import { prefetchPasses } from "@/components/passes";
import PassSheet from "@/components/PassSheet";
import Shell, { StatusNote, Toast, useToast } from "@/components/Shell";
import { studentGate } from "@/components/StudentGate";
import { useBooking } from "@/components/useBooking";
import { useMeals } from "@/components/useMeals";
import { useMealTimes } from "@/components/useMealTimes";
import { useNow } from "@/components/useNow";
import { dayInText, dayName, istDate, useIstToday, useStudent } from "@/components/useStudent";
import { timeRange } from "@/lib/serving";

const DAYS = [
  { name: "Yesterday", offset: -1 },
  { name: "Today", offset: 0 },
  { name: "Tomorrow", offset: 1 },
];

export default function MealsPage() {
  const student = useStudent();
  const { supabase, studentId } = student;
  useIstToday(); // redraws after midnight
  useNow(); // and when a meal closes for changes
  const [offset, setOffset] = useState(0);
  const list = useMeals(student, istDate(-1), istDate(1));
  const { meals, loaded, live, offline } = list;
  const [toast, say] = useToast();
  const { pending, choose } = useBooking(student, list, say);
  const times = useMealTimes(supabase, !!studentId && !student.offline);
  const [pass, setPass] = useState<MealWithStatus | null>(null);

  useEffect(() => {
    if (location.hash === "#tomorrow") setOffset(1);
  }, []);

  // Online: get today's and tomorrow's passes onto the phone, for a counter with no signal.
  useEffect(() => {
    if (supabase && studentId && live) prefetchPasses(supabase, studentId, meals.filter((m) => m.date >= istDate()));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per live list, not on every tap
  }, [supabase, studentId, live]);

  const gate = studentGate(student, "Meals", { meals: true });
  if (gate) return gate;

  const day = istDate(offset);
  const shown = meals.filter((m) => m.date === day);
  const passTime = pass && times.find((t) => t.type === pass.type);
  return (
    <Shell
      title="Meals"
      action={
        <>
          <Link className="icon-button" href="/loom" aria-label="Plan my week">
            <Icon name="week" />
          </Link>
          <Link className="icon-button" href="/history" aria-label="Booking history" style={{ marginLeft: 6 }}>
            <Icon name="history" />
          </Link>
        </>
      }
    >
      <div className="pills" role="tablist" aria-label="Day">
        {DAYS.map((d) => (
          <button key={d.name} type="button" role="tab" className="pill" aria-selected={offset === d.offset} onClick={() => setOffset(d.offset)}>
            {d.name}
          </button>
        ))}
      </div>
      <StatusNote offline={offline} problem={null} />
      {!loaded && shown.length === 0 && <p className="note" style={{ marginTop: 16 }}>Loading the menu…</p>}
      {loaded && shown.length === 0 && (
        <p className="note" style={{ marginTop: 16 }}>
          {offline ? "This day isn't saved on this phone. Connect once to load it." : `No meals listed for ${dayInText(day)}.`}
        </p>
      )}
      {shown.map((m) => (
        <MealCard
          key={m.id}
          meal={m}
          time={times.find((t) => t.type === m.type)}
          busy={pending.has(m.id)}
          live={live}
          onChoose={(w) => choose(m, w)}
          onPass={() => setPass(m)}
        />
      ))}
      <PassSheet meal={pass} studentId={studentId} supabase={supabase} when={pass ? `${dayName(pass.date)}, ${passTime ? timeRange(passTime) : ""}` : ""} onClose={() => setPass(null)} />
      <Toast text={toast} />
    </Shell>
  );
}
