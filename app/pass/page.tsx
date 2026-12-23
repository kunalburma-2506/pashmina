"use client";
import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import Shell, { StatusNote } from "@/components/Shell";
import { fetchPass, prefetchPasses, savedPass, savedPassesForDay, type SavedPass } from "@/components/passes";
import { qrOptions } from "@/components/PassSheet";
import { studentGate } from "@/components/StudentGate";
import { useMealTimes } from "@/components/useMealTimes";
import { loadIdentity, NeedsLogin } from "@/components/session";
import { useMeals } from "@/components/useMeals";
import { useIstToday, useStudent } from "@/components/useStudent";
import { mealForNow } from "@/lib/serving";

interface PassRow {
  mealId: string;
  type: string;
  date: string;
  pass: SavedPass | null;
}

/** Passes saved on this phone for a day, as rows (no network needed). */
function savedRows(studentId: string, date: string): PassRow[] {
  return savedPassesForDay(studentId, date).map((p) => ({ mealId: p.mealId, type: p.type, date: p.date, pass: p }));
}

// Meal Pass: a signed QR for each meal you're eating today. Saved on the phone, so
// it shows at the counter with no signal, straight away, even if the login expired.
export default function PassPage() {
  const student = useStudent();
  const { supabase, studentId } = student;
  const today = useIstToday();
  const { meals, loaded, live, offline } = useMeals(student, today, today);
  const times = useMealTimes(supabase, !!studentId && !student.offline);
  const [rows, setRows] = useState<PassRow[]>([]);
  const [qr, setQr] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busyMeal, setBusyMeal] = useState<string | null>(null);

  const draw = useCallback(async (list: PassRow[]) => {
    const images: Record<string, string> = {};
    for (const r of list) if (r.pass) images[r.mealId] = await QRCode.toDataURL(r.pass.token, qrOptions);
    setQr(images);
  }, []);

  // Straight away: whatever is saved on this phone, with no login check and no network.
  // Once the live list is in: missing passes are fetched in the background.
  useEffect(() => {
    const id = studentId ?? loadIdentity()?.studentId;
    if (!id) return;
    let cancelled = false;
    const show = async () => {
      if (cancelled) return;
      const eating = meals.filter((m) => m.status !== "skipped");
      const list: PassRow[] = eating.map((m) => ({ mealId: m.id, type: m.type, date: m.date, pass: savedPass(id, m.id) }));
      // Saved passes for meals the list doesn't know about (no saved menu): still show them.
      const known = new Set(meals.map((m) => m.id));
      for (const s of savedRows(id, today)) if (!known.has(s.mealId)) list.push(s);
      setRows(list);
      await draw(list);
    };
    show();
    if (live && supabase) prefetchPasses(supabase, id, meals).then(show);
    return () => {
      cancelled = true;
    };
  }, [supabase, studentId, meals, live, today, draw]);

  async function getPass(row: PassRow) {
    if (!supabase || !studentId) return;
    setMessage(null);
    setBusyMeal(row.mealId);
    try {
      const { pass, problem: why } = await fetchPass(supabase, studentId, { id: row.mealId, type: row.type, date: row.date });
      if (!pass) {
        setMessage(why ?? "Couldn't make the pass.");
        return;
      }
      const next = rows.map((r) => (r.mealId === row.mealId ? { ...r, pass } : r));
      setRows(next);
      await draw(next);
    } catch (e) {
      setMessage(
        e instanceof NeedsLogin ? "Please log in again to get new passes." : "No connection. Get your pass once while online; after that it works offline.",
      );
    } finally {
      setBusyMeal(null);
    }
  }

  const hasSaved = rows.some((r) => r.pass);
  const gate = hasSaved && !student.paused ? null : studentGate(student, "Today's passes", { meals: true });
  if (gate) return gate;
  // The pass needed now comes first.
  const now = mealForNow(times, rows.map((r) => r.type));
  const sorted = [...rows].sort((a, b) => Number(b.type === now) - Number(a.type === now));

  return (
    <Shell title="Today's passes" back="/meals">
      <p className="note">Show this at the counter. Once it&apos;s saved, it works even with no signal.</p>
      <StatusNote offline={offline} problem={null} />
      {message && <p className="note bad">{message}</p>}
      {rows.length === 0 && !loaded && <p className="note">Getting your passes…</p>}
      {loaded && rows.length === 0 && (
        <p className="note">{offline ? "No pass is saved on this phone for today. Connect once to get it." : "No meals for you today."}</p>
      )}
      {sorted.map((row) => (
        <div key={row.mealId} className="card" data-meal={row.type} style={{ textAlign: "center" }}>
          <h2 className="type" style={{ marginTop: 0, color: "var(--thread)" }}>{row.type}</h2>
          {qr[row.mealId] ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <div className="qr-box"><img className="qr" src={qr[row.mealId]} alt={`Meal Pass QR code for ${row.type}`} /></div>
          ) : (
            <button type="button" onClick={() => getPass(row)} disabled={!live || busyMeal === row.mealId}>
              {busyMeal === row.mealId ? "Getting pass…" : "Get pass"}
            </button>
          )}
        </div>
      ))}
    </Shell>
  );
}
