"use client";
// The Meal Pass QR for one meal, over whatever page you're on. Shows the copy saved on
// the phone first, so it works at the counter with no signal.
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { SupabaseClient } from "@/lib/supabase/browser";
import type { MealWithStatus } from "./meals";
import { fetchPass, savedPass } from "./passes";
import { loadIdentity, NeedsLogin } from "./session";
import Sheet from "./Sheet";

export const qrOptions = { margin: 1, width: 640, color: { dark: "#0D0F18", light: "#FFFFFF" } };

export default function PassSheet({
  meal,
  studentId,
  supabase,
  when,
  onClose,
}: {
  meal: MealWithStatus | null;
  studentId: string | null;
  supabase: SupabaseClient | null;
  when: string;
  onClose: () => void;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setQr(null);
    setProblem(null);
    // Before the login check is done (slow with no signal): the student this phone knows.
    const id = studentId ?? loadIdentity()?.studentId;
    if (!meal || !id) return;
    let cancelled = false;
    (async () => {
      let pass = savedPass(id, meal.id);
      if (!pass) {
        if (!supabase || !studentId) return;
        try {
          const r = await fetchPass(supabase, studentId, meal);
          if (!r.pass) {
            if (!cancelled) setProblem(r.problem ?? "Couldn't make the pass.");
            return;
          }
          pass = r.pass;
        } catch (e) {
          if (!cancelled) setProblem(e instanceof NeedsLogin ? "Please log in again to get this pass." : "No connection. Get your pass once while online; after that it works offline.");
          return;
        }
      }
      const image = await QRCode.toDataURL(pass.token, qrOptions);
      if (!cancelled) setQr(image);
    })();
    return () => {
      cancelled = true;
    };
  }, [meal, studentId, supabase, attempt]);

  return (
    <Sheet open={!!meal} title={meal ? `${meal.type.charAt(0).toUpperCase()}${meal.type.slice(1)} pass` : "Pass"} onClose={onClose}>
      <p className="note">{when}</p>
      <div className="qr-box">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {qr ? <img className="qr" src={qr} alt={`Meal Pass QR code for ${meal?.type}`} /> : <div className="qr" />}
      </div>
      {problem ? (
        <>
          <p className="note bad" role="alert">{problem}</p>
          <button type="button" className="wide" style={{ marginTop: 12 }} onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
        </>
      ) : (
        <p className="note" style={{ textAlign: "center" }}>
          Show this at the counter. It works once, and also with no signal.
        </p>
      )}
    </Sheet>
  );
}
