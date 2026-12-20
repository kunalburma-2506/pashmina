"use client";
import { useCallback, useEffect, useState } from "react";
import NotLinked from "@/components/NotLinked";
import Shell, { Toast } from "@/components/Shell";
import { useStudent } from "@/components/useStudent";
import { rupees, threadSteps, type TxStatus } from "@/lib/rules/wallet";

interface Tx {
  id: string;
  amount_paise: number;
  kind: "topup" | "meal" | "refund";
  status: TxStatus;
  created_at: string;
}

interface RazorpayOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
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

// Wallet + Ledger Thread: every rupee shows plainly where it is.
export default function WalletPage() {
  const { supabase, session, studentId, ready } = useStudent();
  const [balance, setBalance] = useState<number | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const say = useCallback((t: string) => {
    setToast(t);
    setTimeout(() => setToast(null), 4000);
  }, []);

  const refresh = useCallback(async () => {
    if (!supabase) return;
    const [{ data: w }, { data: t }] = await Promise.all([
      supabase.from("wallets").select("balance_paise").maybeSingle(),
      supabase.from("wallet_transactions").select("id, amount_paise, kind, status, created_at").order("created_at", { ascending: false }).limit(30),
    ]);
    setBalance(w ? Number(w.balance_paise) : 0);
    setTxs((t ?? []) as Tx[]);
  }, [supabase]);

  const recheck = useCallback(
    async (checkoutReturn?: Record<string, string>) => {
      if (!session) return;
      await fetch("/api/wallet/recheck", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify(checkoutReturn ?? {}),
      }).catch(() => {});
      await refresh();
    },
    [session, refresh],
  );

  useEffect(() => {
    if (studentId) recheck();
  }, [studentId, recheck]);

  // While anything is pending, quietly re-check every 30 seconds.
  const hasPending = txs.some((t) => t.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const id = setInterval(() => recheck(), 30_000);
    return () => clearInterval(id);
  }, [hasPending, recheck]);

  async function topUp(amountPaise: number) {
    if (!session) return;
    setBusy(true);
    try {
      const res = await fetch("/api/wallet/topup", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amountPaise }),
      });
      const body = await res.json();
      if (!res.ok) {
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
        amount: body.amountPaise,
        currency: "INR",
        name: "Pashmina",
        description: "Mess wallet top-up",
        theme: { color: "#A23B2A" },
        handler: async (r) => {
          say("Payment done. Updating your wallet…");
          await recheck(r);
        },
        modal: { ondismiss: () => refresh() },
      }).open();
    } catch {
      say("No connection. No money was taken.");
    } finally {
      setBusy(false);
    }
  }

  if (ready && !studentId) {
    return (
      <Shell title="Wallet">
        <NotLinked />
      </Shell>
    );
  }

  return (
    <Shell title="Wallet" subtitle="the Ledger Thread">
      <div className="card">
        <div className="note">Balance</div>
        <div className="balance">{balance === null ? "…" : rupees(balance)}</div>
        <div className="row">
          {[20000, 50000, 100000].map((p) => (
            <button key={p} className="saffron" disabled={busy} onClick={() => topUp(p)}>
              Add {rupees(p)}
            </button>
          ))}
        </div>
        <p className="note">Payments open in Razorpay&apos;s own secure page (test mode). Pashmina never sees your card or bank details.</p>
      </div>

      <h2>Ledger Thread</h2>
      {txs.length === 0 && <p className="note">Nothing yet. Your top-ups and meal charges will appear here.</p>}
      <div className="card">
        <ul className="thread">
          {txs.map((t) => (
            <li key={t.id} className={t.status}>
              <b>
                {t.kind === "topup" ? "Top-up" : t.kind === "meal" ? "Meal" : "Refund"} {t.kind === "meal" ? "−" : "+"}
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
      <Toast text={toast} />
    </Shell>
  );
}
