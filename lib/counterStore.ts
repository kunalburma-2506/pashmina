// What the counter device remembers, as plain functions (no browser APIs here,
// so they are easy to test). The counter screen saves this state in localStorage.
//
// - Every accepted pass is remembered, so the same pass is refused a second time
//   even with no internet.
// - Accepted passes wait in an "unsynced" list until the server has recorded them.
import type { PassPayload } from "./mealPass";

/** What the server said when this pass was synced. */
export type SyncNote =
  | "recorded" // saved, all fine
  | "duplicate" // another counter had already accepted this pass
  | "skipped_meal" // saved, but the student had skipped this meal
  | "inactive" // saved, but the student's account is paused
  | "too_old" // real pass, but sent more than 7 days late: not saved
  | "rejected"; // server refused it (bad signature, wrong hostel...)

export interface UsedEntry {
  mealId: string;
  studentId: string;
  date: string;
  token: string;
  usedAt: string; // ISO time this counter accepted it
  synced: boolean;
  note?: SyncNote;
}

export interface CounterState {
  version: 1;
  counterId: string;
  used: Record<string, UsedEntry>; // key: "<mealId>:<studentId>"
}

export const MAX_SYNC_BATCH = 200;

export function emptyState(counterId: string): CounterState {
  return { version: 1, counterId, used: {} };
}

const keyOf = (mealId: string, studentId: string) => `${mealId}:${studentId}`;

/** Load saved state; anything broken or from an old version starts fresh. */
export function parseState(saved: string | null, makeId: () => string): CounterState {
  if (saved) {
    try {
      const s = JSON.parse(saved) as CounterState;
      if (s && s.version === 1 && typeof s.counterId === "string" && s.used && typeof s.used === "object") return s;
    } catch {
      // fall through
    }
  }
  return emptyState(makeId());
}

export function usedAtLookup(state: CounterState): (mealId: string, studentId: string) => string | undefined {
  return (mealId, studentId) => state.used[keyOf(mealId, studentId)]?.usedAt;
}

/** Remember an accepted pass. Returns a NEW state (the old one is not changed). */
export function recordUse(state: CounterState, payload: PassPayload, token: string, now: Date): CounterState {
  const key = keyOf(payload.m, payload.s);
  if (state.used[key]) return state; // already remembered: keep the first time
  return {
    ...state,
    used: {
      ...state.used,
      [key]: { mealId: payload.m, studentId: payload.s, date: payload.d, token, usedAt: now.toISOString(), synced: false },
    },
  };
}

/** Passes the server hasn't recorded yet, oldest first, at most one batch. */
export function unsynced(state: CounterState, limit = MAX_SYNC_BATCH): UsedEntry[] {
  return Object.values(state.used)
    .filter((e) => !e.synced)
    .sort((a, b) => a.usedAt.localeCompare(b.usedAt))
    .slice(0, limit);
}

export interface SyncResult {
  meal_id: string;
  student_id: string;
  result: SyncNote;
}

/** Mark passes as synced, with what the server said. Unknown results are ignored. */
export function applySyncResults(state: CounterState, results: SyncResult[]): CounterState {
  const used = { ...state.used };
  for (const r of results) {
    const key = keyOf(r.meal_id, r.student_id);
    // Once the server has it, the long signed text is no longer needed: drop it so
    // the phone's storage doesn't fill up in a busy hostel.
    if (used[key]) used[key] = { ...used[key], synced: true, note: r.result, token: "" };
  }
  return { ...state, used };
}

/** How many plates this counter has served for a meal. */
export function servedCount(state: CounterState, mealId: string): number {
  return Object.values(state.used).filter((e) => e.mealId === mealId && e.note !== "rejected").length;
}

/** Problems the server reported, for the "check these" list. */
export function flagged(state: CounterState, mealId: string): UsedEntry[] {
  return Object.values(state.used).filter(
    (e) =>
      e.mealId === mealId &&
      (e.note === "duplicate" ||
        e.note === "skipped_meal" ||
        e.note === "inactive" ||
        e.note === "too_old" ||
        e.note === "rejected"),
  );
}

/**
 * Combine two copies of the counter memory (e.g. this tab and another tab of the
 * same counter, via localStorage). Nothing accepted is ever lost: for the same pass
 * we keep the earliest time, and it counts as synced if either copy synced it.
 */
export function mergeStates(mine: CounterState, other: CounterState | null): CounterState {
  if (!other) return mine;
  let changed = false;
  const used = { ...mine.used };
  for (const [k, theirs] of Object.entries(other.used)) {
    const ours = used[k];
    if (!ours) {
      used[k] = theirs;
      changed = true;
      continue;
    }
    const earliest = theirs.usedAt < ours.usedAt ? theirs : ours;
    const synced = ours.synced || theirs.synced;
    const note = ours.synced ? ours.note : theirs.synced ? theirs.note : ours.note;
    if (earliest !== ours || synced !== ours.synced || note !== ours.note) {
      used[k] = { ...earliest, synced, note };
      changed = true;
    }
  }
  return changed ? { ...mine, used } : mine;
}

/** Forget synced passes from before `keepFromDate` (YYYY-MM-DD), so storage stays small.
 *  Unsynced ones are always kept: they haven't reached the server yet. */
export function prune(state: CounterState, keepFromDate: string): CounterState {
  const used: Record<string, UsedEntry> = {};
  for (const [k, e] of Object.entries(state.used)) {
    if (!e.synced || e.date >= keepFromDate) used[k] = e;
  }
  return { ...state, used };
}
