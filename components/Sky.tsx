"use client";
import Link from "next/link";
import { skyNow } from "@/lib/serving";
import { initials } from "./useProfile";
import { useNow } from "./useNow";

/** The top of a home screen: greeting and date on a sky that follows the time of day. */
export default function Sky({ hostel, name, fullName, profileHref, children }: { hostel?: string; name: string; fullName?: string; profileHref: string; children?: React.ReactNode }) {
  const now = useNow(60_000);
  const { sky, greeting } = now ? skyNow(now) : { sky: "night", greeting: "Welcome" };
  return (
    <header className="sky" data-sky={sky}>
      <div className="sky-in">
        <div className="sky-top">
          <span>{hostel ?? "Pashmina"}</span>
          <Link className="avatar" href={profileHref} aria-label="My profile">
            {fullName ? initials(fullName) : ""}
          </Link>
        </div>
        <h1>
          {greeting}
          {name && `, ${name}`}
        </h1>
        <p>{now ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" }).format(now) : "\u00a0"}</p>
      </div>
      {children}
    </header>
  );
}
