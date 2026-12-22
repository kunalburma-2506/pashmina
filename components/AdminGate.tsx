"use client";
import Link from "next/link";
import Shell, { LogoutButton } from "./Shell";
import type { AdminState } from "./useAdmin";

/** What to show INSTEAD of an admin page. null = carry on. */
export function adminGate({ status, problem, supabase, alsoStudent, retry }: AdminState, title: string): React.ReactNode | null {
  if (problem) return <Shell title={title}><p className="note">{problem}</p></Shell>;
  if (status !== "not-admin") return null;
  return (
    <Shell title={title}>
      <div className="card">
        <p>This login isn&apos;t an admin of the mess. If it should be, ask the head admin to add or switch on your number under People.</p>
        <div className="row even" style={{ marginTop: 16 }}>
          {alsoStudent && <Link className="button" href="/">Go to the student side</Link>}
          <button type="button" className="soft" onClick={retry}>Check again</button>
          <LogoutButton supabase={supabase} className="danger" />
        </div>
      </div>
    </Shell>
  );
}

export function OfflineNote({ status, retry }: AdminState) {
  if (status !== "offline") return null;
  return (
    <p className="note bad" style={{ margin: "14px 0" }}>
      Can&apos;t reach the server. It tries again by itself.{" "}
      <button type="button" className="link-button" onClick={retry}>Try now</button>
    </p>
  );
}
