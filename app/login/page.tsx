"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Shell from "@/components/Shell";
import { browserSupabase } from "@/lib/supabase/browser";

// Phone OTP login. Supabase sends a NEW code every time "Send code" is pressed,
// and each code expires after a few minutes (set in Supabase > Auth > Providers > Phone).
export default function LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"phone" | "code">("phone");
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
        setMessage(`Couldn't send the code: ${error.message}`);
        return;
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Couldn't reach the login service.");
      return;
    } finally {
      setBusy(false);
    }
    setStep("code");
    setMessage("We've sent a fresh 6-digit code. It works for a few minutes only.");
  }

  async function verify() {
    setBusy(true);
    setMessage(null);
    const supabase = browserSupabase();
    const { error } = await supabase.auth.verifyOtp({ phone: fullPhone, token: code.trim(), type: "sms" });
    if (error) {
      setBusy(false);
      setMessage("That code didn't work. It may have expired: ask for a new one.");
      return;
    }
    const { data: hostels } = await supabase.from("hostels").select("id, mess_manager_id");
    const { data: studentId } = await supabase.rpc("claim_student");
    setBusy(false);
    if (studentId) {
      router.replace("/");
    } else if (hostels && hostels.length > 0) {
      router.replace("/manager"); // a mess manager, not a student
    } else {
      await supabase.auth.signOut();
      setMessage("Your number isn't on the hostel list yet. Please ask the mess office to add it.");
    }
  }

  return (
    <Shell title="Pashmina" subtitle="hostel mess, calmly" hideNav>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Log in</h2>
        {step === "phone" ? (
          <>
            <label htmlFor="phone">Mobile number</label>
            <input
              id="phone"
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder="98765 43210"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <p className="note">We'll text you a one-time code. A new code every time you log in.</p>
            <button onClick={sendCode} disabled={busy}>
              {busy ? "Sending…" : "Send code"}
            </button>
          </>
        ) : (
          <>
            <label htmlFor="code">6-digit code sent to +91 {digits}</label>
            <input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <div className="row" style={{ marginTop: 12 }}>
              <button onClick={verify} disabled={busy || code.length !== 6}>
                {busy ? "Checking…" : "Log in"}
              </button>
              <button className="soft" onClick={sendCode} disabled={busy}>
                Send a new code
              </button>
            </div>
          </>
        )}
        {message && <p className="note">{message}</p>}
      </div>
    </Shell>
  );
}
