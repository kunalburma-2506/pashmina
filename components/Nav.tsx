"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import Icon, { type IconName } from "./Icon";

interface Tab {
  href: string;
  label: string;
  icon: IconName;
  /** pages reached from this tab, so it stays lit there */
  also?: string[];
}
const STUDENT: Tab[] = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/meals", label: "Meals", icon: "meals", also: ["/loom", "/pass", "/history"] },
  { href: "/wallet", label: "Wallet", icon: "wallet" },
  { href: "/me", label: "Profile", icon: "person" },
];
const ADMIN: Tab[] = [
  { href: "/manager", label: "Home", icon: "home" },
  { href: "/counter", label: "Scan", icon: "scan" },
  { href: "/menu", label: "Menu", icon: "meals" },
  { href: "/people", label: "People", icon: "people" },
  { href: "/account", label: "Profile", icon: "person", also: ["/changes"] },
];
const lit = (t: Tab, path: string) => t.href === path || !!t.also?.includes(path);

/** Bottom tabs. Lives in the layout, so the marker can slide from tab to tab. */
export default function Nav() {
  const path = usePathname();
  if (path === "/counter") return null; // the scanner uses the whole screen
  const tabs = [STUDENT, ADMIN].find((set) => set.some((t) => lit(t, path)));
  if (!tabs) return null; // login
  const at = tabs.findIndex((t) => lit(t, path));
  return (
    <nav className="nav" aria-label="Main">
      <ul>
        {tabs.map((t, i) => (
          <li key={t.href}>
            <Link href={t.href} aria-current={i === at ? "page" : undefined}>
              <Icon name={t.icon} />
              {t.label}
            </Link>
          </li>
        ))}
        <li className="nav-mark" style={{ left: `${((at + 0.5) / tabs.length) * 100}%` }} aria-hidden />
      </ul>
    </nav>
  );
}
