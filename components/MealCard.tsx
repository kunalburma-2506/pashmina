"use client";
import { useId, useState } from "react";
import { rupees } from "@/lib/rules/wallet";
import { timeRange, type MealTime } from "@/lib/serving";
import Icon from "./Icon";
import { isOpen, type MealRow, type MealWithStatus } from "./meals";
import type { Wanted } from "./useBooking";
import { dayInText, dayName, istDate, istTime } from "./useStudent";

export const price = (meal: MealRow) => (meal.price_paise ? rupees(meal.price_paise) : "Free");

/** Where a meal stands, in one or two words. */
export function mealState(meal: MealWithStatus): { text: string; tone: string } {
  if (meal.status === "consumed") return { text: "Eaten", tone: "good" };
  if (meal.status === "skipped") return { text: "Skipped", tone: "wait" };
  if (meal.date < istDate()) return { text: "No scan", tone: "bad" };
  return { text: "Booked", tone: "good" };
}

export function Dishes({ meal }: { meal: MealRow }) {
  if (!meal.menu_items?.length) return <p className="note">The mess hasn&apos;t added the menu yet.</p>;
  const words: Record<string, string> = { veg: "vegetarian", egg: "contains egg", nonveg: "non-vegetarian" };
  return (
    <ul>
      {meal.menu_items.map((d) => (
        <li key={d.name} className="dish">
          <span className={`diet ${d.diet_tag ?? "veg"}`} role="img" aria-label={words[d.diet_tag ?? "veg"] ?? "vegetarian"} />
          {d.name}
        </li>
      ))}
    </ul>
  );
}

/** Skip | Book. The coloured half slides to what is chosen. */
export function SkipOrBook({ meal, busy, disabled, onChoose }: { meal: MealWithStatus; busy: boolean; disabled: boolean; onChoose: (w: Wanted) => void }) {
  const on = meal.status === "skipped" ? "skipped" : "booked";
  const what = `${meal.type}, ${dayName(meal.date)}`;
  return (
    <div className={`choice ${busy ? "busy" : ""}`} data-on={on} role="group" aria-label={what}>
      <button type="button" aria-pressed={on === "skipped"} aria-label={`Skip ${what}`} disabled={disabled} onClick={() => onChoose("skipped")}>
        <Icon name="close" size={20} />
        {on === "skipped" ? "Skipped" : "Skip"}
      </button>
      <button type="button" aria-pressed={on === "booked"} aria-label={`Book ${what}`} disabled={disabled} onClick={() => onChoose("booked")}>
        <Icon name="check" size={20} />
        {on === "booked" ? "Booked" : "Book"}
      </button>
    </div>
  );
}

export default function MealCard({
  meal,
  time,
  busy,
  live,
  onChoose,
  onPass,
}: {
  meal: MealWithStatus;
  time?: MealTime;
  busy: boolean;
  live: boolean;
  onChoose: (w: Wanted) => void;
  onPass: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const menuId = useId();
  const open = isOpen(meal) && meal.status !== "consumed";
  const state = mealState(meal);
  return (
    <article className="card" data-meal={meal.type}>
      <div className="meal-head">
        <div>
          <h3 className="type">{meal.type}</h3>
          {time && (
            <div className="when">
              <Icon name="clock" size={18} />
              {timeRange(time)}
            </div>
          )}
        </div>
        <span className={`chip ${state.tone}`}>{state.text}</span>
      </div>
      {open && (
        <>
          <SkipOrBook meal={meal} busy={busy} disabled={!live || busy} onChoose={onChoose} />
          <p className="note" style={{ marginTop: 8 }}>
            {live ? `${price(meal)}. Change till ${closing(meal)}` : "Connect to the internet to change this"}
          </p>
        </>
      )}
      {meal.status === "booked" && meal.date === istDate() && (
        <button type="button" className="line wide meal-pass" onClick={onPass}>
          <Icon name="qr" size={22} />
          Pass
        </button>
      )}
      {meal.status === "skipped" && !open && <p className="note">You skipped this one, so it&apos;s free.</p>}
      <div className="fold">
        <button type="button" aria-expanded={menu} aria-controls={menuId} onClick={() => setMenu((m) => !m)}>
          <Icon name="down" size={20} />
          What&apos;s on the menu
        </button>
        <div id={menuId} className={`fold-body ${menu ? "open" : ""}`}>
          <div>
            <Dishes meal={meal} />
          </div>
        </div>
      </div>
    </article>
  );
}

/** "10:30 am", or "10:00 pm on Wed, 23 Dec" when that isn't today. */
export function closing(meal: { cutoff_at: string }): string {
  const day = istDate(0, new Date(meal.cutoff_at));
  return day === istDate() ? istTime(meal.cutoff_at) : `${istTime(meal.cutoff_at)}, ${dayInText(day)}`;
}
