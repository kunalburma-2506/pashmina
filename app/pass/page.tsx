"use client";
import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import NotLinked from "@/components/NotLinked";
import Shell, { StatusNote } from "@/components/Shell";
import { loadMeals } from "@/components/meals";
import { fetchPass, prefetchPasses, savedPass, savedPassesForDay, type SavedPass } from "@/components/passes";
import { loadIdentity, NeedsLogin } from "@/components/session";
import { dayName, useIstToday, useStudent } from "@/components/useStudent";

interface PassRow {
  mealId: string;
  type: string;
  date: string;
  pass: SavedPass | null;
}

const qrOptions = { margin: 1, width: 480, color: { dark: "#4A2C2A", light: "#FFFAF2" } };

/** Passes saved on this phone for a day, as rows (no network needed). */
function savedRows(studentId: string, date: string): PassRow[] {
  return savedPassesForDay(studentId, date).map((p) => ({ mealId: p.mealId, type: p.type, date: p.date, pass: p }));
}

// Meal Pass: a signed QR for each meal you're eating today. Saved on the phone, so
// it shows at the counter with no signal, straight away, even if the login expired.
export default function PassPage() {
  const { supabase, studentId, ready, offline: startedOffline, problem, retry, checked } = useStudent();
  const today = useIstToday();
  const [rows, setRows] = useState<PassRow[]>([]);
  const [qr, setQr] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busyMeal, setBusyMeal] = useState<string | null>(null);

  const draw = useCallback(async (list: PassRow[]) => {
    const images: Record<string, string> = {};
    for (const r of list) if (r.pass) images[r.mealId] = await QRCode.toDataURL(r.pass.token, qrOptions);
    setQr(images);
  }, []);

  // 1. Instantly: whatever is saved on this phone. No login check, no network.
  useEffect(() => {
    const id = loadIdentity()?.studentId;
    if (!id) return;
    const saved = savedRows(id, today);
    if (saved.length > 0) {
      setRows(saved);
      draw(saved);
    }
  }, [today, draw]);

  // 2. Then: the real meal list (or the saved one), and missing passes in the background.
  const load = useCallback(async () => {
    if (!supabase || !studentId) return;
    const r = await loadMeals(supabase, studentId, today, today);
    const build = (): PassRow[] => {
      const eating = r.meals.filter((m) => m.status !== "skipped");
      const list: PassRow[] = eating.map((m) => ({ mealId: m.id, type: m.type, date: m.date, pass: savedPass(studentId, m.id) }));
      // Saved passes for meals the list doesn't know about (no saved menu): still show them.
      const known = new Set(r.meals.map((m) => m.id));
      for (const s of savedRows(studentId, today)) if (!known.has(s.mealId)) list.push(s);
      return list;
    };
    let list = build();
    setRows(list);
    setOffline(r.offline);
    setLoaded(true);
    await draw(list);
    if (!r.offline) {
      await prefetchPasses(supabase, studentId, r.meals.filter((m) => m.status !== "skipped"));
      list = build();
      setRows(list);
      await draw(list);
    }
  }, [supabase, studentId, today, draw]);

  useEffect(() => {
    load();
  }, [load, checked]);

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
  if (ready && problem && !studentId && !hasSaved) {
    return (
      <Shell title="Meal Pass" supabase={supabase}>
        <StatusNote offline={startedOffline} problem={problem} retry={retry} supabase={supabase} />
      </Shell>
    );
  }
  if (ready && !studentId && !problem && !hasSaved) {
    return (
      <Shell title="Meal Pass">
        <NotLinked supabase={supabase} />
      </Shell>
    );
  }

  const isOffline = offline || startedOffline;

  return (
    <Shell title="Meal Pass" subtitle={dayName(today)} supabase={supabase}>
      <p className="note">Show this at the counter. Once it&apos;s saved, it works even with no signal.</p>
      <StatusNote offline={isOffline} problem={null} />
      {message && <p className="note bad">{message}</p>}
      {rows.length === 0 && !loaded && <p className="note">Getting your passes…</p>}
      {loaded && rows.length === 0 && (
        <p className="note">{isOffline ? "No pass is saved on this phone for today. Connect once to get it." : "No meals for you today."}</p>
      )}
      {rows.map((row) => (
        <div key={row.mealId} className="card" style={{ textAlign: "center" }}>
          <h2 style={{ marginTop: 0, textTransform: "capitalize" }}>{row.type}</h2>
          {qr[row.mealId] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="qr" src={qr[row.mealId]} alt={`Meal Pass QR code for ${row.type}`} />
          ) : (
            <button type="button" onClick={() => getPass(row)} disabled={isOffline || !supabase || busyMeal === row.mealId}>
              {busyMeal === row.mealId ? "Getting pass…" : "Get pass"}
            </button>
          )}
        </div>
      ))}
    </Shell>
  );
}
