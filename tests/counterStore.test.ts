import { describe, expect, it } from "vitest";
import {
  applySyncResults,
  emptyState,
  flagged,
  mergeStates,
  MAX_SYNC_BATCH,
  parseState,
  prune,
  recordUse,
  servedCount,
  unsynced,
  usedAtLookup,
} from "../lib/counterStore";
import type { PassPayload } from "../lib/mealPass";

const pass = (s: string, m = "lunch-21", d = "2026-12-21"): PassPayload => ({ s, m, h: "chinar", d, t: "lunch" });
const t0 = new Date("2026-12-21T07:30:00Z");
const later = (min: number) => new Date(t0.getTime() + min * 60_000);

describe("counter memory", () => {
  it("remembers an accepted pass so it is refused next time", () => {
    const s = recordUse(emptyState("c1"), pass("asha"), "tok-a", t0);
    expect(usedAtLookup(s)("lunch-21", "asha")).toBe(t0.toISOString());
    expect(usedAtLookup(s)("dinner-21", "asha")).toBeUndefined();
  });

  it("keeps the FIRST time if the same pass is recorded twice", () => {
    const s1 = recordUse(emptyState("c1"), pass("asha"), "tok-a", t0);
    const s2 = recordUse(s1, pass("asha"), "tok-a", later(5));
    expect(s2).toBe(s1);
  });

  it("does not change the old state (safe for React)", () => {
    const s0 = emptyState("c1");
    recordUse(s0, pass("asha"), "tok-a", t0);
    expect(Object.keys(s0.used)).toHaveLength(0);
  });

  it("lists unsynced passes oldest first, one batch at a time", () => {
    let s = emptyState("c1");
    s = recordUse(s, pass("ravi"), "tok-r", later(2));
    s = recordUse(s, pass("asha"), "tok-a", later(1));
    expect(unsynced(s).map((e) => e.studentId)).toEqual(["asha", "ravi"]);
    let big = emptyState("c1");
    for (let i = 0; i < MAX_SYNC_BATCH + 5; i++) big = recordUse(big, pass(`s${i}`), `t${i}`, later(i));
    expect(unsynced(big)).toHaveLength(MAX_SYNC_BATCH);
  });

  it("marks synced passes with what the server said", () => {
    let s = emptyState("c1");
    s = recordUse(s, pass("asha"), "tok-a", t0);
    s = recordUse(s, pass("ravi"), "tok-r", t0);
    s = recordUse(s, pass("zoya"), "tok-z", t0);
    s = applySyncResults(s, [
      { meal_id: "lunch-21", student_id: "asha", result: "recorded" },
      { meal_id: "lunch-21", student_id: "ravi", result: "skipped_meal" },
      { meal_id: "lunch-21", student_id: "nobody", result: "recorded" },
    ]);
    expect(unsynced(s).map((e) => e.studentId)).toEqual(["zoya"]);
    expect(flagged(s, "lunch-21").map((e) => e.studentId)).toEqual(["ravi"]);
  });

  it("counts plates served per meal, not counting rejected passes", () => {
    let s = emptyState("c1");
    s = recordUse(s, pass("asha"), "a", t0);
    s = recordUse(s, pass("ravi"), "r", t0);
    s = recordUse(s, pass("asha", "dinner-21"), "a2", t0);
    s = applySyncResults(s, [{ meal_id: "lunch-21", student_id: "ravi", result: "rejected" }]);
    expect(servedCount(s, "lunch-21")).toBe(1);
    expect(servedCount(s, "dinner-21")).toBe(1);
  });

  it("forgets old synced passes but never unsynced ones", () => {
    let s = emptyState("c1");
    s = recordUse(s, pass("old-synced", "l-19", "2026-12-19"), "a", t0);
    s = recordUse(s, pass("old-unsynced", "l-19", "2026-12-19"), "b", t0);
    s = recordUse(s, pass("today", "lunch-21", "2026-12-21"), "c", t0);
    s = applySyncResults(s, [{ meal_id: "l-19", student_id: "old-synced", result: "recorded" }]);
    const kept = Object.values(prune(s, "2026-12-20").used).map((e) => e.studentId).sort();
    expect(kept).toEqual(["old-unsynced", "today"]);
  });

  it("broken saved data starts fresh instead of crashing", () => {
    expect(parseState(null, () => "new").counterId).toBe("new");
    expect(parseState("{not json", () => "new").counterId).toBe("new");
    expect(parseState(JSON.stringify({ version: 9 }), () => "new").counterId).toBe("new");
    const saved = JSON.stringify(recordUse(emptyState("c7"), pass("asha"), "a", t0));
    expect(parseState(saved, () => "new").counterId).toBe("c7");
  });
});

describe("two tabs of the same counter (mergeStates)", () => {
  it("never loses a pass accepted in either tab", () => {
    const base = emptyState("c1");
    const tabA = recordUse(base, pass("asha"), "a", t0);
    const tabB = recordUse(base, pass("ravi"), "r", later(1));
    const merged = mergeStates(tabA, tabB);
    expect(Object.keys(merged.used).sort()).toEqual(["lunch-21:asha", "lunch-21:ravi"]);
    expect(usedAtLookup(merged)("lunch-21", "ravi")).toBe(later(1).toISOString());
  });

  it("keeps the earliest time and counts it synced if either tab synced it", () => {
    const tabA = applySyncResults(recordUse(emptyState("c1"), pass("asha"), "a", later(3)), [
      { meal_id: "lunch-21", student_id: "asha", result: "recorded" },
    ]);
    const tabB = recordUse(emptyState("c1"), pass("asha"), "a", t0);
    const merged = mergeStates(tabB, tabA);
    const e = merged.used["lunch-21:asha"];
    expect(e.usedAt).toBe(t0.toISOString());
    expect(e.synced).toBe(true);
    expect(e.note).toBe("recorded");
  });

  it("returns the same object when nothing changes (no needless re-render)", () => {
    const s = recordUse(emptyState("c1"), pass("asha"), "a", t0);
    expect(mergeStates(s, s)).toBe(s);
    expect(mergeStates(s, null)).toBe(s);
  });

  it("flags paused students for the mess office", () => {
    let s = recordUse(emptyState("c1"), pass("asha"), "a", t0);
    s = applySyncResults(s, [{ meal_id: "lunch-21", student_id: "asha", result: "inactive" }]);
    expect(flagged(s, "lunch-21")).toHaveLength(1);
  });
});

describe("counter storage stays small", () => {
  it("drops the long pass text once the server has it", () => {
    let s = recordUse(emptyState("c1"), pass("asha"), "a-long-signed-token", t0);
    s = applySyncResults(s, [{ meal_id: "lunch-21", student_id: "asha", result: "recorded" }]);
    expect(s.used["lunch-21:asha"].token).toBe("");
    expect(usedAtLookup(s)("lunch-21", "asha")).toBe(t0.toISOString()); // still refused a second time
  });
});
