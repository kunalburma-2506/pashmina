"use client";
import NotLinked from "./NotLinked";
import Shell, { StatusNote } from "./Shell";
import type { StudentState } from "./useStudent";

/** What to show INSTEAD of a student page: a problem, or "you're not on the list". null = carry on. */
export function studentGate(student: StudentState, title: string): React.ReactNode | null {
  const { ready, studentId, problem, offline, retry, supabase } = student;
  if (!ready || studentId) return null;
  return (
    <Shell title={title}>
      {problem ? <StatusNote offline={offline} problem={problem} retry={retry} supabase={supabase} /> : <NotLinked supabase={supabase} />}
    </Shell>
  );
}
