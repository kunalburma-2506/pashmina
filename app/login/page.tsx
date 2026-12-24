"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isAuthRetryableFetchError } from "@supabase/auth-js";
import DayWeave from "@/components/DayWeave";
import Icon from "@/components/Icon";
import type { MealWithStatus } from "@/components/meals";
import { clearPersonalData, loadIdentity, whoAmI } from "@/components/session";
import { useNow } from "@/components/useNow";
import { browserSupabase } from "@/lib/supabase/browser";
import { skyNow } from "@/lib/serving";

type Side = "student" | "admin";
const PAGES: Record<Side, string[]> = {
  student: ["/", "/meals", "/loom", "/pass", "/history", "/wallet", "/me"],
  admin: ["/manager", "/counter", "/menu", "/people", "/account", "/changes"],
};
/** Where to go after login: ?next=/counter etc. Only pages of this site, on the side chosen. */
function nextPage(side: Side): string {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && PAGES[side].includes(next) ? next : PAGES[side][0];
}

const OFFLINE = "No connection. Please check the internet and try again.";
const THREADS = ["breakfast", "lunch", "snacks", "dinner"].map((type) => ({ id: type, type, status: "booked" })) as MealWithStatus[];

// The first page. Choose Student or Admin, type your number, then a code. The code comes
// by SMS (Supabase) or from the mess office (Pashmina makes it: /api/login/code).
export default function LoginPage() {
  const router = useRouter();
  const now = useNow(60_000);
  const [side, setSide] = useState<Side | null>(null);
  const [step, setStep] = useState<"phone" | "code" | "check" | "other-side">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [texted, setTexted] = useState(false); // did an SMS go out?
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const field = useRef<HTMLInputElement>(null);

  const digits = phone.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  const pretty = `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;

  // Sent here from an admin page (?next=/counter): no need to ask which side.
  useEffect(() => {
    const next = new URLSearchParams(window.location.search).get("next") ?? "";
    if (PAGES.admin.includes(next)) setSide("admin");
  }, []);
  useEffect(() => field.current?.focus(), [side, step]);
  // While they type the code, fetch the page they'll see next, so it opens straight after.
  useEffect(() => {
    if (side && step === "code") router.prefetch(nextPage(side));
  }, [router, side, step]);

  function phoneOk(): boolean {
    if (/^[6-9]\d{9}$/.test(digits)) return true;
    setMessage({ text: "Please type your 10-digit mobile number.", bad: true });
    return false;
  }

  function haveCode() {
    if (!phoneOk()) return;
    setTexted(false);
    setCode("");
    setStep("code");
    setMessage(null);
  }

  async function sendCode() {
    if (!phoneOk()) return;
    setBusy(true);
    setMessage(null);
    try {
      const { error } = await browserSupabase().auth.signInWithOtp({ phone: `+91${digits}` });
      if (error && isAuthRetryableFetchError(error)) return setMessage({ text: OFFLINE, bad: true });
      if (error?.code === "over_sms_send_rate_limit" || error?.code === "over_request_rate_limit") {
        return setMessage({ text: "Too many tries. Please wait a minute, then ask for a new code.", bad: true });
      }
      setCode("");
      setTexted(!error);
      setStep("code");
      setMessage(
        error
          ? { text: "We can't text this number. Type the login code you got from the mess office, or ask them for one." }
          : { text: "We've texted you a fresh code. It works for a few minutes only." },
      );
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : OFFLINE, bad: true });
    } finally {
      setBusy(false);
    }
  }

  /** After a good code: open the side they chose, if they belong there. */
  async function enter(chosen: Side) {
    const supabase = browserSupabase();
    const { data: s } = await supabase.auth.getSession();
    const userId = s.session?.user.id;
    const previous = loadIdentity();
    if (userId && previous && previous.userId !== userId) clearPersonalData(); // a different person used this phone
    const who = userId ? await whoAmI(supabase, userId, true) : null;
    if (!who) {
      setStep("check");
      setMessage({ text: "You're logged in, but we couldn't reach the hostel list. Please try again.", bad: true });
      return;
    }
    const allowed = { student: !!who.studentId, admin: who.manager };
    if (allowed[chosen]) {
      router.replace(nextPage(chosen));
    } else if (allowed.student || allowed.admin) {
      setStep("other-side");
      setMessage(null);
    } else {
      await supabase.auth.signOut().catch(() => {});
      clearPersonalData();
      setStep("phone");
      setMessage({ text: "This number isn't on the hostel list yet. Please ask the mess office to add it.", bad: true });
    }
  }

  /** null = logged in, otherwise what to tell the person */
  async function officeCode(): Promise<string | null> {
    const res = await fetch("/api/login/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: digits, code }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as { ticket?: string; message?: string };
    if (!res.ok || !body.ticket) return body.message ?? "That code didn't work.";
    const { error } = await browserSupabase().auth.verifyOtp({ token_hash: body.ticket, type: "magiclink" });
    return error ? "The code is right, but logging in failed. Please try again in a moment." : null;
  }
  async function smsCode(): Promise<string | null> {
    const { error } = await browserSupabase().auth.verifyOtp({ phone: `+91${digits}`, token: code, type: "sms" });
    if (error && isAuthRetryableFetchError(error)) return OFFLINE;
    return error ? "That code didn't work. It may be wrong or old. Ask for a new one." : null;
  }

  async function verify() {
    setBusy(true);
    setMessage(null);
    try {
      // The two kinds look different: 6 digits by SMS, 8 letters and digits from the office.
      const problem = await (code.length === 6 ? smsCode() : officeCode());
      if (problem) return setMessage({ text: problem, bad: true });
      await enter(side!);
    } catch {
      setMessage({ text: OFFLINE, bad: true });
    } finally {
      setBusy(false);
    }
  }

  async function checkAgain(chosen: Side) {
    setBusy(true);
    try {
      await enter(chosen);
    } catch {
      setMessage({ text: OFFLINE, bad: true });
    } finally {
      setBusy(false);
    }
  }

  const codeOk = /^\d{6}$/.test(code) || code.length === 8;
  const back = () => {
    setMessage(null);
    if (step === "phone") setSide(null);
    else setStep("phone");
  };
  const other: Side = side === "admin" ? "student" : "admin";

  return (
    <main className="door">
      <header className="sky" data-sky={now ? skyNow(now).sky : "night"}>
        <div className="sky-in">
          <img className="logo" src="/logo.svg" width={76} height={76} alt="" />
          <h1>Pashmina</h1>
          <p>Your hostel mess. Skip what you won&apos;t eat, pay for what you do.</p>
        </div>
        <DayWeave meals={THREADS} />
      </header>
      <div className="shell bare" style={{ width: "100%" }}>
        {!side ? (
          <div className="who">
            <button type="button" onClick={() => setSide("student")}>
              <span className="badge" data-meal="breakfast"><Icon name="meals" /></span>
              <span className="grow">
                <b>Student</b>
                <span className="sub">Book or skip meals, show your pass</span>
              </span>
              <Icon name="right" />
            </button>
            <button type="button" onClick={() => setSide("admin")}>
              <span className="badge" data-meal="dinner"><Icon name="scan" /></span>
              <span className="grow">
                <b>Admin</b>
                <span className="sub">Scan passes, set the menu, manage people</span>
              </span>
              <Icon name="right" />
            </button>
          </div>
        ) : (
          <>
            <div className="bar" style={{ borderBottom: 0, marginBottom: 0 }}>
              <button type="button" className="icon-button" onClick={back} aria-label="Back" disabled={busy}>
                <Icon name="back" />
              </button>
              <h1>{side === "admin" ? "Admin login" : "Student login"}</h1>
            </div>
            {step === "phone" && (
              <form onSubmit={(e) => { e.preventDefault(); haveCode(); }}>
                <label htmlFor="phone">Mobile number</label>
                <input ref={field} id="phone" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} />
                <button type="submit" className="wide" disabled={busy} style={{ marginTop: 16 }}>
                  <Icon name="key" size={20} />
                  I have a login code
                </button>
                <button type="button" className="soft wide" disabled={busy} style={{ marginTop: 10 }} onClick={sendCode}>
                  {busy ? "Sending…" : "Text me a code"}
                </button>
                <p className="note" style={{ marginTop: 14 }}>The mess office gives everyone a login code of their own.</p>
              </form>
            )}
            {step === "code" && (
              <form onSubmit={(e) => { e.preventDefault(); if (codeOk) verify(); }}>
                <label htmlFor="code">Login code for {pretty}</label>
                <input ref={field} id="code" className="code-input" inputMode={texted ? "numeric" : "text"} autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="one-time-code" maxLength={12} placeholder={texted ? "123456" : "K7QM-4XPD"} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))} />
                <button type="submit" className="wide" disabled={busy || !codeOk} style={{ marginTop: 16 }}>
                  {busy ? "Checking…" : "Log in"}
                </button>
                {texted && (
                  <button type="button" className="soft wide" style={{ marginTop: 10 }} onClick={sendCode} disabled={busy}>
                    Text me a new code
                  </button>
                )}
              </form>
            )}
            {step === "check" && (
              <button type="button" className="wide" onClick={() => checkAgain(side)} disabled={busy}>
                {busy ? "Checking…" : "Try again"}
              </button>
            )}
            {step === "other-side" && (
              <>
                <p>{side === "admin" ? "This number is a student's, not an admin's." : "This number is an admin's, not a student's."}</p>
                <button type="button" className="wide" style={{ marginTop: 16 }} onClick={() => { setSide(other); checkAgain(other); }} disabled={busy}>
                  Go to the {other} side
                </button>
              </>
            )}
          </>
        )}
        {!side && (
          <p className="note" style={{ marginTop: 22, textAlign: "center" }}>
            <Link href="/privacy">What Pashmina keeps about you</Link>
          </p>
        )}
        {message && (
          <p className={`note ${message.bad ? "bad" : ""}`} role="status" style={{ marginTop: 16 }}>
            {message.text}
          </p>
        )}
      </div>
    </main>
  );
}
