"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@/lib/supabase/browser";
import Icon from "./Icon";
import { logout } from "./session";

export function LogoutButton({ supabase, className }: { supabase: SupabaseClient | null; className: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        logout(supabase);
      }}
    >
      {busy ? "Logging out…" : "Log out"}
    </button>
  );
}

/** Page frame: a title bar with an optional way back and one button. */
export default function Shell({
  title,
  back,
  action,
  children,
}: {
  title: string;
  /** where the back arrow goes; no arrow on a tab's own page */
  back?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <main className="shell">
      <header className="bar">
        {back && (
          <Link className="icon-button" href={back} aria-label="Back">
            <Icon name="back" />
          </Link>
        )}
        <h1>{title}</h1>
        {action}
      </header>
      {children}
    </main>
  );
}

/** The toast text and a say() that shows a message; a new one replaces the old one. */
export function useToast(): [string | null, (text: string) => void] {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = useCallback((next: string) => {
    clearTimeout(timer.current); // or the old message's timer would hide the new one early
    setText(next);
    timer.current = setTimeout(() => setText(null), Math.max(3500, next.length * 70)); // time to read it
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [text, say];
}

/** Small message that fades after a few seconds. */
export function Toast({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="toast" role="status">
      {text}
    </div>
  );
}

/** One place for "offline" / "can't reach the server" / "not set up" messages. */
export function StatusNote({
  offline,
  problem,
  retry,
  supabase,
}: {
  offline: boolean;
  problem: string | null;
  retry?: () => void;
  supabase?: SupabaseClient | null;
}) {
  if (problem) {
    return (
      <div className="card">
        <p>{problem}</p>
        <div className="row">
          {retry && (
            <button type="button" onClick={retry}>
              Try again
            </button>
          )}
          {supabase && <LogoutButton supabase={supabase} className="soft" />}
        </div>
      </div>
    );
  }
  if (offline) return <p className="note bad">You&apos;re offline. Showing what&apos;s saved on this phone.</p>;
  return null;
}
