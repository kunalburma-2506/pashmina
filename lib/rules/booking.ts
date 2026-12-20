// Booking rules in plain code. Each rule matches a line in plan.md (section 3)
// and has its own test in tests/booking.test.ts.
// The database functions in supabase/migrations/0001_init.sql enforce the same
// rules on the server; this file is the readable "spec" we test against.

export type BookingStatus = "booked" | "skipped" | "consumed";

export interface Meal {
  id: string;
  hostelId: string;
  cutoffAt: Date;
  pricePaise: number;
  closed?: boolean;
}

export interface Student {
  id: string;
  hostelId: string;
  active: boolean;
}

export type RefuseReason =
  | "wrong_hostel"
  | "inactive"
  | "past_cutoff"
  | "already_consumed";

export type ChangeResult =
  | { ok: true; status: BookingStatus }
  | { ok: false; reason: RefuseReason };

/** Rule 1: no row means you are booked (opt-out). */
export function effectiveStatus(row?: { status: BookingStatus } | null): BookingStatus {
  return row?.status ?? "booked";
}

/** Rules 2, 3 and 5: who may change a meal, and until when. Same order as the SQL. */
export function refuseReason(
  student: Student,
  meal: Meal,
  current: BookingStatus,
  now: Date,
): RefuseReason | null {
  if (meal.hostelId !== student.hostelId) return "wrong_hostel";
  if (!student.active) return "inactive";
  if (meal.closed || now.getTime() >= meal.cutoffAt.getTime()) return "past_cutoff";
  if (current === "consumed") return "already_consumed";
  return null;
}

/**
 * Skip ("skipped") or undo a skip ("booked").
 * Rule 7: notice there is no wallet here. Skipping never needs money.
 */
export function changeBooking(
  student: Student,
  meal: Meal,
  current: BookingStatus,
  wanted: "booked" | "skipped",
  now: Date,
): ChangeResult {
  const reason = refuseReason(student, meal, current, now);
  if (reason) return { ok: false, reason };
  return { ok: true, status: wanted };
}

/**
 * Rule 4: the same tap (same idempotency key) only counts once.
 * `store` remembers the answer for each key; a repeat gets the saved answer back.
 */
export function withIdempotency<T>(store: Map<string, T>, key: string, action: () => T): T {
  const saved = store.get(key);
  if (saved !== undefined) return saved;
  const result = action();
  store.set(key, result);
  return result;
}

/** Rule 6: the Loom checks each meal on its own and reports what it could not skip. */
export function loomSkip(
  student: Student,
  meals: { meal: Meal; current: BookingStatus }[],
  now: Date,
): { skipped: string[]; notSkipped: { mealId: string; reason: RefuseReason }[] } {
  const skipped: string[] = [];
  const notSkipped: { mealId: string; reason: RefuseReason }[] = [];
  for (const { meal, current } of meals) {
    const result = changeBooking(student, meal, current, "skipped", now);
    if (result.ok) skipped.push(meal.id);
    else notSkipped.push({ mealId: meal.id, reason: result.reason });
  }
  return { skipped, notSkipped };
}

/** Rule 8: at cutoff, every active student of the hostel who did not skip pays once. */
export function studentsToCharge(
  students: Student[],
  meal: Meal,
  statusOf: (studentId: string) => BookingStatus,
): string[] {
  if (meal.pricePaise <= 0) return [];
  return students
    .filter((s) => s.active && s.hostelId === meal.hostelId && statusOf(s.id) !== "skipped")
    .map((s) => s.id);
}

/** Rule 9: skips close at cutoff, so a late skip never earns a refund (proposal). */
export function lateSkipRefundPaise(): number {
  return 0;
}

/** Rule 10: headcount = active students of the hostel minus active students who skipped. */
export function headcount(
  students: Student[],
  meal: Meal,
  statusOf: (studentId: string) => BookingStatus,
): { booked: number; skipped: number } {
  const active = students.filter((s) => s.active && s.hostelId === meal.hostelId);
  const skipped = active.filter((s) => statusOf(s.id) === "skipped").length;
  return { booked: active.length - skipped, skipped };
}

/** Plain-words message for each refusal, shown on screen. */
export const reasonText: Record<RefuseReason | "not_linked" | "bad_key" | "network", string> = {
  wrong_hostel: "This meal belongs to another hostel.",
  inactive: "Your account is paused. Please talk to the mess office.",
  past_cutoff: "The cutoff has passed, so this meal can't be changed now.",
  already_consumed: "You've already eaten this meal.",
  not_linked: "Your phone number isn't on the hostel list yet.",
  bad_key: "Something went wrong with that tap. Please try again.",
  network: "No connection. We'll keep trying in the background.",
};
