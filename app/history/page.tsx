"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Icon, { mealIcon } from "@/components/Icon";
import { loadIdentity } from "@/components/session";
import Shell, { StatusNote } from "@/components/Shell";
import { useMealTimes } from "@/components/useMealTimes";
import { useNow } from "@/components/useNow";
import { studentGate } from "@/components/StudentGate";
import { dayInText, dayName, istDate, istTime, useIstToday, useStudent } from "@/components/useStudent";
import { rupees } from "@/lib/rules/wallet";
import { istMinutes, minutesOf, type MealTime } from "@/lib/serving";

interface Past {
  id: string;
  date: string;
  type: string;
  cutoff_at: string;
  status: "booked" | "skipped" | "consumed";
  changed_at: string | null;
  scanned_at: string | null;
  price_paise: number | null;
  /** the mess office gave the price back */
  refunded?: boolean;
}
type Kind = "eaten" | "missed" | "skipped" | "coming";
const LOOK: Record<Kind, { text: string; tone: string }> = {
  eaten: { text: "Eaten", tone: "good" },
  missed: { text: "No scan", tone: "bad" },
  skipped: { text: "Skipped", tone: "wait" },
  coming: { text: "Booked", tone: "quiet" },
};

/** Is it over? Yesterday's meals are; today's are once serving has ended. */
function isOver(m: Past, today: string, times: MealTime[]): boolean {
  const t = times.find((x) => x.type === m.type);
  return m.date < today || (m.date === today && !!t && istMinutes() >= minutesOf(t.serve_to));
}

/** "Skipped at 9:00 pm", with the day when that wasn't the day of the meal */
function skippedAt(m: Past): string {
  if (!m.changed_at) return "Skipped";
  const day = istDate(0, new Date(m.changed_at));
  if (day === m.date) return `Skipped at ${istTime(m.changed_at)}`;
  const name = dayInText(day);
  return `Skipped ${name === "today" ? "" : "on "}${name}, ${istTime(m.changed_at)}`;
}

/** "2026-12" moved by n months */
function shift(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}
const lastDay = (month: string) => `${month}-${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()}`;
const monthName = (month: string) => new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(`${month}-15T12:00:00+05:30`));
const saveKey = (studentId: string) => `pashmina-history:${studentId}`;

export default function HistoryPage() {
  const student = useStudent();
  const { supabase, studentId, offline, checked, retry } = student;
  const today = useIstToday();
  const now = useNow(60_000); // the month's name comes from the phone, not from the day the app was built
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(() => istDate().slice(0, 7));
  const [rows, setRows] = useState<{ month: string; list: Past[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Kind | null>(null);
  const times = useMealTimes(supabase, !!studentId && !offline);
  const latest = useRef(0);

  // The newest month is saved on the phone, so it shows at once and offline.
  useEffect(() => {
    const id = loadIdentity()?.studentId;
    try {
      const saved = id && JSON.parse(localStorage.getItem(saveKey(id)) ?? "null");
      if (saved?.month === istDate().slice(0, 7)) setRows((r) => r ?? saved);
    } catch {
      // ignore
    }
  }, []);

  const load = useCallback(async () => {
    if (!supabase || !studentId || offline) return;
    const mine = ++latest.current;
    const end = lastDay(month) < today ? lastDay(month) : today;
    const { data, error } = await supabase.rpc("my_history", { p_from: `${month}-01`, p_to: end });
    if (mine !== latest.current) return;
    setFailed(!!error);
    if (error) return;
    const next = { month, list: data as Past[] };
    setRows(next);
    if (month === thisMonth) {
      try {
        localStorage.setItem(saveKey(studentId), JSON.stringify(next));
      } catch {
        // storage full: fine
      }
    }
  }, [supabase, studentId, offline, month, today, thisMonth]);
  useEffect(() => {
    load();
  }, [load, checked]);

  const gate = studentGate(student, "Booking history");
  if (gate) return gate;

  const kindOf = (m: Past): Kind =>
    m.scanned_at || m.status === "consumed" ? "eaten" : m.status === "skipped" ? "skipped" : isOver(m, today, times) ? "missed" : "coming";
  const list = rows?.month === month ? rows.list : null;
  const count = (k: Kind) => list?.filter((m) => kindOf(m) === k).length;
  const shown = list?.filter((m) => !filter || kindOf(m) === filter) ?? [];
  const days = [...new Set(shown.map((m) => m.date))];

  return (
    <Shell title="Booking history" back="/meals">
      <StatusNote offline={offline} problem={null} />
      <section className="card">
        <div className="month">
          <button type="button" className="icon-button" aria-label="Month before" onClick={() => setMonth(shift(month, -1))}>
            <Icon name="back" />
          </button>
          <b>{!now ? "\u00a0" : month === thisMonth ? `${monthName(month).split(" ")[0]} so far` : monthName(month)}</b>
          <button type="button" className="icon-button" aria-label="Month after" disabled={month >= thisMonth} onClick={() => setMonth(shift(month, 1))}>
            <Icon name="right" />
          </button>
        </div>
        <div className="tally">
          {(["eaten", "missed", "skipped"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(filter === k ? null : k)}>
              <b>{count(k) ?? "–"}</b>
              {LOOK[k].text}
            </button>
          ))}
        </div>
      </section>
      {failed && (
        <p className="note bad">
          Couldn&apos;t load this month.{" "}
          <button type="button" className="link-button" onClick={() => { retry(); load(); }}>
            Try again
          </button>
        </p>
      )}
      {!list && !failed && !offline && <p className="note">Loading…</p>}
      {!list && offline && <p className="note">This month isn&apos;t saved on this phone.</p>}
      {list && shown.length === 0 && <p className="note">{filter ? "None of these this month." : "No meals in this month yet."}</p>}
      {days.map((d) => (
        <section key={d}>
          <h2>{dayName(d)}</h2>
          <ul className="list">
            {shown.filter((m) => m.date === d).map((m) => {
              const k = kindOf(m);
              return (
                <li key={m.id}>
                  <div className="item">
                    <span className="badge" data-meal={m.type}>
                      <Icon name={mealIcon(m.type)} />
                    </span>
                    <span className="grow">
                      <span className="type">{m.type}</span>
                      <span className="sub" style={{ display: "block" }}>
                        {m.scanned_at ? `Scanned at ${istTime(m.scanned_at)}` : k === "skipped" ? skippedAt(m) : k === "missed" ? "Booked, but no scan" : "Still to come"}
                        {m.price_paise ? `, ${rupees(m.price_paise)}${m.refunded ? " refunded" : ""}` : k === "skipped" ? ", free" : ""}
                      </span>
                    </span>
                    <span className={`chip ${LOOK[k].tone}`}>{LOOK[k].text}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </Shell>
  );
}
