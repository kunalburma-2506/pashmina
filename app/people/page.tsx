"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@/lib/supabase/browser";
import { adminGate, OfflineNote } from "@/components/AdminGate";
import Icon from "@/components/Icon";
import { apiFetch, NeedsLogin, saveProblem } from "@/components/session";
import Sheet from "@/components/Sheet";
import Shell, { Toast, useToast } from "@/components/Shell";
import RemovePerson from "@/components/RemovePerson";
import StudentMoney from "@/components/StudentMoney";
import { useAdmin } from "@/components/useAdmin";
import { initials, showPhone } from "@/components/useProfile";

type Kind = "student" | "admin";
interface Person {
  id: string;
  name: string;
  phone: string;
  room?: string | null;
  job_title?: string;
  active: boolean;
  joined: boolean;
  /** has a permanent login code */
  has_code?: boolean;
  /** the code was made by someone who isn't an admin any more, and may still know it */
  old_admin_code?: boolean;
  me?: boolean;
  /** added just now: make their login code straight away */
  fresh?: boolean;
}
const WHY: Record<string, string> = {
  bad_name: "Please type a name.",
  bad_phone: "That isn't a 10-digit Indian mobile number.",
  bad_details: "One of these is too long.",
  phone_taken: "Someone already has this number.",
  thats_you: "You can't pause yourself or change your own number here.",
  not_found: "This person isn't on your list any more.",
};
const SHOWN = 30;

