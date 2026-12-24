"use client";
import { useEffect, useRef, useState } from "react";
import { rupees } from "@/lib/rules/wallet";
import type { SupabaseClient } from "@/lib/supabase/browser";
import { refused, saveProblem } from "./session";

const WHY: Record<string, string> = {
  payment_waiting: "A payment of theirs is still waiting for the bank. Try again when it has arrived or failed.",
  thats_you: "The head admin can't be removed.",
};

/** Delete a person's details for good. Asks first, and says what goes with them. */
export default function RemovePerson({ kind, id, name, supabase, disabled, onSending, onRemoved }: { kind: "student" | "admin"; id: string; name: string; supabase: SupabaseClient; disabled: boolean; onSending: (sending: boolean) => void; onRemoved: (stays: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const [balance, setBalance] = useState<number | null>(null); // only a student has one
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [asking]);

  async function ask() {
    setAsking(true);
    setProblem(null);
    setBalance(null);
    if (kind === "admin") return;
    setBusy(true);
    const { data, error } = await supabase.rpc("student_wallet", { p_student: id, p_limit: 1 });
    setBusy(false);
    if (!error && data.reason === "not_found") return onRemoved(false); // an earlier try had worked
    if (error || !data.ok) return setProblem("Couldn't check their wallet. Try again in a moment.");
    setBalance(Number(data.balance_paise));
  }

  async function remove() {
    setBusy(true);
    onSending(true); // the panel can't be closed until the answer is here
    setProblem(null);
    const { data, error } = await supabase.rpc("remove_person", { p_kind: kind, p_id: id, p_balance: balance });
    setBusy(false);
    onSending(false);
    if (error) return setProblem(await saveProblem(supabase, refused(error.code) ? "That didn't work, and nothing was removed." : "No clear answer, so they may already be removed. Tap again to be sure."));
    if (data.ok || data.reason === "not_found") return onRemoved(!!data.stays); // not_found: an earlier try had worked
    if (data.reason === "balance_changed") {
      setBalance(Number(data.balance_paise));
      return setProblem("Their balance has just changed. Look at it again.");
    }
    setProblem(WHY[data.reason] ?? "That didn't work.");
  }

  if (!asking) {
    return <button type="button" className="danger wide" style={{ marginTop: 10 }} disabled={disabled} onClick={ask}>Remove for good</button>;
  }
  const ready = kind === "admin" || balance !== null;
  return (
    <section className="card" style={{ background: "var(--ink)" }}>
      <h2 ref={heading} tabIndex={-1} style={{ marginTop: 0 }}>Remove {name} for good?</h2>
      <p>
        {kind === "student" ? "This deletes their details, meals, wallet and login. Their refunds also leave your list of money changes." : "This deletes their details and login. Refunds they made stay on the list with their name."} It can&apos;t be undone.
      </p>
      <p className="note" style={{ marginTop: 10 }}>
        {kind === "student" ? "If they are also an admin, they keep that and can still log in: remove them under Admins too." : "If they also eat here, they keep their student place and can still log in."}
      </p>
      {balance !== null && balance > 0 && <p className="note bad" style={{ marginTop: 10 }}>There is still {rupees(balance)} in their wallet, and it is deleted too. If it is real money, pay it back first.</p>}
      {balance !== null && balance < 0 && <p className="note bad" style={{ marginTop: 10 }}>They still owe {rupees(-balance)}.</p>}
      <p className="note" style={{ marginTop: 10 }}>Only want to stop {kind === "student" ? "their meals and charges" : "their access"}? Pause them instead.</p>
      {problem && <p className="note bad" role="alert" style={{ marginTop: 10 }}>{problem}</p>}
      <div className="row even" style={{ marginTop: 14 }}>
        <button type="button" className="soft" disabled={busy} onClick={() => setAsking(false)}>Keep</button>
        {ready ? <button type="button" className="danger" disabled={busy} onClick={remove}>{busy ? "Removing…" : "Remove"}</button> : <button type="button" className="danger" disabled={busy} onClick={ask}>{busy ? "Checking…" : "Try again"}</button>}
      </div>
    </section>
  );
}
