"use client";
// My own details, for students (/me) and admins (/account): see them, change them, log out.
import { useState } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@/lib/supabase/browser";
import Icon, { type IconName } from "./Icon";
import { saveProblem } from "./session";
import Sheet from "./Sheet";
import Shell, { LogoutButton, StatusNote, Toast, useToast } from "./Shell";
import { initials, showPhone, useProfile, type AdminDetails, type StudentDetails } from "./useProfile";

const FOOD = { veg: "Vegetarian", egg: "Egg is fine", nonveg: "Non-vegetarian" } as const;
const WHY: Record<string, string> = {
  bad_name: "Please type a name (up to 80 letters).",
  bad_details: "One of these is too long or not filled in.",
  not_linked: "Your account isn't on the list any more. Please ask the mess office.",
};

export default function ProfilePage({ as, supabase, online, links }: { as: "student" | "admin"; supabase: SupabaseClient | null; online: boolean; links: { href: string; label: string; icon: IconName }[] }) {
  const { profile, reload } = useProfile(supabase, online);
  const [editing, setEditing] = useState(false);
  const [toast, say] = useToast();
  const me = profile?.[as];
  const facts: [string, string][] = !me
    ? []
    : as === "student"
      ? [
          ["Phone", showPhone(me.phone)],
          ["Room", (me as StudentDetails).room ?? "Not filled in"],
          ["Food", (me as StudentDetails).food_pref ? FOOD[(me as StudentDetails).food_pref!] : "Not filled in"],
          ["Hostel", me.hostel],
        ]
      : [
          ["Phone", showPhone(me.phone)],
          ["Job", (me as AdminDetails).job_title],
          ["Access", (me as AdminDetails).head ? "Head admin" : "Admin"],
          ["Hostel", me.hostel],
        ];

  return (
    <Shell title="My profile">
      <StatusNote offline={!online && !!supabase} problem={null} />
      <section className="card">
        <div className="me-card">
          <span className="avatar large" aria-hidden>{initials(me?.name)}</span>
          <div>
            <h2>{me?.name ?? "Loading…"}</h2>
            {me && <span className="chip">{as === "student" ? `Room ${(me as StudentDetails).room ?? "–"}` : (me as AdminDetails).job_title}</span>}
          </div>
        </div>
        {me && as === "student" && !(me as StudentDetails).active && (
          <p className="note bad" style={{ marginTop: 14 }}>Your account is paused, so you have no meals now. Please talk to the mess office.</p>
        )}
        <dl className="facts" style={{ marginTop: 14 }}>
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <button type="button" className="line wide" style={{ marginTop: 10 }} disabled={!me || !online} onClick={() => setEditing(true)}>
          <Icon name="edit" size={20} />
          Edit my details
        </button>
      </section>

      <ul className="list">
        {links.map((l) => (
          <li key={l.href}>
            <Link className="item" href={l.href}>
              <span className="badge">
                <Icon name={l.icon} />
              </span>
              <span className="grow">{l.label}</span>
              <Icon name="right" size={20} />
            </Link>
          </li>
        ))}
      </ul>
      <LogoutButton supabase={supabase} className="danger wide" />

      <Sheet open={editing && !!me} title="Edit my details" onClose={() => setEditing(false)}>
        {me && supabase && (
          <EditForm
            as={as}
            me={me}
            supabase={supabase}
            onSaved={() => {
              setEditing(false);
              say("Saved.");
              reload();
            }}
          />
        )}
      </Sheet>
      <Toast text={toast} />
    </Shell>
  );
}

function EditForm({ as, me, supabase, onSaved }: { as: "student" | "admin"; me: StudentDetails | AdminDetails; supabase: SupabaseClient; onSaved: () => void }) {
  const [details, setDetails] = useState<Record<string, string>>(
    as === "student"
      ? { name: me.name, room: (me as StudentDetails).room ?? "", food_pref: (me as StudentDetails).food_pref ?? "" }
      : { name: me.name, job_title: (me as AdminDetails).job_title },
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = (k: string) => ({ id: `edit-${k}`, value: details[k], onChange: (e: { target: { value: string } }) => setDetails((d) => ({ ...d, [k]: e.target.value })) });

  async function save() {
    setBusy(true);
    setProblem(null);
    const { data, error } = await supabase.rpc("update_my_profile", { p_as: as, p_details: details });
    setBusy(false);
    if (error) setProblem(await saveProblem(supabase));
    else if (!data.ok) setProblem(WHY[data.reason] ?? "That didn't work.");
    else onSaved();
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label htmlFor="edit-name">Name</label>
      <input {...field("name")} maxLength={80} autoComplete="name" required />
      {as === "student" ? (
        <>
          <label htmlFor="edit-room">Room</label>
          <input {...field("room")} maxLength={20} placeholder="For example R-101" autoComplete="off" />
          <label htmlFor="edit-food_pref">What do you eat?</label>
          <select {...field("food_pref")}>
            <option value="">Not saying</option>
            {Object.entries(FOOD).map(([v, text]) => (
              <option key={v} value={v}>{text}</option>
            ))}
          </select>
        </>
      ) : (
        <>
          <label htmlFor="edit-job_title">Job</label>
          <input {...field("job_title")} maxLength={60} required autoComplete="organization-title" />
        </>
      )}
      <p className="note" style={{ margin: "14px 0" }}>
        Your phone number is your login. {as === "student" ? "The mess office can change it for you." : "The head admin can change it under People."}
      </p>
      {problem && <p className="note bad" role="alert" style={{ marginBottom: 12 }}>{problem}</p>}
      <button type="submit" className="wide" disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
