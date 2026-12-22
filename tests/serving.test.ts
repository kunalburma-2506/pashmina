import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_TIMES, isServing, istMinutes, mealForNow, nextMeal, skyNow, timeRange } from "../lib/serving";

const at = (hhmm: string) => Date.parse(`2026-12-22T${hhmm}:00+05:30`);
const ALL = ["breakfast", "lunch", "snacks", "dinner"];
const scan = (hhmm: string, meals = ALL, times = DEFAULT_TIMES) => mealForNow(times, meals, at(hhmm));

describe("what the counter scans for", () => {
  it("follows the clock through the day", () => {
    const day: [string, string][] = [
      ["00:10", "breakfast"], ["07:00", "breakfast"], ["08:25", "breakfast"], ["11:44", "breakfast"], ["11:45", "lunch"], ["13:59", "lunch"],
      ["15:44", "lunch"], ["15:45", "snacks"], ["18:44", "snacks"], ["18:45", "dinner"], ["23:59", "dinner"],
    ];
    for (const [time, meal] of day) expect([time, scan(time)]).toEqual([time, meal]);
  });
  it("never leaves a meal that is still being served", () => {
    const close = DEFAULT_TIMES.map((t) => (t.type === "snacks" ? { ...t, serve_from: "14:10:00" } : t));
    expect(scan("13:59", ALL, close)).toBe("lunch"); // snacks' half hour started at 13:40
    expect(scan("14:00", ALL, close)).toBe("snacks");
  });
  it("chooses only from today's meals", () => {
    expect(scan("07:00", ["snacks", "dinner"])).toBe("snacks");
    expect(scan("13:00", ["breakfast", "dinner"])).toBe("breakfast");
    expect(scan("13:00", [])).toBeNull();
  });
  it("uses India time wherever the phone thinks it is", () => {
    expect(istMinutes(Date.parse("2026-12-21T18:30:00Z"))).toBe(0);
    expect(istMinutes(Date.parse("2026-12-22T01:45:00Z"))).toBe(7 * 60 + 15);
  });
});

describe("what a student sees next", () => {
  it("is the first meal that isn't over", () => {
    expect(nextMeal(DEFAULT_TIMES, ALL, at("06:00"))).toBe("breakfast");
    expect(nextMeal(DEFAULT_TIMES, ALL, at("08:24"))).toBe("breakfast");
    expect(nextMeal(DEFAULT_TIMES, ALL, at("08:25"))).toBe("lunch");
    expect(nextMeal(DEFAULT_TIMES, ALL, at("20:25"))).toBeNull();
    expect(isServing(DEFAULT_TIMES[1], at("12:15"))).toBe(true);
    expect(isServing(DEFAULT_TIMES[1], at("14:00"))).toBe(false);
  });
  it("writes times and greetings the way people say them", () => {
    expect(timeRange(DEFAULT_TIMES[0])).toBe("7:15 to 8:25 am");
    expect(timeRange({ type: "lunch", serve_from: "11:30:00", serve_to: "13:05:00" })).toBe("11:30 am to 1:05 pm");
    expect(["05:00", "11:30", "13:00", "17:00", "21:40"].map((t) => skyNow(at(t)).greeting)).toEqual(["Good morning", "Good morning", "Good afternoon", "Good evening", "Good evening"]);
  });
});

it("the app's fallback times match the database's", () => {
  const sql = readFileSync(join(__dirname, "../supabase/migrations/0005_people_menu.sql"), "utf8");
  for (const t of DEFAULT_TIMES) expect(sql).toContain(`'${t.type}', '${t.serve_from.slice(0, 5)}', '${t.serve_to.slice(0, 5)}'`);
});
