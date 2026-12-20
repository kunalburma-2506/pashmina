"use client";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import NotLinked from "@/components/NotLinked";
import Shell from "@/components/Shell";
import { loadMeals, type MealWithStatus } from "@/components/meals";
import { dayName, istDate, useStudent } from "@/components/useStudent";

const PASS_KEY = "pashmina-pass:";

// Meal Pass: a signed QR for each meal you're eating. Saved on the phone, so it
// still shows at the counter when the wifi is bad.
export default function PassPage() {
  const { supabase, session, studentId, ready } = useStudent();
  const [meals, setMeals] = useState<MealWithStatus[]>([]);
  const [qr, setQr] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase || !studentId) return;
    loadMeals(supabase, istDate(), istDate()).then(async (r) => {
      const eating = r.meals.filter((m) => m.status !== "skipped");
      setMeals(eating);
      // Show passes already saved on this phone (works offline).
      const saved: Record<string, string> = {};
      for (const m of eating) {
        const token = localStorage.getItem(PASS_KEY + m.id);
        if (token) saved[m.id] = await QRCode.toDataURL(token, { margin: 1, width: 480, color: { dark: "#4A2C2A", light: "#FFFAF2" } });
      }
      setQr(saved);
    });
  }, [supabase, studentId]);

  async function getPass(meal: MealWithStatus) {
    if (!session) return;
    setMessage(null);
    try {
      const res = await fetch(`/api/pass?meal=${encodeURIComponent(meal.id)}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const body = await res.json();
      if (!res.ok) {
        setMessage(body.message ?? "Couldn't make the pass.");
        return;
      }
      localStorage.setItem(PASS_KEY + meal.id, body.token);
      const url = await QRCode.toDataURL(body.token, { margin: 1, width: 480, color: { dark: "#4A2C2A", light: "#FFFAF2" } });
      setQr((q) => ({ ...q, [meal.id]: url }));
    } catch {
      setMessage("No connection. Get your pass once while online; after that it works offline.");
    }
  }

  if (ready && !studentId) {
    return (
      <Shell title="Meal Pass">
        <NotLinked />
      </Shell>
    );
  }

  return (
    <Shell title="Meal Pass" subtitle={dayName(istDate())}>
      <p className="note">Show this at the counter. It works even with no signal, once it&apos;s saved.</p>
      {message && <p className="note bad">{message}</p>}
      {ready && meals.length === 0 && <p className="note">No meals for you today.</p>}
      {meals.map((meal) => (
        <div key={meal.id} className="card" style={{ textAlign: "center" }}>
          <h2 style={{ marginTop: 0, textTransform: "capitalize" }}>{meal.type}</h2>
          {qr[meal.id] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="qr" src={qr[meal.id]} alt={`Meal Pass QR code for ${meal.type}`} />
          ) : (
            <button onClick={() => getPass(meal)}>Get pass</button>
          )}
        </div>
      ))}
    </Shell>
  );
}
