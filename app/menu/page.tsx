"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@/lib/supabase/browser";
import { adminGate, OfflineNote } from "@/components/AdminGate";
import Icon, { mealIcon } from "@/components/Icon";
import { closing, Dishes, price } from "@/components/MealCard";
import type { MealRow } from "@/components/meals";
import { refused, saveProblem } from "@/components/session";
import Sheet from "@/components/Sheet";
import Shell, { Toast, useToast } from "@/components/Shell";
import { useAdmin } from "@/components/useAdmin";
import { useNow } from "@/components/useNow";
import { dayInText, dayName, istDate, useIstToday } from "@/components/useStudent";
import { MAX_PRICE_PAISE, rupees, typedPaise } from "@/lib/rules/wallet";
import { DEFAULT_TIMES, timeRange, type MealTime } from "@/lib/serving";

type Dish = { name: string; diet_tag: string };
/** What a meal costs and until when it can be skipped. */
interface Rule {
  type: string;
  price_paise: number;
  skip_until: string;
  skip_day_before: boolean;
}
const MAX_DISHES = 12;

export default function MenuPage() {
  const admin = useAdmin();
  const { supabase, status, hostel, head, retry } = admin;
  const today = useIstToday();
  const now = useNow(60_000); // dates only on the phone, never from the day the app was built
  const [offset, setOffset] = useState(0);
  const [meals, setMeals] = useState<MealRow[] | null>(null);
  const [times, setTimes] = useState<MealTime[]>(DEFAULT_TIMES);
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [editRules, setEditRules] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<MealRow | null>(null);
  const [editTimes, setEditTimes] = useState(false);
  const [toast, say] = useToast();
  const latest = useRef(0);
  const hostelId = hostel?.id;

  const load = useCallback(async () => {
    if (!supabase || !hostelId || status !== "ok") return;
    const mine = ++latest.current;
    const [m, t] = await Promise.all([
      supabase.from("meals").select("id, date, type, cutoff_at, price_paise, closed, menu_items(name, diet_tag, position)").eq("hostel_id", hostelId).gte("date", today).lte("date", istDate(6)).order("cutoff_at"),
      supabase.from("meal_times").select("type, serve_from, serve_to, price_paise, skip_until, skip_day_before").eq("hostel_id", hostelId),
    ]);
    if (mine !== latest.current) return;
    setFailed(!!(m.error || t.error));
    if (m.error || t.error) return retry(); // has the login ended?
    setMeals(m.data.map((x) => ({ ...x, menu_items: [...x.menu_items].sort((a, b) => a.position - b.position) })) as MealRow[]);
    if (t.data.length === 4) {
      setTimes(t.data);
      setRules(t.data);
    }
  }, [supabase, hostelId, status, today, retry]);
  useEffect(() => {
    load();
    const again = () => document.visibilityState === "visible" && load(); // another admin may have changed it
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [load]);

  const gate = adminGate(admin, "Menu");
  if (gate) return gate;

  const day = istDate(offset);
  const shown = meals?.filter((m) => m.date === day) ?? [];
  return (
    <Shell
      title="Menu"
      action={
        <button type="button" className="soft" style={{ minHeight: 44, padding: "8px 14px" }} disabled={!meals} onClick={() => setEditTimes(true)}>
          <Icon name="clock" size={20} />
          Times
        </button>
      }
    >
      <div className="pills" role="tablist" aria-label="Day">
        {Array.from({ length: 7 }, (_, i) => (
          <button key={i} type="button" role="tab" className="pill" aria-selected={offset === i} onClick={() => setOffset(i)}>
            {now ? dayName(istDate(i)) : "…"}
          </button>
        ))}
      </div>
      <OfflineNote {...admin} />
      {failed && <p className="note bad" style={{ marginTop: 14 }}>Couldn&apos;t load the menu. <button type="button" className="link-button" onClick={load}>Try again</button></p>}
      {!meals && !failed && status !== "offline" && <p className="note" style={{ marginTop: 14 }}>Loading the menu…</p>}
      {meals && shown.length === 0 && <p className="note" style={{ marginTop: 14 }}>No meals listed for this day yet.</p>}
      {shown.map((m) => {
        const t = times.find((x) => x.type === m.type);
        return (
          <article key={m.id} className="card" data-meal={m.type}>
            <div className="meal-head">
              <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
                <span className="badge" data-meal={m.type}><Icon name={mealIcon(m.type)} /></span>
                <div>
                  <h3 className="type">{m.type}</h3>
                  {t && <div className="note">{timeRange(t)}</div>}
                </div>
              </div>
              <button type="button" className="soft" style={{ minHeight: 44, padding: "8px 14px" }} aria-label={`Edit ${m.type}`} onClick={() => setEditing(m)}>
                <Icon name="edit" size={18} />
                Edit
              </button>
            </div>
            <Dishes meal={m} />
            <p className="note">{price(m)}. Skip till {closing(m)}.</p>
          </article>
        );
      })}
      {meals && <p className="note">New weeks start with the same dishes as the week before.</p>}
      {head && (
        <button type="button" className="line wide" style={{ marginTop: 14 }} disabled={!rules} onClick={() => setEditRules(true)}>
          <Icon name="wallet" size={20} />
          Prices and skip times
        </button>
      )}
      {supabase && (
        <>
          <Sheet open={!!editing} title={editing ? `${editing.type.charAt(0).toUpperCase()}${editing.type.slice(1)}, ${dayInText(editing.date)}` : ""} onClose={() => setEditing(null)}>
            {editing && (
              <DishForm
                key={editing.id}
                meal={editing}
                supabase={supabase}
                onSaved={(items) => {
                  setMeals((ms) => ms?.map((m) => (m.id === editing.id ? { ...m, menu_items: items } : m)) ?? null);
                  setEditing(null);
                  say("Menu saved. Students see it now.");
                }}
              />
            )}
          </Sheet>
          <Sheet open={editRules && !!rules} title="Prices and skip times" onClose={() => setEditRules(false)}>
            {rules && (
              <RulesForm
                rules={rules}
                supabase={supabase}
                onUnclear={load}
                onSaved={(text) => {
                  setEditRules(false);
                  say(text);
                  load();
                }}
              />
            )}
          </Sheet>
          <Sheet open={editTimes} title="Serving times" onClose={() => setEditTimes(false)}>
            <TimesForm
              times={times}
              supabase={supabase}
              onSaved={(t) => {
                setTimes(t);
                setEditTimes(false);
                say("Times saved. Open counters pick them up within 30 minutes.");
              }}
            />
          </Sheet>
        </>
      )}
      <Toast text={toast} />
    </Shell>
  );
}

function DishForm({ meal, supabase, onSaved }: { meal: MealRow; supabase: SupabaseClient; onSaved: (items: Dish[]) => void }) {
  const nextKey = useRef(0);
  const asRows = (list: Dish[]) => (list.length ? list : [{ name: "", diet_tag: "veg" }]).map((d) => ({ ...d, key: nextKey.current++ }));
  // The dishes this form started from: the save only goes through if they're still the menu.
  const [before, setBefore] = useState<Dish[]>(() => meal.menu_items.map((d) => ({ name: d.name, diet_tag: d.diet_tag ?? "veg" })));
  const [dishes, setDishes] = useState(() => asRows(before));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = (key: number, part: Partial<Dish>) => setDishes((ds) => ds.map((d) => (d.key === key ? { ...d, ...part } : d)));

  async function save() {
    const items = dishes.map(({ name, diet_tag }) => ({ name: name.trim(), diet_tag })).filter((d) => d.name);
    setBusy(true);
    setProblem(null);
    const { data, error } = await supabase.rpc("set_menu", { p_meal_id: meal.id, p_items: items, p_before: before });
    setBusy(false);
    if (error) setProblem(await saveProblem(supabase));
    else if (data.reason === "changed") {
      setBefore(data.now);
      // Their dishes, plus what was added here, so nothing typed is lost.
      const theirs = new Set((data.now as Dish[]).map((d) => d.name));
      const mine = items.filter((d) => !theirs.has(d.name) && !before.some((b) => b.name === d.name));
      setDishes(asRows([...data.now, ...mine].slice(0, MAX_DISHES)));
      setProblem("Another admin has just changed this menu. Their dishes are now shown here, with the ones you added. Check them, then save.");
    } else if (!data.ok) setProblem(data.reason === "past_meal" ? "This day is over, so its menu can't change." : "Please check the dishes.");
    else onSaved(items);
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }} style={{ marginTop: 14 }}>
      {dishes.map((d, i) => (
        <div key={d.key} className="dish-row">
          <input aria-label={`Dish ${i + 1}`} value={d.name} maxLength={60} placeholder="Dish" onChange={(e) => change(d.key, { name: e.target.value })} autoComplete="off" />
          <select aria-label={`Kind of dish ${i + 1}`} value={d.diet_tag} onChange={(e) => change(d.key, { diet_tag: e.target.value })}>
            <option value="veg">Veg</option>
            <option value="egg">Egg</option>
            <option value="nonveg">Non-veg</option>
          </select>
          <button type="button" className="icon-button" aria-label={`Remove dish ${i + 1}`} onClick={() => setDishes((ds) => ds.filter((x) => x.key !== d.key))}>
            <Icon name="close" size={20} />
          </button>
        </div>
      ))}
      {dishes.length < MAX_DISHES && (
        <button type="button" className="line wide" onClick={() => setDishes((ds) => [...ds, { name: "", diet_tag: "veg", key: nextKey.current++ }])}>
          <Icon name="plus" size={20} />
          Add a dish
        </button>
      )}
      {problem && <p className="note bad" role="alert" style={{ marginTop: 12 }}>{problem}</p>}
      <button type="submit" className="wide" style={{ marginTop: 12 }} disabled={busy}>{busy ? "Saving…" : "Save menu"}</button>
    </form>
  );
}

