"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminGate, OfflineNote } from "@/components/AdminGate";
import Icon, { mealIcon } from "@/components/Icon";
import { lineTime, mealName, type MoneyLine } from "@/components/money";
import { refused, saveProblem } from "@/components/session";
import Sheet from "@/components/Sheet";
import Shell from "@/components/Shell";
import { useAdmin } from "@/components/useAdmin";
import { rupees } from "@/lib/rules/wallet";
import type { SupabaseClient } from "@/lib/supabase/browser";

interface Change extends Omit<MoneyLine, "kind"> {
  /** removed: a person's details were deleted; reason then says which kind of person */
  kind: "refund" | "credit" | "debit" | "removed";
  everyone: boolean;
  people: number;
  student: string | null;
  room: string | null;
  by: string;
}
interface ChargedMeal {
  id: string;
  date: string;
  type: string;
  charged: number;
  refunded: number;
  left_paise: number;
}
const students = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "student" : "students"}`;

// Head admin only: every refund and correction anyone made, and a refund for everybody.
export default function ChangesPage() {
  const admin = useAdmin();
  const { supabase, status, head, retry } = admin;
  const [lines, setLines] = useState<Change[] | null>(null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const latest = useRef(0);
  const allowed = status === "ok" && head;

  /** before: the oldest line already shown, to get the ones after it */
  const load = useCallback(
    async (before: string | null = null) => {
      if (!supabase || !allowed) return;
      const mine = ++latest.current;
      setBusy(true);
      const { data, error } = await supabase.rpc("money_changes", { p_before: before });
      if (mine !== latest.current) return;
      setBusy(false);
      setFailed(!!error);
      if (error) return retry(); // has the login ended?
      setLines((old) => (before ? [...(old ?? []), ...data.lines] : data.lines));
      setMore(data.more);
    },
    [supabase, allowed, retry],
  );
  useEffect(() => {
    load();
    return () => void latest.current++;
  }, [load]);

  const gate = adminGate(admin, "Money changes");
  if (gate) return gate;
  if (status === "ok" && !head) {
    return (
      <Shell title="Money changes" back="/account">
        <p className="note" style={{ marginTop: 14 }}>Only the head admin can see this. You can still refund one student under People.</p>
      </Shell>
    );
  }
  return (
    <Shell title="Money changes" back="/account">
      <button type="button" className="line wide" style={{ marginTop: 18 }} disabled={!allowed} onClick={() => { setDone(null); setRefunding(true); }}>
        <Icon name="people" size={20} />
        Refund a meal for everyone
      </button>
      {done && <p className="note good" role="status" style={{ marginTop: 14 }}>{done}</p>}
      <OfflineNote {...admin} />
      {failed && <p className="note bad" style={{ marginTop: 14 }}>Couldn&apos;t load the list. <button type="button" className="link-button" onClick={() => load()}>Try again</button></p>}
      {!lines && !failed && status !== "offline" && <p className="note" style={{ marginTop: 14 }}>Loading…</p>}
      {lines?.length === 0 && <p className="note" style={{ marginTop: 14 }}>No refunds, corrections or removals yet. To refund a single student: People, then the student.</p>}
      {!!lines?.length && (
        <ul className="money">
          {lines.map((l) => (
            <li key={l.id}>
              <div className="grow">
                {l.kind === "removed" ? `Removed ${l.reason === "admin" ? "an admin" : "a student"}` : l.everyone ? students(l.people) : `${l.student}${l.room ? `, room ${l.room}` : ""}`}
                <div className="note">
                  {l.kind === "removed"
                    ? l.reason === "admin" ? "Their details are deleted" : `Their details are deleted. The wallet held ${rupees(l.amount_paise)}`
                    : `${l.kind === "refund" ? `Refund${l.meals ? ` for ${mealName(l.meals)}` : ""}` : "Correction"}: ${l.reason}`}
                </div>
                <div className="note">{lineTime(l)}, by {l.by}</div>
              </div>
              {l.kind !== "removed" && <div className="amount">{l.kind === "debit" ? "−" : "+"}{rupees(l.amount_paise)}</div>}
            </li>
          ))}
        </ul>
      )}
      {more && lines && <button type="button" className="soft wide" style={{ marginTop: 14 }} disabled={busy} onClick={() => load(lines[lines.length - 1].created_at)}>{busy ? "Loading…" : "Show older"}</button>}
      {supabase && (
        <Sheet open={refunding} title="Refund a meal for everyone" locked={sending} onClose={() => setRefunding(false)}>
          <RefundEveryone
            supabase={supabase}
            onSending={setSending}
            onDone={(text) => {
              setRefunding(false);
              setDone(text);
              load();
            }}
          />
        </Sheet>
      )}
    </Shell>
  );
}

function RefundEveryone({ supabase, onSending, onDone }: { supabase: SupabaseClient; onSending: (sending: boolean) => void; onDone: (text: string) => void }) {
  const [meals, setMeals] = useState<ChargedMeal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [meal, setMeal] = useState<ChargedMeal | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [meal]);

  const load = useCallback(async () => {
    setFailed(false);
    const { data, error } = await supabase.rpc("charged_meals", { p_days: 7 });
    if (error) setFailed(true);
    else setMeals(data as ChargedMeal[]);
  }, [supabase]);
  useEffect(() => void load(), [load]);

  async function send() {
    if (!meal) return;
    setBusy(true);
    onSending(true); // the panel can't be closed until the answer is here
    setProblem(null);
    const { data, error } = await supabase.rpc("refund_everyone", { p_meal: meal.id, p_reason: reason });
    setBusy(false);
    onSending(false);
    if (error) {
      return setProblem(await saveProblem(supabase, refused(error.code) ? "That didn't work, and nothing was changed." : "No clear answer, so it may already be done. Send it again: nobody can get it twice."));
    }
    if (!data.ok) return setProblem(data.reason === "bad_reason" ? "Please write a short reason." : "This meal isn't on your list any more.");
    onDone(data.people ? `${mealName(meal)}: ${rupees(data.total_paise)} given back to ${students(data.people)}.` : `${mealName(meal)}: everyone already had their money back.`);
  }

  if (failed) return <p className="note bad" role="alert">Couldn&apos;t load the meals. <button type="button" className="link-button" onClick={load}>Try again</button></p>;
  if (!meals) return <p className="note">Loading…</p>;
  if (meal) {
    const left = meal.charged - meal.refunded;
    return (
      <form onSubmit={(e) => { e.preventDefault(); send(); }}>
        <h2 ref={heading} tabIndex={-1} style={{ marginTop: 14 }}>{mealName(meal)}</h2>
        <p>{rupees(meal.left_paise)} goes back to {students(left)}, into their Pashmina wallets. This can&apos;t be undone in one go.</p>
        <label htmlFor="e-reason">Reason (every student sees this)</label>
        <input id="e-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={200} placeholder="For example There was no gas" autoComplete="off" required />
        {problem && <p className="note bad" role="alert" style={{ marginTop: 12 }}>{problem}</p>}
        <button type="submit" className="wide" style={{ marginTop: 16 }} disabled={busy}>{busy ? "Giving back…" : `Give back ${rupees(meal.left_paise)}`}</button>
        <button type="button" className="soft wide" style={{ marginTop: 10 }} disabled={busy} onClick={() => { setMeal(null); setProblem(null); load(); }}>Choose another meal</button>
      </form>
    );
  }
  return (
    <>
      <p className="note">Meals charged in the last 7 days. Which one?</p>
      {meals.length === 0 && <p className="note" style={{ marginTop: 14 }}>No meal was charged in the last 7 days.</p>}
      <ul className="list">
        {meals.map((m) => (
          <li key={m.id}>
            <button type="button" className="item" disabled={m.charged === m.refunded} onClick={() => setMeal(m)}>
              <span className="badge" data-meal={m.type}><Icon name={mealIcon(m.type)} /></span>
              <span className="grow">
                {mealName(m)}
                <span className="sub" style={{ display: "block" }}>
                  {m.charged === m.refunded ? "All given back" : `${students(m.charged)} paid${m.refunded ? `, ${m.refunded.toLocaleString("en-IN")} refunded` : ""}`}
                </span>
              </span>
              <Icon name="right" size={20} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
