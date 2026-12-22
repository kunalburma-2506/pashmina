"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminGate, OfflineNote } from "@/components/AdminGate";
import Icon from "@/components/Icon";
import { apiFetch, NeedsLogin, saveProblem } from "@/components/session";
import Sheet from "@/components/Sheet";
import Shell, { Toast, useToast } from "@/components/Shell";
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
  me?: boolean;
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
        <button type="button" style={{ minHeight: 44, padding: "8px 16px" }} disabled={status !== "ok"} onClick={() => setOpen("new")}>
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
              <button type="button" className="item" onClick={() => setOpen(p)}>
                <span className="badge" aria-hidden>{initials(p.name)}</span>
                <span className="grow">
                  {p.name}
                  <span className="sub" style={{ display: "block" }}>
                    {showPhone(p.phone)}
                    {kind === "student" ? p.room && `, room ${p.room}` : p.job_title && `, ${p.job_title}`}
                  </span>
                </span>
                {!p.active ? <span className="chip bad">Paused</span> : p.me ? <span className="chip">You</span> : !p.joined && <span className="chip quiet">New</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {kind === "student" && people?.length === SHOWN && <p className="note">Showing the first {SHOWN}. Search to find someone else.</p>}
      {supabase && (
        <Sheet open={!!open} title={open === "new" ? `Add ${kind === "student" ? "a student" : "an admin"}` : open ? open.name : ""} onClose={() => setOpen(null)}>
          {open && (
            <PersonForm
              key={open === "new" ? "new" : open.id}
              kind={kind}
              person={open === "new" ? null : open}
              supabase={supabase}
              onSaved={(p, isNew) => {
                say(isNew ? `${p.name} is added.` : "Saved.");
                setOpen(isNew ? p : null); // a new person usually needs a code next
                load();
              }}
            />
          )}
        </Sheet>
      )}
      <Toast text={toast} />
    </Shell>
  );
}

function PersonForm({ kind, person, supabase, onSaved }: { kind: Kind; person: Person | null; supabase: SupabaseClient; onSaved: (p: Person, isNew: boolean) => void }) {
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
    if (error) return setProblem(await saveProblem(supabase));
    if (!data.ok) return setProblem(WHY[data.reason] ?? "That didn't work.");
    onSaved({ joined: false, active: true, ...person, ...d, id: data.id, phone: `91${d.phone.replace(/\D/g, "").slice(-10)}` }, !person);
  }

  return (
    <>
      {person && person.active && !person.me && <LoginCode kind={kind} person={person} supabase={supabase} />}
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
    </>
  );
}

/** Makes a login code to read out or send. It shows once and is never stored readable. */
function LoginCode({ kind, person, supabase }: { kind: Kind; person: Person; supabase: SupabaseClient }) {
  const [made, setMade] = useState<{ code: string; until: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!made) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((made.until - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [made]);

  async function make() {
    setBusy(true);
    setProblem(null);
    setCopied(false);
    try {
      const res = await apiFetch(supabase, "/api/admin/login-code", { method: "POST", body: JSON.stringify({ kind, personId: person.id }) });
      const body = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
      if (!res.ok || !body.code) setProblem(body.message ?? "Couldn't make a code.");
      else setMade({ code: body.code, until: Date.now() + 10 * 60_000 }); // counted on this phone, whose clock may be off
    } catch (e) {
      setProblem(e instanceof NeedsLogin ? "Please log in again." : "No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function share() {
    const text = `Your Pashmina login code is ${made!.code}. It works once, for 10 minutes. Don't share it with anyone.`;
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
      {made && left > 0 ? (
        <>
          <div className="big-code" role="status">{made.code}</div>
          <p className="note" style={{ textAlign: "center" }}>
            For {person.name} only. Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} more.
          </p>
          <div className="row even" style={{ marginTop: 14 }}>
            <button type="button" onClick={share}>{copied ? "Copied" : "Send it"}</button>
            <button type="button" className="soft" onClick={make} disabled={busy}>New code</button>
          </div>
        </>
      ) : (
        <>
          <p>{made ? "That code is too old now." : "Can't get an SMS? Make a login code and tell it to them."}</p>
          <button type="button" className="line wide" style={{ marginTop: 12 }} onClick={make} disabled={busy}>
            <Icon name="key" size={20} />
            {busy ? "Making…" : "Make a login code"}
          </button>
        </>
      )}
      {problem && <p className="note bad" role="alert" style={{ marginTop: 12 }}>{problem}</p>}
    </section>
  );
}
