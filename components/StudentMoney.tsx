"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@/lib/supabase/browser";
import { correctionPaise, MAX_CORRECTION_PAISE, rupees, type TxStatus } from "@/lib/rules/wallet";
import { lineTime, lineTitle, mealName, takesMoney, type MoneyLine } from "./money";
import { saveProblem } from "./session";

interface Line extends MoneyLine {
  status: TxStatus;
  by: string | null;
  eaten: boolean;
  refunded: boolean;
}
interface View {
  balance_paise: number;
  problem: string | null;
  lines: Line[];
  more: boolean;
}
const WHY: Record<string, string> = {
  bad_reason: "Please write a short reason.",
  bad_amount: `Type an amount up to ${rupees(MAX_CORRECTION_PAISE)}.`,
  already_refunded: "This meal was already refunded.",
  own_wallet: "You can't change your own wallet. Ask the head admin.",
  not_found: "This isn't on your list any more.",
};
const PAGE = 40;
const MOST = 400; // student_wallet gives no more

// The key of a change that got no clear answer, by student. The next try uses it again, so the
// database knows it's the same one, even if the panel was closed in between.
const unanswered = new Map<string, string>();
/** Did the database itself refuse (undoing everything), or did the answer just not arrive? */
const refused = (code: unknown) => typeof code === "string" && /^(PGRST\d+|[0-9A-Z]{5})$/.test(code);