export default function PeoplePage() {
  const admin = useAdmin();
  const { supabase, status, head, retry } = admin;
  const [kind, setKind] = useState<Kind>("student");
  const [search, setSearch] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Person | "new" | null>(null);
  const [money, setMoney] = useState(false); // which half of a student's panel shows
  const [sending, setSending] = useState(false); // a change to their money is on its way
  const [toast, say] = useToast();
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!supabase || status !== "ok") return;
    const mine = ++latest.current;
    const { data, error } = await supabase.rpc("list_people", { p_kind: kind, p_search: kind === "admin" ? "" : search });
    if (mine !== latest.current) return; // a newer search is on its way
    setFailed(!!error);
    if (error) retry(); // has the login ended?
    else setPeople(data as Person[]);
  }, [supabase, status, kind, search, retry]);
  useEffect(() => {
    const id = setTimeout(load, 250); // wait for the typing to pause
    return () => {
      clearTimeout(id);
      latest.current++; // an answer still on its way is for the old search or the other tab
    };
  }, [load]);

  const gate = adminGate(admin, "People");
  if (gate) return gate;

  const choose = (k: Kind) => {
    if (k === kind) return;
    setKind(k);
    setPeople(null);
    setSearch("");
  };
  return (
    <Shell
      title="People"
      action={
        <button type="button" style={{ minHeight: 44, padding: "8px 16px" }} disabled={status !== "ok"} onClick={() => { setMoney(false); setOpen("new"); }}>
          <Icon name="plus" size={20} />
          Add
        </button>
      }
    >
      {head && (
        <div className="pills" role="tablist" aria-label="Who">
          {(["student", "admin"] as const).map((k) => (
            <button key={k} type="button" role="tab" className="pill" aria-selected={kind === k} onClick={() => choose(k)}>
              {k === "student" ? "Students" : "Admins"}
            </button>
          ))}
        </div>
      )}
      {kind === "student" && (
        <>
          <label htmlFor="search" className="sr-only">Search students</label>
          <input id="search" type="search" placeholder="Search a name, room or number" value={search} onChange={(e) => setSearch(e.target.value)} style={{ marginTop: 14 }} autoComplete="off" />
        </>
      )}
      <OfflineNote {...admin} />
      {failed && <p className="note bad" style={{ marginTop: 14 }}>Couldn&apos;t load the list. <button type="button" className="link-button" onClick={load}>Try again</button></p>}
      {!people && !failed && status !== "offline" && <p className="note" style={{ marginTop: 14 }}>Loading…</p>}
      {people?.length === 0 && <p className="note" style={{ marginTop: 14 }}>{search ? "Nobody matches that." : "Nobody here yet. Tap Add."}</p>}
      {!!people?.length && (
        <ul className="list">
          {people.map((p) => (
            <li key={p.id}>
              <button type="button" className="item" onClick={() => { setMoney(false); setOpen(p); }}>
                <span className="badge" aria-hidden>{initials(p.name)}</span>
                <span className="grow">
                  {p.name}
                  <span className="sub" style={{ display: "block" }}>
                    {showPhone(p.phone)}
                    {kind === "student" ? p.room && `, room ${p.room}` : p.job_title && `, ${p.job_title}`}
                  </span>
                </span>
                {!p.active ? <span className="chip bad">Paused</span> : p.me ? <span className="chip">You</span> : p.old_admin_code ? <span className="chip wait">Needs a new code</span> : !p.has_code && <span className="chip quiet">No code</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {kind === "student" && people?.length === SHOWN && <p className="note">Showing the first {SHOWN}. Search to find someone else.</p>}
      {supabase && (
        <Sheet open={!!open} title={open === "new" ? `Add ${kind === "student" ? "a student" : "an admin"}` : open ? open.name : ""} locked={sending} onClose={() => setOpen(null)}>
          {open && open !== "new" && kind === "student" && (
            <div className="pills" role="tablist" aria-label="What to see">
              <button type="button" role="tab" className="pill" aria-selected={!money} disabled={sending} onClick={() => setMoney(false)}>Details</button>
              <button type="button" role="tab" className="pill" aria-selected={money} disabled={sending} onClick={() => setMoney(true)}>Wallet and refunds</button>
            </div>
          )}
          {open && open !== "new" && kind === "student" && money && <StudentMoney studentId={open.id} name={open.name} supabase={supabase} onSending={setSending} />}
          {/* only hidden, so a login code that shows once is still there after a look at the wallet */}
          {open && (
            <div hidden={money && open !== "new" && kind === "student"}>
            <PersonForm
              key={open === "new" ? "new" : `${open.id}:${open.phone}`}
              kind={kind}
              person={open === "new" ? null : open}
              supabase={supabase}
              head={head}
              sending={sending}
              onSending={setSending}
              onRemoved={(name, stays) => {
                setOpen(null);
                say(!stays ? `${name}'s details are removed.` : kind === "student" ? `${name} is no longer a student here, but is still an admin and can log in.` : `${name} is no longer an admin, but is still a student here and can log in.`);
                load();
              }}
              onCode={load}
              onSaved={(p, isNew) => {
                // A new number means a new code: the old one stopped working with the old number.
                const moved = open !== "new" && p.phone !== open.phone;
                say(isNew ? `${p.name} is added.` : moved ? "Saved. The new number needs a new code." : "Saved.");
                setOpen((isNew || moved) && p.active ? { ...p, has_code: false, old_admin_code: false, fresh: true } : null); // makes and shows it
                load();
              }}
            />
            </div>
          )}
        </Sheet>
      )}
      <Toast text={toast} />
    </Shell>
  );
}

function PersonForm({ kind, person, supabase, head, sending, onSending, onRemoved, onSaved, onCode }: { kind: Kind; person: Person | null; supabase: SupabaseClient; head: boolean; sending: boolean; onSending: (sending: boolean) => void; onRemoved: (name: string, stays: boolean) => void; onSaved: (p: Person, isNew: boolean) => void; onCode: () => void }) {
  const [d, setD] = useState({
    name: person?.name ?? "",
    phone: person ? person.phone.slice(2) : "",
    room: person?.room ?? "",
    job_title: person?.job_title ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (k: "name" | "phone" | "room" | "job_title") => (e: { target: { value: string } }) => setD((x) => ({ ...x, [k]: e.target.value }));

  /** Sends only what was changed here: another admin may have changed the rest meanwhile. */
  async function save(change?: { active: boolean }) {
    const was = { name: person?.name ?? "", phone: person ? person.phone.slice(2) : "", room: person?.room ?? "", job_title: person?.job_title ?? "" };
    const keys = (["name", "phone", kind === "student" ? "room" : "job_title"] as const).filter((k) => !person || d[k] !== was[k]);
    const details = change ?? Object.fromEntries(keys.map((k) => [k, d[k]]));
    setBusy(true);
    setProblem(null);
    const { data, error } = await supabase.rpc("save_person", { p_kind: kind, p_id: person?.id ?? null, p_details: details });
    setBusy(false);
    if (error?.message === "own student number") return setProblem("This is your own number. Only the head admin can change it here.");
    if (error) return setProblem(await saveProblem(supabase));
    if (!data.ok) return setProblem(WHY[data.reason] ?? "That didn't work.");
    onSaved({ joined: false, active: true, ...person, ...d, ...change, id: data.id, phone: `91${d.phone.replace(/\D/g, "").slice(-10)}` }, !person);
  }

  return (
    <>
      {person && person.active && !person.me && <LoginCode kind={kind} person={person} supabase={supabase} onMade={onCode} />}
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label htmlFor="p-name">Name</label>
        <input id="p-name" value={d.name} onChange={set("name")} maxLength={80} required autoComplete="off" />
        <label htmlFor="p-phone">Mobile number</label>
        <input id="p-phone" type="tel" inputMode="numeric" value={d.phone} onChange={set("phone")} placeholder="98765 43210" required autoComplete="off" disabled={person?.me} />
        {kind === "student" ? (
          <>
            <label htmlFor="p-room">Room</label>
            <input id="p-room" value={d.room} onChange={set("room")} maxLength={20} autoComplete="off" />
          </>
        ) : (
          <>
            <label htmlFor="p-job">Job</label>
            <input id="p-job" value={d.job_title} onChange={set("job_title")} maxLength={60} placeholder="For example Counter" autoComplete="off" />
          </>
        )}
        {problem && <p className="note bad" role="alert" style={{ marginTop: 14 }}>{problem}</p>}
        <button type="submit" className="wide" style={{ marginTop: 18 }} disabled={busy}>{busy ? "Saving…" : person ? "Save" : "Add"}</button>
        {person && !person.me && (
          <button type="button" className={`wide ${person.active ? "danger" : "line"}`} style={{ marginTop: 10 }} disabled={busy} onClick={() => save({ active: !person.active })}>
            {person.active ? (kind === "student" ? "Pause meals and charges" : "Pause this admin") : "Switch on again"}
          </button>
        )}
      </form>
      {head && person && !person.me && <RemovePerson kind={kind} id={person.id} name={person.name} supabase={supabase} disabled={busy || sending} onSending={onSending} onRemoved={(stays) => onRemoved(person.name, stays)} />}
    </>
  );
}

/** The person's permanent login code. It shows only when it is made, and is never stored readable. */
function LoginCode({ kind, person, supabase, onMade }: { kind: Kind; person: Person; supabase: SupabaseClient; onMade: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [hasCode, setHasCode] = useState(!!person.has_code);
  const [sure, setSure] = useState(false);
  const [unsure, setUnsure] = useState(false); // a replacement got no clear answer
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!person.fresh || started.current) return;
    started.current = true; // once, also when React runs effects twice
    make(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only for someone added just now
  }, []);

  /** replace: the admin has just agreed that the old code stops working */
  async function make(replace: boolean) {
    setBusy(true);
    setProblem(null);
    setCopied(false);
    try {
      const res = await apiFetch(supabase, "/api/admin/login-code", { method: "POST", body: JSON.stringify({ kind, personId: person.id, replace }) });
      const body = (await res.json().catch(() => ({}))) as { code?: string; reason?: string; message?: string };
      if (body.reason === "has_code") return setHasCode(true); // shows "Replace the code"
      if (!res.ok || !body.code) {
        setUnsure(replace && res.status >= 500);
        return setProblem(body.message ?? "Couldn't make a code.");
      }
      setCode(body.code);
      setSure(false);
      setUnsure(false);
      onMade();
    } catch (e) {
      const ended = e instanceof NeedsLogin;
      setUnsure(replace && !ended);
      setProblem(ended ? "Please log in again." : replace ? null : "No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function share() {
    const text = `Pashmina, your hostel mess app: ${location.origin}\nChoose ${kind === "student" ? "Student" : "Admin"}, then type your number and your login code: ${code}\nThe code is only for you and always works. Keep it like a password.`;
    try {
      if (navigator.share) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        setCopied(true);
      }
    } catch {
      // closed the share menu
    }
  }

  return (
    <section className="card" style={{ background: "var(--ink)" }}>
      {code ? (
        <>
          <div className="big-code" role="status">{code}</div>
          <p className="note" style={{ textAlign: "center" }}>
            {person.name}&apos;s own code. It always works, so send it only to them. You can&apos;t see it again after closing this.
          </p>
          <button type="button" className="wide" style={{ marginTop: 14 }} onClick={share}>{copied ? "Copied" : "Send it"}</button>
        </>
      ) : sure ? (
        <>
          <p>{unsure ? "No clear answer. The old code may already have stopped working, so make a new one." : `The old code will stop working, and ${person.name} will be logged out everywhere.`}</p>
          <div className="row even" style={{ marginTop: 12 }}>
            <button type="button" onClick={() => make(true)} disabled={busy}>{busy ? "Making…" : "Make new code"}</button>
            {!unsure && <button type="button" className="soft" onClick={() => setSure(false)} disabled={busy}>Keep the old one</button>}
          </div>
        </>
      ) : (
        <>
          <p>{person.old_admin_code ? "Their code was made by someone who isn't an admin any more, and who may still know it. Make a new one." : hasCode ? "Has a login code. Lost it, or someone else knows it?" : busy ? "Making their login code…" : "No login code yet. They need one to log in."}</p>
          <button type="button" className="line wide" style={{ marginTop: 12 }} onClick={() => (hasCode ? setSure(true) : make(false))} disabled={busy}>
            <Icon name="key" size={20} />
            {busy ? "Making…" : hasCode ? "Replace the code" : "Make a login code"}
          </button>
        </>
      )}
      {problem && <p className="note bad" role="alert" style={{ marginTop: 12 }}>{problem}</p>}
    </section>
  );
}
