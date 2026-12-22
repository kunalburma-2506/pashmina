// Which meal is being served? One clock for the whole app (India time), as plain
// functions: the counter uses it to choose what to scan for, also with no internet.

export interface MealTime {
  type: string;
  /** "07:15:00", as the database sends it */
  serve_from: string;
  serve_to: string;
}

/** Used until the hostel's own times are loaded. Same as in 0005_people_menu.sql. */
export const DEFAULT_TIMES: MealTime[] = [
  { type: "breakfast", serve_from: "07:15:00", serve_to: "08:25:00" },
  { type: "lunch", serve_from: "12:15:00", serve_to: "14:00:00" },
  { type: "snacks", serve_from: "16:15:00", serve_to: "17:00:00" },
  { type: "dinner", serve_from: "19:15:00", serve_to: "20:25:00" },
];

const EARLY_MIN = 30; // the counter gets ready this long before a meal starts

/** "07:15:00" -> 435 */
export function minutesOf(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** Minutes since midnight in India (always 5:30 ahead of GMT). */
export function istMinutes(now = Date.now()): number {
  return Math.floor(now / 60_000 + 330) % 1440;
}

const inOrder = (times: MealTime[]) => [...times].sort((a, b) => minutesOf(a.serve_from) - minutesOf(b.serve_from));

/**
 * What the counter should scan for now, out of the meals there are today.
 * A meal takes over 30 minutes before it starts, but never while the one before it is
 * still being served. Early morning = the first meal; late evening = the last one.
 */
export function mealForNow(times: MealTime[], available: string[], now = Date.now()): string | null {
  const list = inOrder(times).filter((t) => available.includes(t.type));
  const m = istMinutes(now);
  let chosen = list[0];
  for (let i = 1; i < list.length; i++) {
    if (m >= Math.max(minutesOf(list[i - 1].serve_to), minutesOf(list[i].serve_from) - EARLY_MIN)) chosen = list[i];
  }
  return chosen?.type ?? available[0] ?? null;
}

/** The meal a student gets next: the first one not over yet. null = done for today. */
export function nextMeal(times: MealTime[], available: string[], now = Date.now()): string | null {
  return inOrder(times).find((t) => available.includes(t.type) && istMinutes(now) < minutesOf(t.serve_to))?.type ?? null;
}

export function isServing(t: MealTime, now = Date.now()): boolean {
  const m = istMinutes(now);
  return m >= minutesOf(t.serve_from) && m < minutesOf(t.serve_to);
}

/** "7:15" + "8:25" -> "7:15 to 8:25 am"; "11:30 am to 1:00 pm" */
export function timeRange(t: MealTime): string {
  const part = (time: string) => {
    const m = minutesOf(time);
    return { text: `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")}`, half: m < 720 ? "am" : "pm" };
  };
  const a = part(t.serve_from);
  const b = part(t.serve_to);
  return a.half === b.half ? `${a.text} to ${b.text} ${b.half}` : `${a.text} ${a.half} to ${b.text} ${b.half}`;
}

export type Sky = "morning" | "day" | "evening" | "night";

/** For the greeting and the colour behind it. */
export function skyNow(now = Date.now()): { sky: Sky; greeting: string } {
  const h = istMinutes(now) / 60;
  if (h < 4) return { sky: "night", greeting: "Good night" };
  if (h < 11) return { sky: "morning", greeting: "Good morning" };
  if (h < 16) return { sky: "day", greeting: h < 12 ? "Good morning" : "Good afternoon" };
  if (h < 20) return { sky: "evening", greeting: "Good evening" };
  return { sky: "night", greeting: "Good evening" };
}
