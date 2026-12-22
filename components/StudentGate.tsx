"use client";
import NotLinked from "./NotLinked";
import Shell, { StatusNote } from "./Shell";
import Link from "next/link";
import type { StudentState } from "./useStudent";

/** What to show INSTEAD of a student page: a problem, "you're not on the list", or "paused". null = carry on. */
export function studentGate(student: StudentState, title: string, { meals = false } = {}): React.ReactNode | null {
  const { ready, studentId, paused, problem, offline, retry, supabase } = student;
  // Pages about coming meals: a paused student has none, and the kitchen doesn't cook for them.
  if (meals && paused) {
    return (
      <Shell title={title}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Your account is paused</h2>
          <p>You have no meals and aren&apos;t charged for any. Please talk to the mess office to start again.</p>
          <div className="row even" style={{ marginTop: 16 }}>
            <Link className="button soft" href="/history">Booking history</Link>
            <button type="button" className="line" onClick={retry}>Check again</button>
          </div>
        </div>
      </Shell>
    );
  }
  if (!ready || studentId) return null;
  return (
    <Shell title={title}>
      {problem ? <StatusNote offline={offline} problem={problem} retry={retry} supabase={supabase} /> : <NotLinked supabase={supabase} />}
    </Shell>
  );
}
