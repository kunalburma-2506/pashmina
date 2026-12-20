"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const tabs = [
  { href: "/", label: "Today", icon: "🍽️" },
  { href: "/loom", label: "Loom", icon: "🧶" },
  { href: "/pass", label: "Pass", icon: "🎟️" },
  { href: "/wallet", label: "Wallet", icon: "🪙" },
];

/** Page frame: brand line on top, tabs at the bottom. */
export default function Shell({
  title,
  subtitle,
  children,
  hideNav = false,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  hideNav?: boolean;
}) {
  const path = usePathname();
  return (
    <>
      <main className="shell">
        <header className="brand">
          <h1>{title}</h1>
          {subtitle && <small>{subtitle}</small>}
        </header>
        {children}
      </main>
      {!hideNav && (
        <nav className="nav" aria-label="Main">
          {tabs.map((t) => (
            <Link key={t.href} href={t.href} className={path === t.href ? "active" : ""}>
              <span aria-hidden>{t.icon}</span>
              {t.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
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
