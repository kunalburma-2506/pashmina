"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logout } from "./session";

const tabs = [
  { href: "/", label: "Today", icon: "🍽️" },
  { href: "/loom", label: "Loom", icon: "🧶" },
  { href: "/pass", label: "Pass", icon: "🎟️" },
  { href: "/wallet", label: "Wallet", icon: "🪙" },
];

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

/** Page frame: brand line on top (with Log out when logged in), tabs at the bottom. */
export default function Shell({
  title,
  subtitle,
  children,
  hideNav = false,
  supabase,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  hideNav?: boolean;
  /** pass the client when someone is logged in, to show "Log out" */
  supabase?: SupabaseClient | null;
}) {
  const path = usePathname();
  return (
    <>
      <main className="shell">
        <header className="brand">
          <h1>{title}</h1>
          <div className="brand-side">
            {subtitle && <small>{subtitle}</small>}
            {supabase && <LogoutButton supabase={supabase} className="link-button" />}
          </div>
        </header>
        {children}
      </main>
      {!hideNav && (
        <nav className="nav" aria-label="Main">
          {tabs.map((t) => (
            <Link key={t.href} href={t.href} className={path === t.href ? "active" : ""} aria-current={path === t.href ? "page" : undefined}>
              <span aria-hidden>{t.icon}</span>
              {t.label}
            </Link>
          ))}
        </nav>
      )}
    </>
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