const TIME_WHY: Record<string, string> = {
  overlap: "Two meals overlap. Each one must end before the next starts.",
  before_deadline: "A meal can't start while students may still skip it. The head admin can change that under Prices and skip times.",
};

function RulesForm({ rules, supabase, onSaved, onUnclear }: { rules: Rule[]; supabase: SupabaseClient; onSaved: (text: string) => void; onUnclear: () => void }) {
  const [list, setList] = useState(() => DEFAULT_TIMES.map(({ type }) => {
    const r = rules.find((x) => x.type === type)!;
    return { type, price: String(r.price_paise / 100), skip_until: r.skip_until.slice(0, 5), skip_day_before: r.skip_day_before };
  }));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = (type: string, part: Partial<(typeof list)[number]>) => setList((l) => l.map((x) => (x.type === type ? { ...x, ...part } : x)));

  async function save() {
    const p_rules = list.map(({ price, ...r }) => ({ ...r, price_paise: typedPaise(price) }));
    const bad = p_rules.find((r) => r.price_paise === null || r.price_paise > MAX_PRICE_PAISE);
    if (bad) return setProblem(`Type a price for ${bad.type}, up to ${rupees(MAX_PRICE_PAISE)}. 0 means free.`);
    setBusy(true);
    setProblem(null);
    const { data, error } = await supabase.rpc("set_meal_rules", { p_rules });
    setBusy(false);
    if (error) {
      setProblem(await saveProblem(supabase, refused(error.code) ? "That didn't work, and nothing was changed." : "No clear answer, so it may already be saved. Save again to be sure."));
      onUnclear(); // or the page would go on showing the old prices
    } else if (!data.ok) setProblem(data.reason === "after_start" ? "Skipping must end before the meal is served." : "Please check the prices and times.");
    else onSaved(data.changed ? `Saved. ${data.changed} coming ${data.changed === 1 ? "meal" : "meals"} changed, from ${dayInText(data.from)}.` : "Saved.");
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <p className="note">Counts from tomorrow. A meal keeps its old price and time if less than an hour would be left to skip it. Students see the new ones on their meals at once. A single meal that was made free stays free.</p>
      {list.map((r) => (
        <fieldset key={r.type} style={{ border: 0, padding: 0, margin: "18px 0 0" }}>
          <legend className="type" style={{ padding: 0 }}>{r.type}</legend>
          <div className="rule-row">
            <div>
              <label htmlFor={`price-${r.type}`}>Price in ₹</label>
              <input id={`price-${r.type}`} inputMode="decimal" value={r.price} onChange={(e) => change(r.type, { price: e.target.value })} autoComplete="off" required />
            </div>
            <div>
              <label htmlFor={`until-${r.type}`}>Skip till</label>
              <input id={`until-${r.type}`} type="time" value={r.skip_until} onChange={(e) => change(r.type, { skip_until: e.target.value })} required />
            </div>
            <select aria-label={`Which day to skip ${r.type}`} value={r.skip_day_before ? "before" : "same"} onChange={(e) => change(r.type, { skip_day_before: e.target.value === "before" })}>
              <option value="same">on the same day</option>
              <option value="before">on the day before</option>
            </select>
          </div>
        </fieldset>
      ))}
      {problem && <p className="note bad" role="alert" style={{ marginTop: 14 }}>{problem}</p>}
      <button type="submit" className="wide" style={{ marginTop: 18 }} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
    </form>
  );
}

