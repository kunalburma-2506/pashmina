"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Shell, { StatusNote, Toast, useToast } from "@/components/Shell";
import { studentGate } from "@/components/StudentGate";
import { apiFetch, loadIdentity, NeedsLogin } from "@/components/session";
import { dayInText, dayName, istDate, istTime, useStudent } from "@/components/useStudent";
import { rupees, threadSteps, type TxStatus } from "@/lib/rules/wallet";

interface Tx {
  id: string;
  amount_paise: number;
  kind: "topup" | "meal" | "refund" | "starting";
  status: TxStatus;
  created_at: string;
  /** the meal a charge is for (missing in copies saved by older versions) */
  meals?: { type: string; date: string } | null;
}

interface WalletView {
  balance: number;
  txs: Tx[];
  savedAt: string;
}

interface RazorpayOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  timeout: number;
  theme: { color: string };
  handler: (r: Record<string, string>) => void;
  modal: { ondismiss: () => void };
}
declare global {
  interface Window {
    Razorpay?: new (o: RazorpayOptions) => { open: () => void };
  }
}

function loadCheckout(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

const viewKey = (studentId: string) => `pashmina-wallet:${studentId}`;

function savedView(studentId: string): WalletView | null {
  try {
    return JSON.parse(localStorage.getItem(viewKey(studentId)) ?? "null") as WalletView | null;
  } catch {
    return null;
  }
}

/** "9:10 pm", or "Sun, 20 Dec 9:10 pm" when it wasn't today. */
function asOf(iso: string): string {
  const day = istDate(0, new Date(iso));
  return day === istDate() ? istTime(iso) : `${dayName(day)} ${istTime(iso)}`;
}

/** "Dinner, Tue, 22 Dec" */
const mealName = (m: { type: string; date: string }) => `${m.type.charAt(0).toUpperCase()}${m.type.slice(1)}, ${dayInText(m.date)}`;

// Wallet + Ledger Thread: every rupee shows plainly where it is.
export default function WalletPage() {
  const student = useStudent();
  const { supabase, studentId, offline, retry, checked } = student;
  const [shown, setShown] = useState<{ studentId: string; view: WalletView | null } | null>(null);
  // Never someone else's numbers, if another person used this phone before.
  const view = shown && (!studentId || shown.studentId === studentId) ? shown.view : null;
  // checking = first look; live = numbers from the server; stale = can't reach it
  const [status, setStatus] = useState<"checking" | "live" | "stale">("checking");
  const stale = status === "stale";
  const latest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [toast, say] = useToast();
  const [needsLogin, setNeedsLogin] = useState(false);

  // Straight away: the last balance this phone knows, marked with its time.
  useEffect(() => {
    const id = loadIdentity()?.studentId;
    if (id) setShown((v) => v ?? { studentId: id, view: savedView(id) });
  }, []);

  const refresh = useCallback(async () => {
    if (!supabase || !studentId) return;
    const mine = ++latest.current;
    const keepLastKnown = () => {
      // Never show ₹0 just because the network failed: keep the last known numbers.
      setStatus("stale");
      setShown((v) => (v?.studentId === studentId && v.view ? v : { studentId, view: savedView(studentId) }));
    };
    // useStudent already knows the server can't be reached: don't wait ~25 s to find out again.
    if (offline) return keepLastKnown();
    const [w, t] = await Promise.all([
      supabase.from("wallets").select("balance_paise").maybeSingle(),
      supabase
        .from("wallet_transactions")
        .select("id, amount_paise, kind, status, created_at, meals(type, date)")
        .order("created_at", { ascending: false })
        .limit(30),
    ]);
    if (mine !== latest.current) return; // a newer refresh is on its way
    if (w.error || t.error) return keepLastKnown();
    const next: WalletView = {
      balance: w.data ? Number(w.data.balance_paise) : 0,
      txs: (t.data ?? []) as unknown as Tx[],
      savedAt: new Date().toISOString(),
    };
    setShown({ studentId, view: next });
    setStatus("live");
    try {
      localStorage.setItem(viewKey(studentId), JSON.stringify(next));
    } catch {
      // ignore
    }
  }, [supabase, studentId, offline]);

  const recheck = useCallback(
    async (checkoutReturn?: Record<string, string>): Promise<boolean> => {
      if (!supabase) return false;
      let justPaid = false;
      try {
        const res = await apiFetch(supabase, "/api/wallet/recheck", {
          method: "POST",
          body: JSON.stringify(checkoutReturn ?? {}),
        });
        const body = (await res.json().catch(() => ({}))) as { justPaid?: boolean };
        justPaid = !!body.justPaid;
        setNeedsLogin(false);
      } catch (e) {
        if (e instanceof NeedsLogin) setNeedsLogin(true);
      }
      await refresh();
      return justPaid;
    },
    [supabase, refresh],
  );

  useEffect(() => {
    refresh(); // show the balance now; re-checking payments can take a while
    if (studentId && !offline) recheck();
  }, [studentId, offline, recheck, refresh, checked]);

  // Couldn't reach the server: try again by itself (connection back, app reopened, every 30 s).
  useEffect(() => {
    if (!stale || offline) return; // while offline, useStudent does the re-checking
    const again = retry; // checks the login too (it may have ended), then reloads
    const onVisible = () => document.visibilityState === "visible" && again();
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", onVisible);
    const id = setInterval(again, 30_000);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(id);
    };
  }, [stale, offline, retry]);

  // While anything is pending, quietly re-check every 30 seconds.
  const hasPending = !!view?.txs.some((t) => t.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const id = setInterval(() => recheck(), 30_000);
    return () => clearInterval(id);
  }, [hasPending, recheck]);

  async function topUp(amountPaise: number) {
    if (!supabase) return;
    setBusy(true);
    try {
      const res = await apiFetch(supabase, "/api/wallet/topup", {
        method: "POST",
        body: JSON.stringify({ amountPaise }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; keyId?: string; orderId?: string; amountPaise?: number };
      if (!res.ok || !body.orderId || !body.keyId) {
        say(body.message ?? "Couldn't start the top-up. No money was taken.");
        return;
      }
      await refresh(); // shows the new "Started" thread straight away
      if (!(await loadCheckout()) || !window.Razorpay) {
        say("Couldn't open the payment page. No money was taken.");
        return;
      }
      new window.Razorpay({
        key: body.keyId,
        order_id: body.orderId,
        amount: body.amountPaise ?? amountPaise,
        currency: "INR",
        name: "Pashmina",
        description: "Mess wallet top-up",
        timeout: 15 * 60, // the payment page closes itself after 15 minutes
        theme: { color: "#4C5FE8" },
        handler: async (r) => {
          say("Payment received. Checking with the bank…");
          const paid = await recheck(r);
          say(paid ? "Added to your wallet." : "Payment received. Your wallet will update in a moment.");
        },
        modal: { ondismiss: () => refresh() },
      }).open();
    } catch (e) {
      if (e instanceof NeedsLogin) setNeedsLogin(true);
      else say("No connection. No money was taken.");
    } finally {
      setBusy(false);
    }
  }

  const gate = studentGate(student, "Wallet");
  if (gate) return gate;

  return (
    <Shell title="Wallet">
      <StatusNote offline={offline} problem={null} />
      {needsLogin && (
        <p className="note bad">
          Your login has expired. <a href="/login">Log in again</a> to top up or refresh payments.
        </p>
      )}
      {stale && (
        <p className="note bad">
          {view ? `Can't reach the server. Showing your balance as of ${asOf(view.savedAt)}.` : "Can't reach the server right now."}{" "}
          <button type="button" className="link-button" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      <div className="card">
        <div className="note">Balance{status === "checking" && view ? ` as of ${asOf(view.savedAt)}, checking…` : ""}</div>
        <div className="balance">{view ? rupees(view.balance) : stale ? "–" : "…"}</div>
        <div className="row even">
          {[20000, 50000, 100000].map((p) => (
            <button key={p} type="button" className="soft" disabled={busy || offline || status !== "live"} onClick={() => topUp(p)}>
              Add {rupees(p)}
            </button>
          ))}
        </div>
        <p className="note" style={{ marginTop: 14 }}>
          Payments open in Razorpay&apos;s own secure page (test mode). Pashmina never sees your card or bank details.
        </p>
      </div>

      <h2>Where your money went</h2>
      {view && view.txs.length === 0 && <p className="note">Nothing yet. Your top-ups and meal charges will appear here.</p>}
      {view && view.txs.length > 0 && (
        <div className="card">
          <ul className="thread">
            {view.txs.map((t) => (
              <li key={t.id} className={t.status}>
                <b>
                  {t.kind === "topup" ? "Top-up" : t.kind === "refund" ? "Refund" : t.kind === "starting" ? "Starting test money" : t.meals ? mealName(t.meals) : "Meal"} {t.kind === "meal" ? "−" : "+"}
                  {rupees(t.amount_paise)}
                </b>
                <div className="note">{new Date(t.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</div>
                {t.kind === "topup" && (
                  <div className="steps">
                    {threadSteps(t.status).map((s) => (
                      <span key={s.label} className={`step ${s.done ? "done" : ""} ${s.bad ? "badstep" : ""}`}>
                        {s.label}
                      </span>
                    ))}
                  </div>
                )}
                {t.status === "pending" && (
                  <div className="note">We&apos;re checking with the bank automatically. You don&apos;t need to pay again.</div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Toast text={toast} />
    </Shell>
  );
}
