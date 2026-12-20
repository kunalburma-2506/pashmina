// Server side of counter sync: re-checks every pass signature before it reaches the
// database, so a counter (or anyone with a manager login) can't record made-up passes.
import { verifyPass } from "../mealPass";
import type { SyncResult } from "../counterStore";

export interface SyncItem {
  mealId: string;
  studentId: string;
  token: string;
  usedAt: string;
}

export interface SyncEntry {
  meal_id: string;
  student_id: string;
  used_at: string;
}

export const MAX_ITEMS = 200;

function isItem(x: unknown): x is SyncItem {
  if (!x || typeof x !== "object") return false;
  const i = x as Record<string, unknown>;
  return (
    typeof i.mealId === "string" &&
    typeof i.studentId === "string" &&
    typeof i.token === "string" &&
    typeof i.usedAt === "string" &&
    i.token.length < 2000
  );
}

/**
 * Split what the counter sent into passes worth saving and passes to reject.
 * A pass is only saved if its signature is real AND it matches the meal and
 * student the counter claims.
 */
export function prepareSyncEntries(
  items: unknown,
  publicKeyPem: string,
): { entries: SyncEntry[]; rejected: SyncResult[] } | null {
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return null;
  const entries: SyncEntry[] = [];
  const rejected: SyncResult[] = [];
  for (const raw of items) {
    if (!isItem(raw)) continue; // nothing we can even point back to
    const payload = verifyPass(raw.token, publicKeyPem, { mealId: raw.mealId });
    const usedAt = Number.isNaN(Date.parse(raw.usedAt)) ? new Date().toISOString() : raw.usedAt;
    if (!payload || payload.s !== raw.studentId) {
      rejected.push({ meal_id: raw.mealId, student_id: raw.studentId, result: "rejected" });
    } else {
      entries.push({ meal_id: payload.m, student_id: payload.s, used_at: usedAt });
    }
  }
  return { entries, rejected };
}