function TimesForm({ times, supabase, onSaved }: { times: MealTime[]; supabase: SupabaseClient; onSaved: (t: MealTime[]) => void }) {
  const [list, setList] = useState(() => DEFAULT_TIMES.map(({ type }) => {
    const t = times.find((x) => x.type === type)!;
    return { type, serve_from: t.serve_from.slice(0, 5), serve_to: t.serve_to.slice(0, 5) };
  }));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setProblem(null);
    const { data, error } = await supabase.rpc("set_meal_times", { p_times: list });
    setBusy(false);
    if (error) setProblem(await saveProblem(supabase));
    else if (!data.ok) setProblem(TIME_WHY[data.reason] ?? "Each meal must end after it starts.");
    else onSaved(list);
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <p className="note">The counter uses these times to choose which meal to scan for. It switches 30 minutes before a meal starts.</p>
      {list.map((t, i) => (
        <fieldset key={t.type} style={{ border: 0, padding: 0, margin: "14px 0 0" }}>
          <legend className="type" style={{ padding: 0, marginBottom: 6 }}>{t.type}</legend>
          <div className="time-row">
            {(["serve_from", "serve_to"] as const).map((k) => (
              <input key={k} type="time" required aria-label={`${t.type} ${k === "serve_from" ? "starts" : "ends"}`} value={t[k]} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />
            ))}
          </div>
        </fieldset>
      ))}
      {problem && <p className="note bad" role="alert" style={{ marginTop: 14 }}>{problem}</p>}
      <button type="submit" className="wide" style={{ marginTop: 18 }} disabled={busy}>{busy ? "Saving…" : "Save times"}</button>
    </form>
  );
}
