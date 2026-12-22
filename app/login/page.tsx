"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import Shell from "@/components/Shell";
import { clearPersonalData, loadIdentity, saveIdentity } from "@/components/session";
import { browserSupabase } from "@/lib/supabase/browser";

/** Where to go after login: ?next=/counter etc. Only pages of this site. */
const NEXT_PAGES = ["/", "/loom", "/pass", "/wallet", "/manager", "/counter"];
function nextPage(fallback: string): string {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && NEXT_PAGES.includes(next) ? next : fallback; // never another website
}

/** Why no code was sent, in plain words (never the SMS company's own error text). */
function sendProblem(code: string | undefined): string {
  if (code === "over_sms_send_rate_limit" || code === "over_request_rate_limit") {
    return "Too many tries. Please wait a minute, then ask for a new code.";
  }
  return "We couldn't text a code to this number. Check the number, or ask the mess office for help.";
}

// Phone OTP login. Supabase sends a NEW code every time "Send code" is pressed,
// and each code expires after a few minutes (Supabase > Auth > Providers > Phone).
export default function LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"phone" | "code" | "linked-check">("phone");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const digits = phone.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  const fullPhone = `+91${digits}`;

  async function sendCode() {
    if (digits.length !== 10) {
      setMessage("Please enter your 10-digit mobile number.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { error } = await browserSupabase().auth.signInWithOtp({ phone: fullPhone });
      if (error) {
        setMessage(
          isAuthRetryableFetchError(error)
            ? "No connection. Please check the internet and try again."
            : sendProblem(error.code),
        );
        return;
      }
      setCode("");
      setStep("code");
      setMessage("We've sent a fresh 6-digit code. It works for a few minutes only.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Couldn't reach the login service.");
    } finally {
      setBusy(false);
    }
  }

  /** After a good code: are you a student, the manager, or not on the list? */
  async function whereToGo() {
    const supabase = browserSupabase();
    const { data: s } = await supabase.auth.getSession();
    const userId = s.session?.user.id;
    const previous = loadIdentity();
    if (userId && previous && previous.userId !== userId) clearPersonalData(); // a different person used this phone
    const { data, error } = await supabase.rpc("whoami");
    if (error || !data) {
      setStep("linked-check");
      setMessage("You're logged in, but we couldn't reach the hostel list. Please try again.");
      return;
    }
    const who = data as { student_id: string | null; manager: boolean };
    if (userId) saveIdentity({ userId, studentId: who.student_id, manager: who.manager });
    if (who.student_id) router.replace(nextPage("/"));
    else if (who.manager) router.replace(nextPage("/manager"));
    else {
      await supabase.auth.signOut().catch(() => {});
      setStep("phone");
      setMessage("Your number isn't on the hostel list yet. Please ask the mess office to add it.");
    }
  }

  async function verify() {
    setBusy(true);
    setMessage(null);
    try {
      const { error } = await browserSupabase().auth.verifyOtp({ phone: fullPhone, token: code.trim(), type: "sms" });
      if (error) {
        setMessage(
          isAuthRetryableFetchError(error)
            ? "No answer from the server. Please try again. If the code isn't accepted then, ask for a new one."
            : "That code didn't work. It may be wrong or expired: ask for a new one.",
        );
        return;
      }
      await whereToGo();
    } catch {
      setMessage("No connection. Please check the internet and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function tryAgain() {
    setBusy(true);
    setMessage(null);
    try {
      await whereToGo();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Pashmina" subtitle="hostel mess, calmly" hideNav>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Log in</h2>
        {step === "phone" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendCode();
            }}
          >
            <label htmlFor="phone">Mobile number</label>
            <input
              id="phone"
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder="98765 43210"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <p className="note">We&apos;ll text you a one-time code. A new code every time you log in.</p>
            <button type="submit" disabled={busy}>
              {busy ? "Sending…" : "Send code"}
            </button>
          </form>
        )}
        {step === "code" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (code.length === 6) verify();
            }}
          >
            <label htmlFor="code">6-digit code sent to +91 {digits}</label>
            <input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              autoFocus
            />
            <div className="row" style={{ marginTop: 12 }}>
              <button type="submit" disabled={busy || code.length !== 6}>
                {busy ? "Checking…" : "Log in"}
              </button>
              <button type="button" className="soft" onClick={sendCode} disabled={busy}>
                Send a new code
              </button>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setStep("phone");
                  setCode("");
                  setMessage(null);
                }}
                disabled={busy}
              >
                Change number
              </button>
            </div>
          </form>
        )}
        {step === "linked-check" && (
          <button type="button" onClick={tryAgain} disabled={busy}>
            {busy ? "Checking…" : "Try again"}
          </button>
        )}
        {message && (
          <p className="note" role="status">
            {message}
          </p>
        )}
      </div>
    </Shell>
  );
}