/** An admin's view of one student's wallet: give a meal's price back, or put the balance right. */
export default function StudentMoney({ studentId, name, supabase, onSending }: { studentId: string; name: string; supabase: SupabaseClient; onSending: (sending: boolean) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [doing, setDoing] = useState<Line | "correct" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [old, setOld] = useState(false); // changed since this list was loaded: no new change before it's fresh
  const doneText = useRef<HTMLParagraphElement>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    const { data, error } = await supabase.rpc("student_wallet", { p_student: studentId, p_limit: limit });
    if (mine !== latest.current) return;
    if (error) return setProblem("Couldn't load this wallet.");
    if (!data.ok) return setProblem(WHY[data.reason] ?? "Couldn't load this wallet.");
    setProblem(null);
    setView(data as View);
    setOld(false);
  }, [supabase, studentId, limit]);
  useEffect(() => {
    load();
    return () => void latest.current++;
  }, [load]);

  useEffect(() => doneText.current?.focus(), [done]); // also reads it out

  if (!view) {
    return problem ? (
      <p className="note bad" role="alert" style={{ marginTop: 14 }}>
        {problem} <button type="button" className="link-button" onClick={load}>Try again</button>
      </p>
    ) : (
      <p className="note" style={{ marginTop: 14 }}>Loading…</p>
    );
  }
  if (doing) {
    return (
      <ChangeForm
        key={doing === "correct" ? doing : doing.id}
        line={doing === "correct" ? null : doing}
        studentId={studentId}
        name={name}
        balance={view.balance_paise}
        supabase={supabase}
        onSending={onSending}
        onClose={(message, balance) => {
          setDoing(null);
          setDone(message);
          if (balance !== undefined) setView({ ...view, balance_paise: balance });
          setOld(true);
          load(); // also after "Cancel": an answer that got lost may have been saved
        }}
      />
    );
  }
  const mayChange = !view.problem;
  return (
    <>
      <div className="note" style={{ marginTop: 14 }}>Balance</div>
      <div className="balance" style={{ marginBottom: 12 }}>{rupees(view.balance_paise)}</div>
      {done && <p ref={doneText} tabIndex={-1} className="note good" role="status" style={{ marginBottom: 12 }}>{done}</p>}
      {problem && <p className="note bad" role="alert" style={{ marginBottom: 12 }}>{problem} <button type="button" className="link-button" onClick={load}>Try again</button></p>}
      {mayChange ? (
        <button type="button" className="line wide" disabled={old} onClick={() => { setDone(null); setDoing("correct"); }}>Correct the balance</button>
      ) : (
        <p className="note">{WHY[view.problem!] ?? "You can look, but not change this."}</p>
      )}
      <h2>Charges and payments</h2>
      {view.lines.length === 0 && <p className="note">Nothing yet.</p>}
      {view.lines.length > 0 && (
        <ul className="money">
          {view.lines.map((t) => (
            <li key={t.id}>
              <div className="grow">
                {lineTitle(t)}
                <div className="note">
                  {t.kind === "meal"
                    ? t.refunded ? "Price given back" : t.eaten ? "Eaten" : "No scan so far"
                    : [t.reason, t.by && `by ${t.by}`].filter(Boolean).join(", ")}
                  {t.status === "pending" && "Waiting for the bank"}
                  {t.status === "failed" && "Failed, no money taken"}
                </div>
                {t.kind !== "meal" && <div className="note">{lineTime(t)}</div>}
              </div>
              <div className="amount">
                <span className={t.status === "paid" ? "" : "note"}>{takesMoney(t) ? "−" : "+"}{rupees(t.amount_paise)}</span>
                {mayChange && t.kind === "meal" && t.status === "paid" && !t.refunded && (
                  <button type="button" className="link-button" aria-label={`Refund ${lineTitle(t)}`} disabled={old} onClick={() => { setDone(null); setDoing(t); }}>Refund</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {view.more && limit >= MOST && <p className="note" style={{ marginTop: 14 }}>Only the newest {MOST} lines are shown.</p>}
      {view.more && limit < MOST && (
        <button type="button" className="soft wide" style={{ marginTop: 14 }} onClick={() => setLimit((l) => Math.min(l * 2, MOST))}>Show older</button>
      )}
    </>
  );
}

/** line = refund this meal; null = correct the balance by hand */
function ChangeForm({ line, studentId, name, balance, supabase, onSending, onClose }: { line: Line | null; studentId: string; name: string; balance: number; supabase: SupabaseClient; onSending: (sending: boolean) => void; onClose: (message: string | null, balance?: number) => void }) {
  const [out, setOut] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // One key until there is a clear answer: sending it again can never move money twice.
  const [key] = useState(() => unanswered.get(studentId) ?? crypto.randomUUID());
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const paise = line ? line.amount_paise : correctionPaise(amount);
  const change = paise === null ? null : out ? -paise : paise;

  async function send() {
    if (change === null) return setProblem(WHY.bad_amount);
    setBusy(true);
    onSending(true); // the panel can't be closed until the answer is here
    setProblem(null);
    unanswered.set(studentId, key);
    const { data, error } = line
      ? await supabase.rpc("refund_meal", { p_tx: line.id, p_reason: reason, p_key: key })
      : await supabase.rpc("correct_wallet", { p_student: studentId, p_amount_paise: change, p_reason: reason, p_key: key });
    setBusy(false);
    onSending(false);
    if (error && !refused(error.code)) {
      return setProblem(await saveProblem(supabase, "No clear answer, so this may already be saved. Send it again: it can't count twice."));
    }
    unanswered.delete(studentId);
    if (error) return setProblem(await saveProblem(supabase, "That didn't work, and nothing was changed."));
    if (data.reason === "other_saved") return onClose("Your first try was saved after all, and nothing was added to it. Look at the list before changing anything else.");
    if (!data.ok) return setProblem(WHY[data.reason] ?? "That didn't work.");
    const what = `${rupees(Math.abs(change))} ${change < 0 ? "taken out" : line ? "given back" : "added"}`;
    onClose(data.again ? `${what}. The first try had worked, so it counted once.` : `${what}.`, Number(data.balance_paise));
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); send(); }}>
      {line ? (
        <>
          <h2 ref={heading} tabIndex={-1} style={{ marginTop: 14 }}>Refund {rupees(line.amount_paise)}</h2>
          <p>For {line.meals ? mealName(line.meals) : "this meal"}. It goes into {name}&apos;s Pashmina wallet, not to a bank.</p>
        </>
      ) : (
        <>
          <h2 ref={heading} tabIndex={-1} style={{ marginTop: 14 }}>Correct the balance</h2>
          <div className="choice" data-on={out ? undefined : "booked"} role="group" aria-label="Which way">
            <button type="button" aria-pressed={out} onClick={() => setOut(true)}>Take money</button>
            <button type="button" aria-pressed={!out} onClick={() => setOut(false)}>Add money</button>
          </div>
          <label htmlFor="m-amount">Amount in rupees</label>
          <input id="m-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="70" autoComplete="off" required />
        </>
      )}
      <label htmlFor="m-reason">Reason (the student sees this)</label>
      <input id="m-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={200} placeholder={line ? "For example Dinner wasn't served" : "For example Paid in cash"} autoComplete="off" required />
      <p className="note" style={{ marginTop: 14 }}>
        Balance {rupees(balance)}{change !== null && `, then ${rupees(balance + change)}`}
      </p>
      {problem && <p className="note bad" role="alert" style={{ marginTop: 10 }}>{problem}</p>}
      <button type="submit" className="wide" style={{ marginTop: 14 }} disabled={busy}>
        {busy ? "Saving…" : line ? `Give back ${rupees(line.amount_paise)}` : `${out ? "Take" : "Add"}${paise === null ? "" : ` ${rupees(paise)}`}`}
      </button>
      <button type="button" className="soft wide" style={{ marginTop: 10 }} disabled={busy} onClick={() => onClose(null)}>Cancel</button>
    </form>
  );
}
